import { type ReadonlySignal, signal } from '@preact/signals';
import {
  type ClampSource,
  clampParam,
  type EffectivePolicy,
  POLICY_KEYS,
  type PolicyKey,
  type PolicySource,
  type PolicyValue,
} from '@ratchet/router';
import { reportFailure } from './errors.ts';
import {
  type PolicyTeam,
  TEAM_POLICY_FIELDS,
  TEAM_POLICY_KEYS,
  type TeamPolicyMeta,
  type TeamPolicyValues,
} from './team-policy.ts';

// Where a value came from, as Settings tags it: set remotely, held at its limit, the bundled
// default (clampParam's sources, D-04), or the team's policy document (D-31).
export type PolicyTag = ClampSource | 'team';

// The team policy in force (D-31): the team whose document sets values, and who saved it when.
export type AppliedTeamPolicy = { team: PolicyTeam } & TeamPolicyMeta;

// A policy source as the runtime and the pages read it (D-04, D-29, D-30, D-31): the values now and
// where each came from, Ratchet's own values beneath any team policy, the team policy in force, and
// a way to hear any of them change. The router reads only snapshot(), once per ticket.
export type ClampedPolicySource = PolicySource & {
  sources(): Record<PolicyKey, PolicyTag>;
  // Remote Config over the bundled defaults, each clamped: what applies with no team policy.
  defaults(): EffectivePolicy;
  // Null when no team document applies.
  teamPolicy(): AppliedTeamPolicy | null;
  subscribe(listener: () => void): () => void;
};
export type ResolvedPolicy = {
  policy: EffectivePolicy;
  sources: Record<PolicyKey, ClampSource>;
};
// The raw string for one key, or undefined when it is missing.
export type PolicyRead = (key: PolicyKey) => string | undefined;

// Every POLICY_KEYS entry through clampParam, into the EffectivePolicy fields of the lab's mapping
// (LAB_POLICY in packages/router/src/lab/lab-root.ts), keeping each key's ClampSource. clampParam
// never throws: an invalid value gives the bundled default, an out-of-range number its bound.
export function resolvePolicy(read: PolicyRead): ResolvedPolicy {
  const sources: Partial<Record<PolicyKey, ClampSource>> = {};
  const value = <K extends PolicyKey>(key: K): PolicyValue<K> => {
    const clamped = clampParam(key, read(key));
    sources[key] = clamped.source;
    return clamped.value;
  };
  const policy: EffectivePolicy = Object.freeze({
    tau: value('trust_tau'),
    window: value('trust_window'),
    shadowRate: value('shadow_rate'),
    bankMinSize: value('bank_min_size'),
    cloudDeadlineMs: value('cloud_deadline_ms'),
    draftHeavyEditRatio: value('draft_heavy_edit_ratio'),
    cloudModelId: value('cloud_model_id'),
    thinkingLevel: value('cloud_thinking_level'),
    promptVersion: value('prompt_version'),
    killSwitch: value('local_routing_kill_switch'),
  });
  const complete: Partial<Record<PolicyKey, ClampSource>> = {};
  for (const key of POLICY_KEYS) {
    const source = sources[key];
    if (source === undefined) throw new TypeError(`resolvePolicy: ${key} has no field`);
    complete[key] = source;
  }
  return { policy, sources: complete as Record<PolicyKey, ClampSource> };
}

// A set of listeners, each called once per change.
function listeners() {
  const set = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    notify() {
      for (const listener of [...set]) listener();
    },
  };
}

// The clamped bundled defaults: what Remote Config falls back to, read with nothing set. They never
// change.
export function bundledPolicy(): ClampedPolicySource {
  const { policy, sources } = resolvePolicy(() => undefined);
  return {
    snapshot: () => policy,
    sources: () => ({ ...sources }),
    defaults: () => policy,
    teamPolicy: () => null,
    subscribe: () => () => {},
  };
}

// The policy a page routes with (code review WR-06): every value as the source has it now, except
// the teacher model, which stays the one the page booted with. The version keys its trust is kept
// under were built from that teacher, so a teacher Remote Config changes later takes over at the
// next boot, where the changed key restarts trust with its notice (TRUST-03, D-17).
export function withTeacher(
  policy: ClampedPolicySource,
  cloudModelId: string,
): ClampedPolicySource {
  return {
    snapshot: () => ({ ...policy.snapshot(), cloudModelId }),
    sources: () => policy.sources(),
    defaults: () => ({ ...policy.defaults(), cloudModelId }),
    teamPolicy: () => policy.teamPolicy(),
    subscribe: (listener) => policy.subscribe(listener),
  };
}

