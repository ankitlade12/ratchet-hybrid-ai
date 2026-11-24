// Team policy (04-UI-SPEC D8, §15 E17, §16; D-32, DASH-03), the dashboard's right-rail card,
// `id="team-policy"`. A lead, a sandbox's included, picks trust needed, cloud double-checks and the
// basis from options within POLICY's bounds, reads each choice's live sentence (in the team's own
// volume once there is one) before saving, and saves the whole policy in one write, or goes back to
// Ratchet's defaults through an inline confirm; open Workspaces use it for their next ticket. An
// agent sees the values that apply, read-only, and so does everyone before a session exists. The
// values shown are the policy in force, which the team snapshot and Remote Config keep current; a
// team snapshot that lands during unsaved edits is said, and saving replaces it. Every word comes
// from policy-text.ts.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { isOnline } from '../platform/connectivity.ts';
import { portCode, type TeamDataPort } from '../platform/data-port.ts';
import { reportFailure } from '../platform/errors.ts';
import { type ClampedPolicySource, policyRevision } from '../platform/policy-source.ts';
import { resetTeamPolicy, saveTeamPolicy } from '../platform/team-policy.ts';
import type { CurrentTeam, SessionState } from '../team/team-plane.ts';
import { Select } from '../ui/select.tsx';
import { formatCount, formatNeeded } from '../workspace/format.ts';
import { InlineConfirm } from '../workspace/inline-confirm.tsx';
import { announce } from '../workspace/live-regions.tsx';
import { TermHelp } from '../workspace/term-help.tsx';
import {
  AGENT_NOTE,
  ALREADY_DEFAULTS,
  appliesLine,
  choiceOf,
  FIELD_LABELS,
  fieldsOf,
  KEEP,
  KILL_SWITCH_NOTE,
  MID_EDIT_NOTE,
  NO_CHANGES,
  neverReachable,
  POLICY_TITLE,
  type PolicyField,
  type PolicyFields,
  PRE_SESSION_NOTE,
  PROPAGATION,
  policyFailed,
  policyOptions,
  policySentences,
  RESET,
  RESET_DONE,
  readOnlyLines,
  resetQuestion,
  SAVE,
  SAVED,
  SAVING,
  sameFields,
  sourceLine,
} from './policy-text.ts';
import './policy-card.css';

export type PolicyCardProps = {
  // The page's current team and session (the team plane's), or null before the plane starts.
  team: CurrentTeam | null;
  session: SessionState | null;
  policy: ClampedPolicySource;
  // The range's answers Nano gave on its own, per day; null before the counts load.
  nanoPerDay: number | null;
  // The team data port, for the lead's writes.
  data: () => Promise<TeamDataPort>;
  // Whether the shell has seen App Check refuse this page, for E17's cause.
  appCheckBlocked: boolean;
};

const FIELDS: readonly PolicyField[] = ['tau', 'doubleChecks', 'basis'];
const TERMS = { tau: 'Trust', doubleChecks: 'Cloud double-check', basis: 'Trust basis' } as const;
// Each field's number in a policy.
const NUMBER = { tau: 'tau', doubleChecks: 'shadowRate', basis: 'window' } as const;

type Failure = { action: 'save' | 'reset'; code: string };

// A note: its first sentence in the state's ink, then the rest (DESIGN.md, Notices).
function Note({ text, caution = false }: { text: string; caution?: boolean }) {
  const end = text.indexOf('. ');
  return (
    <div class={caution ? 'policy-note is-caution' : 'policy-note'}>
      <p>
        <strong>{end === -1 ? text : text.slice(0, end + 1)}</strong>
        {end === -1 ? '' : text.slice(end + 1)}
      </p>
    </div>
  );
}

