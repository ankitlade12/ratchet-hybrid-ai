// The team policy layer (D-29, D-31, D-32; DASH-03): the current team's policy document,
// teams/{t}/policy/current, which the policy source composes between Remote Config and the clamp.
// It listens to the document only while a session exists, follows the current team (the sandbox
// included), and drops a team's values the moment that team stops being current, so a lost
// membership stops its policy at once (D-14). Every value is clamped through clampParam on read,
// whatever the document holds (T-04-15), and the last document read is kept in meta, so an offline
// boot routes with it. saveTeamPolicy and resetTeamPolicy are the lead's two writes; the rules check
// both (policyOk, generated from POLICY).
import { effect, type ReadonlySignal } from '@preact/signals';
import { clampParam, POLICY } from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import type { CurrentTeam } from '../team/team-service.ts';
import {
  type DocData,
  PortError,
  type PortScalar,
  SERVER_TIME,
  type TeamDataPort,
} from './data-port.ts';
import { reportFailure } from './errors.ts';

// The three values a team sets (D-29), by policy key, each named as its field in the document and
// in the router's EffectivePolicy.
export const TEAM_POLICY_FIELDS = {
  trust_tau: 'tau',
  shadow_rate: 'shadowRate',
  trust_window: 'window',
} as const;
export type TeamPolicyKey = keyof typeof TEAM_POLICY_FIELDS;
export const TEAM_POLICY_KEYS: readonly TeamPolicyKey[] = [
  'trust_tau',
  'shadow_rate',
  'trust_window',
];

// One team value as it applies: within POLICY's bounds ('team'), or held at the nearest bound.
export type TeamPolicyValue = { value: number; tag: 'team' | 'clamped' };
export type TeamPolicyValues = Partial<Record<TeamPolicyKey, TeamPolicyValue>>;
// Who saved the document, and when: the server's time, in epoch ms.
export type TeamPolicyMeta = { updatedBy: string | null; updatedAt: number | null };
// The team the layer follows, with this user's role in it.
export type PolicyTeam = Pick<CurrentTeam, 'teamId' | 'name' | 'sandbox' | 'role'>;
// What the lead saves: the three values, as the form offers them.
export type TeamPolicyChoice = { tau: number; shadowRate: number; window: number };

export const teamPolicyPath = (teamId: string) => `teams/${teamId}/policy/current`;
// Where the last document read waits for an offline boot.
export const TEAM_POLICY_CACHE_KEY = 'team:policy';
// What saveTeamPolicy refuses with, before any request, for a value outside POLICY's bounds (E17).
export const POLICY_OUT_OF_RANGE = 'policy/out-of-range';

// The values a document sets, each through clampParam: a number in bounds is the team's, one past a
// bound is held there, and anything that isn't a value of its parameter (a string, a fraction for
// the basis) reads as missing, so Remote Config's value applies.
export function readTeamPolicy(doc: DocData | null): TeamPolicyValues {
  const values: TeamPolicyValues = {};
  if (doc === null) return values;
  for (const key of TEAM_POLICY_KEYS) {
    const raw = doc[TEAM_POLICY_FIELDS[key]];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const clamped = clampParam(key, String(raw));
    if (clamped.source === 'default') continue;
    values[key] = { value: clamped.value, tag: clamped.source === 'clamped' ? 'clamped' : 'team' };
  }
  return values;
}

function metaOf(doc: DocData | null): TeamPolicyMeta | null {
  if (doc === null) return null;
  return {
    updatedBy: typeof doc.updatedBy === 'string' ? doc.updatedBy : null,
    updatedAt: typeof doc.updatedAt === 'number' ? doc.updatedAt : null,
  };
}

// Whether each value lies within POLICY's bounds, the basis whole: what the rules' policyOk allows.
export function withinBounds(choice: TeamPolicyChoice): boolean {
  const { trust_tau: tau, shadow_rate: rate, trust_window: window } = POLICY;
  return (
    Number.isFinite(choice.tau) &&
    choice.tau >= tau.min &&
    choice.tau <= tau.max &&
    Number.isFinite(choice.shadowRate) &&
    choice.shadowRate >= rate.min &&
    choice.shadowRate <= rate.max &&
    Number.isInteger(choice.window) &&
    choice.window >= window.min &&
    choice.window <= window.max
  );
}

// The lead saves the team policy (D-32): the three values, the lead's uid and the server's time, in
// one write of the whole document, the five keys the rules require. A value outside POLICY's bounds
// is refused here with POLICY_OUT_OF_RANGE, before any request.
export async function saveTeamPolicy(
  port: TeamDataPort,
  teamId: string,
  uid: string,
  values: TeamPolicyChoice,
): Promise<void> {
  if (!withinBounds(values)) throw new PortError(POLICY_OUT_OF_RANGE);
  await port.commit([
    {
      op: 'set',
      path: teamPolicyPath(teamId),
      data: {
        tau: values.tau,
        shadowRate: values.shadowRate,
        window: values.window,
        updatedBy: uid,
        updatedAt: SERVER_TIME,
      },
    },
  ]);
}

// "Use Ratchet's defaults" (D-32): the document goes, and Remote Config's values apply again.
export async function resetTeamPolicy(port: TeamDataPort, teamId: string): Promise<void> {
  await port.commit([{ op: 'delete', path: teamPolicyPath(teamId) }]);
}