// What the policy source reads of the team policy layer (team-policy.ts).
export type TeamPolicyReader = {
  values(): TeamPolicyValues;
  meta(): TeamPolicyMeta | null;
  team(): PolicyTeam | null;
  subscribe(listener: () => void): () => void;
};

// D-29's order, in one place: bundled defaults, then Remote Config (base, each value clamped), then
// the team's document for the three keys a team sets (clamped as the layer read them, so a value
// past a bound is held there and tagged so). The kill switch, Local only and runtime facts apply
// after this, in the router, which takes one snapshot of the result per ticket.
export function withTeamPolicy(
  base: ClampedPolicySource,
  team: TeamPolicyReader,
): ClampedPolicySource {
  const changes = listeners();
  base.subscribe(changes.notify);
  team.subscribe(changes.notify);
  const composed = () => {
    const policy: EffectivePolicy = { ...base.snapshot() };
    const sources: Record<PolicyKey, PolicyTag> = { ...base.sources() };
    const values = team.values();
    for (const key of TEAM_POLICY_KEYS) {
      const set = values[key];
      if (set === undefined) continue;
      policy[TEAM_POLICY_FIELDS[key]] = set.value;
      sources[key] = set.tag;
    }
    return { policy: Object.freeze(policy), sources };
  };
  return {
    snapshot: () => composed().policy,
    sources: () => composed().sources,
    defaults: () => base.defaults(),
    teamPolicy() {
      const meta = team.meta();
      const applies = team.team();
      return meta === null || applies === null ? null : { team: applies, ...meta };
    },
    subscribe: changes.subscribe,
  };
}

// A signal that moves whenever the policy changes, so a component that reads it while it renders
// draws the policy as it is now: a Remote Config update or a team snapshot changes Settings' rows
// in place (D-30, D-31). One per policy source, for the page's life.
const revisions = new WeakMap<object, ReadonlySignal<number>>();
export function policyRevision(
  policy: Pick<ClampedPolicySource, 'subscribe'>,
): ReadonlySignal<number> {
  const known = revisions.get(policy);
  if (known !== undefined) return known;
  const revision = signal(0);
  policy.subscribe(() => {
    revision.value += 1;
  });
  revisions.set(policy, revision);
  return revision;
}

// What the real-time stream tells its observer (@firebase/remote-config 0.10's ConfigUpdateObserver):
// an update is ready, with the keys it changed; the stream failed; the stream ended (never, today).
export type ConfigUpdateObserver = {
  next(update: { getUpdatedKeys(): Set<string> }): void;
  error(error: unknown): void;
  complete(): void;
};

// The narrow Remote Config calls the policy source needs (firebase/remote-config's getValue,
// ensureInitialized, fetchAndActivate, activate and onConfigUpdate on one instance), so it is tested
// without Firebase.
export type RemoteConfigSeams = {
  getValue(key: PolicyKey): { asString(): string; getSource(): string };
  ensureInitialized(): Promise<void>;
  fetchAndActivate(): Promise<boolean>;
  // Makes the last fetched values current (D-30).
  activate(): Promise<boolean>;
  // Listens to the real-time stream; returns how to stop.
  onConfigUpdate(observer: ConfigUpdateObserver): () => void;
};
// The values a page made current from Remote Config, as it tells this browser's other pages.
export type RemoteValues = Partial<Record<PolicyKey, string>>;

// This browser's other Ratchet pages (D-18, D-33). The side panel and a tab share one IndexedDB, so
// one Remote Config store, and the SDK lets only the first page that handles an update see it: the
// others find the stored template version current, or their activate() finds the update already
// active, and keep stale values in memory until a reload (seen live on 2026-11-24: the kill switch
// reached the tab, never the panel). So the page that activates tells the others what it made
// current, and each puts it through clampParam like any remote value. The app passes
// BroadcastChannel 'ratchet:remote-config'. It carries values, unlike the 'ratchet' hints, because
// the SDK's in-memory values can't be re-read from the store.
export type PolicyPeers = {
  post(values: RemoteValues): void;
  listen(listener: (data: unknown) => void): () => void;
};