export function PolicyCard({
  team,
  session,
  policy,
  nanoPerDay,
  data,
  appCheckBlocked,
}: PolicyCardProps) {
  // Drawn again whenever the policy changes: a team snapshot or a Remote Config update.
  policyRevision(policy).value;
  const id = useId();
  const titleId = `${id}-title`;
  const effective = policy.snapshot();
  const defaults = policy.defaults();
  const applied = policy.teamPolicy();
  const saved = fieldsOf(effective);
  // Unsaved choices, or null while the selects show the policy in force.
  const [draft, setDraft] = useState<PolicyFields | null>(null);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [confirming, setConfirming] = useState(false);
  // A team snapshot landed while the selects held unsaved choices.
  const [stale, setStale] = useState(false);
  const firstSelect = useRef<HTMLSelectElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<'first' | 'reset' | null>(null);
  const shown = draft ?? saved;
  const changed = draft !== null && !sameFields(draft, saved);
  const ready = session?.kind === 'ready' ? session : null;
  const lead = ready !== null && team !== null && team.role === 'lead' ? team : null;

  // The team document's identity: who saved it when, or none. A change of it while choices are
  // unsaved, and this page isn't the one writing, is a snapshot from another tab or window.
  const signature =
    applied === null ? 'none' : `${applied.team.teamId}|${applied.updatedBy}|${applied.updatedAt}`;
  const seen = useRef(signature);
  useEffect(() => {
    if (seen.current === signature) return;
    seen.current = signature;
    if (draft !== null && busy === null) setStale(true);
  }, [signature]);

  // §16: using the defaults moves focus to the first select; keeping the policy, back to the reset.
  // Only from a render where nothing is under way: Preact runs a render's pending effects when the
  // next render starts, and the selects of a render that was still resetting are disabled.
  useEffect(() => {
    if (busy !== null) return;
    const next = focusNext.current;
    focusNext.current = null;
    if (next === 'first') firstSelect.current?.focus();
    else if (next === 'reset') resetButton.current?.focus();
  });

  const failed = (action: Failure['action'], error: unknown) => {
    reportFailure(`team policy ${action}`, error);
    setFailure({ action, code: portCode(error) });
  };

  async function save(): Promise<void> {
    if (!changed || busy !== null || lead === null || ready === null) return;
    setStatus(null);
    setFailure(null);
    // Offline, a write would wait for the connection: say so now instead (E17).
    if (!isOnline()) {
      setFailure({ action: 'save', code: 'unavailable' });
      return;
    }
    setBusy('save');
    try {
      await saveTeamPolicy(await data(), lead.teamId, ready.uid, choiceOf(shown));
      setDraft(null);
      setStale(false);
      setStatus(SAVED);
      announce(SAVED);
    } catch (error) {
      failed('save', error);
    } finally {
      setBusy(null);
    }
  }

  async function reset(): Promise<void> {
    if (busy !== null || lead === null) return;
    setStatus(null);
    setFailure(null);
    if (!isOnline()) {
      setConfirming(false);
      setFailure({ action: 'reset', code: 'unavailable' });
      return;
    }
    setBusy('reset');
    try {
      await resetTeamPolicy(await data(), lead.teamId);
      setDraft(null);
      setStale(false);
      setConfirming(false);
      setStatus(RESET_DONE);
      announce(RESET_DONE);
      focusNext.current = 'first';
    } catch (error) {
      setConfirming(false);
      failed('reset', error);
    } finally {
      setBusy(null);
    }
  }

  const values = {
    needed: formatNeeded(effective.tau),
    window: formatCount(effective.window),
    x: formatCount(Math.round(1 / effective.shadowRate)),
  };
  const now = Date.now();
  const choice = choiceOf(shown);
  const sentences = policySentences(choice, { nanoPerDay });
  const never = neverReachable(choice);
  const source = sourceLine(
    applied === null ? null : { role: applied.team.role, updatedAt: applied.updatedAt },
    now,
  );
  return (
    <section id="team-policy" class="card policy-card" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        {POLICY_TITLE}
      </h2>
      {team !== null && <p class="policy-line is-secondary">{appliesLine(team)}</p>}
      <p class="policy-line is-secondary">{source}</p>
      {effective.killSwitch && <Note text={KILL_SWITCH_NOTE} caution />}
      {lead === null ? (
        <>
          <ul class="policy-readout">
            {readOnlyLines(effective).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {ready === null ? (
            <p class="policy-line is-secondary">{PRE_SESSION_NOTE}</p>
          ) : (
            team?.role === 'agent' && <p class="policy-line is-secondary">{AGENT_NOTE}</p>
          )}
        </>
      ) : (
        <>
          {FIELDS.map((field, index) => (
            <div key={field} class="policy-field">
              <p class="policy-field-head">
                <label for={`${id}-${field}`} class="policy-field-label">
                  {FIELD_LABELS[field]}
                </label>
                <TermHelp term={TERMS[field]} values={values} />
              </p>
              <Select
                id={`${id}-${field}`}
                selectRef={index === 0 ? firstSelect : undefined}
                value={shown[field]}
                options={policyOptions(field, {
                  current: effective[NUMBER[field]],
                  remoteDefault: defaults[NUMBER[field]],
                })}
                disabled={busy !== null}
                describedBy={`${id}-${field}-sentence`}
                onChange={(value) => {
                  setDraft({ ...shown, [field]: value });
                  setStatus(null);
                  setFailure(null);
                }}
              />
              <p id={`${id}-${field}-sentence`} class="policy-line">
                {sentences[field]}
              </p>
            </div>
          ))}
          {never !== null && <Note text={never} caution />}
          <p class="policy-line is-secondary">{PROPAGATION}</p>
          {stale && <Note text={MID_EDIT_NOTE} />}
          <div class="policy-actions">
            <div class="policy-action">
              <button
                type="button"
                class="button button-secondary"
                aria-disabled={changed && busy === null ? undefined : 'true'}
                aria-busy={busy === 'save' ? 'true' : undefined}
                aria-describedby={
                  !changed && busy !== 'save'
                    ? `${id}-save-reason`
                    : failure?.action === 'save'
                      ? `${id}-error`
                      : undefined
                }
                onClick={() => void save()}
              >
                {busy === 'save' ? SAVING : SAVE}
              </button>
              {!changed && busy !== 'save' && (
                <p id={`${id}-save-reason`} class="disabled-reason">
                  {NO_CHANGES}
                </p>
              )}
            </div>
            {confirming ? (
              <InlineConfirm
                question={resetQuestion(lead)}
                confirm={RESET}
                keep={KEEP}
                busy={busy === 'reset'}
                onConfirm={() => void reset()}
                onKeep={() => {
                  setConfirming(false);
                  focusNext.current = 'reset';
                }}
              />
            ) : (
              <div class="policy-action">
                <button
                  ref={resetButton}
                  type="button"
                  class="text-button"
                  aria-disabled={applied === null || busy !== null ? 'true' : undefined}
                  aria-describedby={applied === null ? `${id}-reset-reason` : undefined}
                  onClick={() => {
                    if (applied === null || busy !== null) return;
                    setStatus(null);
                    setFailure(null);
                    setConfirming(true);
                  }}
                >
                  {RESET}
                </button>
                {applied === null && (
                  <p id={`${id}-reset-reason`} class="disabled-reason">
                    {ALREADY_DEFAULTS}
                  </p>
                )}
              </div>
            )}
          </div>
          {status !== null && <p class="policy-line">{status}</p>}
          {failure !== null && (
            <div class="policy-error" role="status">
              <p id={`${id}-error`}>
                {policyFailed(failure.action, failure.code, {
                  online: isOnline(),
                  appCheckBlocked,
                })}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