// The session as the layer reads it: ready with its uid, or not yet (team-plane.ts's SessionState,
// named here by shape so this module stays free of the plane's Firebase boot).
export type PolicySession =
  | { kind: 'ready'; uid: string }
  | { kind: 'off' | 'starting' | 'waiting-online' | 'failed' };

// What the layer needs of the page's team plane (team/team-plane.ts).
export type PolicyPlane = {
  session: ReadonlySignal<PolicySession>;
  current: ReadonlySignal<CurrentTeam | null>;
  data(): Promise<TeamDataPort>;
};

export type TeamPolicyLayer = {
  // The followed team's values, clamped; empty with no team or no document.
  values(): TeamPolicyValues;
  // Who saved the followed team's document and when, or null when it has none.
  meta(): TeamPolicyMeta | null;
  // The team the layer follows, or null while none is known.
  team(): PolicyTeam | null;
  // Hears every change of the values, the meta or the team.
  subscribe(listener: () => void): () => void;
  // Follows the page's team plane from now on; the returned call stops it.
  attach(plane: PolicyPlane): () => void;
};

export type TeamPolicyLayerDeps = {
  db: IDBPDatabase<RatchetDB>;
  report?: (where: string, error: unknown) => void;
};

// What applies: the team followed, the uid it was read under, and its document (null: it has none).
type Applied = { uid: string; team: PolicyTeam; doc: DocData | null };

function isScalarRecord(value: unknown): value is Record<string, PortScalar> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every(
      (field) => field === null || ['number', 'string', 'boolean'].includes(typeof field),
    )
  );
}

function parseApplied(value: unknown): Applied | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const team = v.team as Record<string, unknown> | null | undefined;
  if (
    typeof v.uid !== 'string' ||
    typeof team !== 'object' ||
    team === null ||
    typeof team.teamId !== 'string' ||
    typeof team.name !== 'string' ||
    typeof team.sandbox !== 'boolean' ||
    (team.role !== 'lead' && team.role !== 'agent') ||
    (v.doc !== null && !isScalarRecord(v.doc))
  ) {
    return null;
  }
  return {
    uid: v.uid,
    team: { teamId: team.teamId, name: team.name, sandbox: team.sandbox, role: team.role },
    doc: v.doc === null ? null : { ...(v.doc as Record<string, PortScalar>) },
  };
}

const sameTeam = (a: PolicyTeam, b: PolicyTeam) =>
  a.teamId === b.teamId && a.name === b.name && a.sandbox === b.sandbox && a.role === b.role;

// The layer starts from the document this device last read, then follows the plane it is attached
// to. A cache that can't be read or written costs only the offline boot's values.
export async function createTeamPolicyLayer({
  db,
  report = reportFailure,
}: TeamPolicyLayerDeps): Promise<TeamPolicyLayer> {
  let applied: Applied | null = null;
  try {
    applied = parseApplied((await db.get('meta', TEAM_POLICY_CACHE_KEY))?.value);
  } catch (error) {
    report('team policy read', error);
  }
  let values = readTeamPolicy(applied?.doc ?? null);
  const listeners = new Set<() => void>();

  const apply = (next: Applied | null) => {
    applied = next;
    values = readTeamPolicy(next?.doc ?? null);
    for (const listener of [...listeners]) listener();
  };
  const remember = (next: Applied) => {
    db.put('meta', { key: TEAM_POLICY_CACHE_KEY, value: next }).catch((error: unknown) =>
      report('team policy save', error),
    );
  };

  return {
    values: () => ({ ...values }),
    meta: () => metaOf(applied?.doc ?? null),
    team: () => (applied === null ? null : { ...applied.team }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attach(plane) {
      // The document listened to, as `uid/teamId`, and how to stop listening.
      let followed: string | null = null;
      let stop: (() => void) | null = null;
      const unlisten = () => {
        stop?.();
        stop = null;
        followed = null;
      };
      const dispose = effect(() => {
        const session = plane.session.value;
        const current = plane.current.value;
        // No session yet (starting, offline, failed, or a build without team data): nothing to
        // listen to, and the cached document keeps applying, so an offline boot keeps its policy.
        if (session.kind !== 'ready') {
          unlisten();
          return;
        }
        const { uid } = session;
        if (current === null) {
          // The team isn't known yet (a first boot, or a new identity being read): a document read
          // under another uid no longer applies.
          unlisten();
          if (applied !== null && applied.uid !== uid) apply(null);
          return;
        }
        const team: PolicyTeam = {
          teamId: current.teamId,
          name: current.name,
          sandbox: current.sandbox,
          role: current.role,
        };
        const key = `${uid}/${team.teamId}`;
        if (applied === null || applied.uid !== uid || applied.team.teamId !== team.teamId) {
          // Another team became current: its policy applies, never the last team's (D-14).
          apply({ uid, team, doc: null });
        } else if (!sameTeam(applied.team, team)) {
          apply({ ...applied, team });
        }
        if (followed === key) return;
        unlisten();
        followed = key;
        plane.data().then(
          (port) => {
            if (followed !== key) return;
            stop = port.listen(
              teamPolicyPath(team.teamId),
              (doc) => {
                if (followed !== key) return;
                const next = { uid, team: applied?.team ?? team, doc };
                apply(next);
                remember(next);
              },
              // A refused or failed listen keeps the values already applied; a membership that is
              // gone changes the current team, which drops them.
              (error) => report('team policy listen', error),
            );
          },
          (error: unknown) => report('team policy', error),
        );
      });
      return () => {
        dispose();
        unlisten();
      };
    },
  };
}
