// Team policy (04-UI-SPEC D8; D-32, DASH-03), the dashboard's right-rail card, `id="team-policy"`.
// A lead, a sandbox's included, picks trust needed, cloud double-checks and the basis from options
// within POLICY's bounds, reads each choice's live sentence before saving, and saves the whole
// policy in one write; open Workspaces use it for their next ticket. Everyone else sees the values
// that apply, read-only. The values shown are the policy in force, which the team snapshot and
// Remote Config keep current; every word comes from policy-text.ts.
import { useId, useState } from 'preact/hooks';
import type { TeamDataPort } from '../platform/data-port.ts';
import { reportFailure } from '../platform/errors.ts';
import { type ClampedPolicySource, policyRevision } from '../platform/policy-source.ts';
import { saveTeamPolicy } from '../platform/team-policy.ts';
import type { CurrentTeam, SessionState } from '../team/team-plane.ts';
import { Select } from '../ui/select.tsx';
import { formatCount, formatNeeded } from '../workspace/format.ts';
import { announce } from '../workspace/live-regions.tsx';
import { TermHelp } from '../workspace/term-help.tsx';
import {
  appliesLine,
  choiceOf,
  FIELD_LABELS,
  fieldsOf,
  NO_CHANGES,
  POLICY_TITLE,
  type PolicyField,
  type PolicyFields,
  PROPAGATION,
  policyOptions,
  policySentences,
  readOnlyLines,
  SAVE,
  SAVE_FAILED,
  SAVED,
  SAVING,
  sameFields,
} from './policy-text.ts';
import './policy-card.css';

export type PolicyCardProps = {
  // The page's current team and session (the team plane's), or null before the plane starts.
  team: CurrentTeam | null;
  session: SessionState | null;
  policy: ClampedPolicySource;
  // The range's answers Nano gave on its own, per day; null before the counts load.
  nanoPerDay: number | null;
  // The team data port, for the lead's write.
  data: () => Promise<TeamDataPort>;
};

const FIELDS: readonly PolicyField[] = ['tau', 'doubleChecks', 'basis'];

export function PolicyCard({ team, session, policy, data }: PolicyCardProps) {
  // Drawn again whenever the policy changes: a team snapshot or a Remote Config update.
  policyRevision(policy).value;
  const id = useId();
  const titleId = `${id}-title`;
  const effective = policy.snapshot();
  const saved = fieldsOf(effective);
  // Unsaved choices, or null while the selects show the policy in force.
  const [draft, setDraft] = useState<PolicyFields | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const shown = draft ?? saved;
  const changed = draft !== null && !sameFields(draft, saved);
  const lead = team !== null && team.role === 'lead' && session?.kind === 'ready';

  async function save(): Promise<void> {
    if (!changed || saving || team === null || session?.kind !== 'ready') return;
    setSaving(true);
    setStatus(null);
    setFailed(false);
    try {
      await saveTeamPolicy(await data(), team.teamId, session.uid, choiceOf(shown));
      setDraft(null);
      setStatus(SAVED);
      announce(SAVED);
    } catch (error) {
      reportFailure('team policy save', error);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  const values = {
    needed: formatNeeded(effective.tau),
    window: formatCount(effective.window),
    x: formatCount(Math.round(1 / effective.shadowRate)),
  };
  const sentences = policySentences(choiceOf(shown));
  return (
    <section id="team-policy" class="card policy-card" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        {POLICY_TITLE}
      </h2>
      {team !== null && <p class="policy-line is-secondary">{appliesLine(team)}</p>}
      {lead ? (
        <>
          {FIELDS.map((field) => (
            <div key={field} class="policy-field">
              <div class="policy-field-head">
                <label for={`${id}-${field}`} class="policy-field-label">
                  {FIELD_LABELS[field]}
                </label>
                <TermHelp
                  term={
                    field === 'tau'
                      ? 'Trust'
                      : field === 'doubleChecks'
                        ? 'Cloud double-check'
                        : 'Trust basis'
                  }
                  values={values}
                />
              </div>
              <Select
                id={`${id}-${field}`}
                value={shown[field]}
                options={policyOptions(field)}
                disabled={saving}
                describedBy={`${id}-${field}-sentence`}
                onChange={(value) => {
                  setDraft({ ...shown, [field]: value });
                  setStatus(null);
                  setFailed(false);
                }}
              />
              <p id={`${id}-${field}-sentence`} class="policy-line">
                {sentences[field]}
              </p>
            </div>
          ))}
          <p class="policy-line is-secondary">{PROPAGATION}</p>
          <div class="policy-actions">
            <button
              type="button"
              class="button button-secondary"
              aria-disabled={changed && !saving ? undefined : 'true'}
              aria-busy={saving ? 'true' : undefined}
              aria-describedby={changed ? undefined : `${id}-reason`}
              onClick={() => void save()}
            >
              {saving ? SAVING : SAVE}
            </button>
            {!changed && !saving && (
              <p id={`${id}-reason`} class="disabled-reason">
                {NO_CHANGES}
              </p>
            )}
          </div>
          {status !== null && <p class="policy-line">{status}</p>}
          {failed && (
            <p class="policy-error" role="status">
              {SAVE_FAILED}
            </p>
          )}
        </>
      ) : (
        <ul class="policy-readout">
          {readOnlyLines(effective).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