export type RemoteConfigPolicyOptions = {
  // How long boot waits for Remote Config to load its cached values (default 2 s).
  initTimeoutMs?: number;
  onError?: (error: unknown) => void;
  peers?: PolicyPeers;
};

// A peer's message: policy keys to strings, every one of them, or nothing at all.
function remoteValuesFrom(data: unknown): RemoteValues | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const values: RemoteValues = {};
  for (const [key, value] of Object.entries(data)) {
    if (!(POLICY_KEYS as readonly string[]).includes(key) || typeof value !== 'string') return null;
    values[key as PolicyKey] = value;
  }
  return values;
}
export type RemoteConfigPolicy = ClampedPolicySource & {
  // Settles when the background fetch has, after any re-resolve it caused.
  refreshed: Promise<void>;
};

// Remote Config in front of the bundled defaults (D-04, research P6). Every key goes through
// clampParam, and a value whose source is not remote reads as missing, so a bundled default is
// never tagged as set remotely. Boot waits at most 2 s for the cached values, then resolves; a
// background fetchAndActivate re-resolves when it reports a change. From then on the page listens
// to the real-time stream (D-30): each update it announces is fetched but not active (Pitfall 5),
// so `next` activates it, then re-resolves. The SDK closes the stream while the page is hidden and
// catches up when it is visible again, so an update published meanwhile arrives as one `next`.
// Failures (FETCH_THROTTLE among them) keep the current values and log the error's code only. Each
// re-resolve that changes a value or its source tells the listeners. Whatever this page activates
// it also tells the browser's other pages (peers), and it takes what they activated the same way.
export async function createRemoteConfigPolicy(
  seams: RemoteConfigSeams,
  options: RemoteConfigPolicyOptions = {},
): Promise<RemoteConfigPolicy> {
  const onError = options.onError ?? ((error: unknown) => reportFailure('Remote Config', error));
  const changes = listeners();
  const remoteValues = (): RemoteValues => {
    const values: RemoteValues = {};
    for (const key of POLICY_KEYS) {
      const value = seams.getValue(key);
      if (value.getSource() === 'remote') values[key] = value.asString();
    }
    return values;
  };
  const resolveFrom = (values: RemoteValues) => resolvePolicy((key) => values[key]);
  const read = (): ResolvedPolicy => resolveFrom(remoteValues());
  let current: ResolvedPolicy | null = null;
  const apply = (next: ResolvedPolicy) => {
    const before = current;
    current = next;
    if (before !== null && JSON.stringify(before) !== JSON.stringify(next)) changes.notify();
  };
  const reResolve = () => apply(read());
  // This page activated new values: it uses them and tells the browser's other pages.
  const adopt = () => {
    const values = remoteValues();
    apply(resolveFrom(values));
    options.peers?.post(values);
  };
  let initialized = false;
  const init = Promise.resolve()
    .then(() => seams.ensureInitialized())
    .then(
      () => {
        initialized = true;
      },
      (error: unknown) => {
        initialized = true;
        onError(error);
      },
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, options.initTimeoutMs ?? 2000);
  });
  await Promise.race([init, timeout]);
  clearTimeout(timer);
  reResolve();
  // Cached values that loaded after the wait still apply once they arrive.
  if (!initialized) void init.then(reResolve);
  const refreshed = Promise.resolve()
    .then(() => seams.fetchAndActivate())
    .then((changed) => {
      if (changed) adopt();
    }, onError);
  options.peers?.listen((data) => {
    const values = remoteValuesFrom(data);
    if (values !== null) apply(resolveFrom(values));
  });
  try {
    seams.onConfigUpdate({
      next() {
        // false: another page activated this update first (one shared store), so this page's own
        // values are stale; that page's message brings the update instead.
        seams.activate().then((activated) => {
          if (activated) adopt();
        }, onError);
      },
      error: onError,
      complete() {},
    });
  } catch (error) {
    onError(error);
  }
  const now = () => current ?? read();
  return {
    snapshot: () => now().policy,
    sources: () => ({ ...now().sources }),
    defaults: () => now().policy,
    teamPolicy: () => null,
    subscribe: changes.subscribe,
    refreshed,
  };
}
