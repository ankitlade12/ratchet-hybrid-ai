// The team policy card's words (04-UI-SPEC D8, §15 E17; D-32, DF-09), pure: the options each field
// offers within POLICY's bounds, the sentence beside each field, recomputed on every change before
// saving so a lead reads what a choice costs in privacy and speed, in the team's own volume once
// there is one, and every status and error the card says. Every count comes from the router's own
// trust math; none is typed in. Fixture-safe: values only from dependency-free modules.
import { POLICY_OUT_OF_RANGE, type TeamPolicyChoice } from '../platform/team-policy.ts';
import { formatDate } from '../team/team-text.ts';
import { formatCount, formatNeeded, plural } from '../workspace/format.ts';
import { straightMatchesNeeded } from '../workspace/trust-numbers.ts';

// The options, both of POLICY's ends included (edge DASH-03 boundary): trust needed, cloud
// double-checks as 1 in N (stored as exactly 1/N), and the basis.
export const TAU_OPTIONS: readonly number[] = [0.8, 0.825, 0.85, 0.875, 0.9, 0.925, 0.95, 0.97];
export const DOUBLE_CHECK_OPTIONS: readonly number[] = [2, 3, 4, 5, 10, 20];
export const BASIS_OPTIONS: readonly number[] = [50, 100, 150, 200, 300, 400, 500];

export type PolicyField = 'tau' | 'doubleChecks' | 'basis';
export type FieldOption = { value: string; label: string };
// What the three selects hold: each option's value is the number it saves, as a string, so the
// double-checks hold their rate (1/N) and an off-list value is kept as it is.
export type PolicyFields = Record<PolicyField, string>;

export const POLICY_TITLE = 'Team policy';
export const FIELD_LABELS: Readonly<Record<PolicyField, string>> = {
  tau: 'Trust needed before Nano answers on its own',
  doubleChecks: 'Cloud double-checks',
  basis: 'Trust is based on',
};

export function appliesLine(team: { name: string; sandbox: boolean }): string {
  return team.sandbox
    ? 'Applies to your own tickets in your sandbox.'
    : `Applies to everyone in ${team.name}.`;
}

export const PROPAGATION =
  'Open Workspaces use the new values for their next ticket, usually within seconds. Workspaces that are offline pick them up when they reconnect.';
export const KILL_SWITCH_NOTE =
  'On-device answers are paused by Ratchet right now, so these settings apply once they’re back.';
export const MID_EDIT_NOTE =
  'The team policy changed in another tab or window. Saving replaces it with the values here.';
export const AGENT_NOTE = 'Your team lead sets these.';
export const PRE_SESSION_NOTE = 'You can set a team policy once your sandbox starts.';

export const SAVE = 'Save team policy';
export const SAVING = 'Saving…';
export const NO_CHANGES = 'No changes to save.';
export const SAVED = 'Saved. Open Workspaces use it for their next ticket.';
export const RESET = 'Use Ratchet’s defaults';
export const KEEP = 'Keep team policy';
export const ALREADY_DEFAULTS = 'Already on Ratchet’s defaults.';
export const RESET_DONE = 'Back to Ratchet’s defaults.';

export function resetQuestion(team: { name: string; sandbox: boolean }): string {
  return team.sandbox
    ? 'Go back to Ratchet’s defaults for your sandbox?'
    : `Go back to Ratchet’s defaults for ${team.name}? Open Workspaces use them for their next ticket.`;
}

const DEFAULT_TAG = ' (Ratchet’s default)';
const NOW_TAG = ' (now)';

// Each field's option for one number, without its tag.
function plainOption(field: PolicyField, value: number): FieldOption {
  switch (field) {
    case 'tau':
      return { value: String(value), label: formatNeeded(value) };
    case 'doubleChecks':
      return { value: String(value), label: `About 1 in ${formatCount(Math.round(1 / value))}` };
    case 'basis':
      return { value: String(value), label: `the last ${formatCount(value)} reviewed tickets` };
  }
}

// The numbers a field offers, in its own order: trust needed and the basis rising, the
// double-checks from 1 in 2 to 1 in 20, so their rates fall.
function offered(field: PolicyField): number[] {
  switch (field) {
    case 'tau':
      return [...TAU_OPTIONS];
    case 'doubleChecks':
      return DOUBLE_CHECK_OPTIONS.map((n) => 1 / n);
    case 'basis':
      return [...BASIS_OPTIONS];
  }
}

// Each field's options (D8): the option equal to Remote Config's value says it is Ratchet's
// default, and a current value that isn't on the list is added once, in its place, as "(now)" (or
// as Ratchet's default when it is Remote Config's value), so the select always shows what applies.
// `current` and `remoteDefault` are the field's numbers: trust needed, the double-check rate, and
// the basis.
export function policyOptions(
  field: PolicyField,
  { current, remoteDefault }: { current: number; remoteDefault: number },
): FieldOption[] {
  const values = offered(field);
  if (!values.includes(current)) {
    values.push(current);
    values.sort((a, b) => (field === 'doubleChecks' ? b - a : a - b));
  }
  return values.map((value) => {
    const option = plainOption(field, value);
    const tag =
      value === remoteDefault
        ? DEFAULT_TAG
        : value === current && !offered(field).includes(value)
          ? NOW_TAG
          : '';
    return { value: option.value, label: `${option.label}${tag}` };
  });
}

// The selects' values for a policy's three numbers.
export function fieldsOf(policy: TeamPolicyChoice): PolicyFields {
  return {
    tau: String(policy.tau),
    doubleChecks: String(policy.shadowRate),
    basis: String(policy.window),
  };
}

// What saving writes for the selects' values: each option's own number, so 1 in N is exactly 1/N
// (edge DASH-03 precision) and a saved value reads back as the same option.
export function choiceOf(fields: PolicyFields): TeamPolicyChoice {
  return {
    tau: Number(fields.tau),
    shadowRate: Number(fields.doubleChecks),
    window: Number(fields.basis),
  };
}

export const sameFields = (a: PolicyFields, b: PolicyFields) =>
  a.tau === b.tau && a.doubleChecks === b.doubleChecks && a.basis === b.basis;

// {k0}: the straight matches with the team's final answers Nano needs from a fresh start before its
// trust's low end reaches the trust needed (lowerBound, core/trust.ts).
export function neededMatches(tau: number): number {
  return straightMatchesNeeded(0, 0, tau);
}

// {k0} for each trust needed the form offers.
export const NEEDED_MATCHES: ReadonlyMap<number, number> = new Map(
  TAU_OPTIONS.map((tau) => [tau, neededMatches(tau)]),
);

export type PolicySentences = Record<PolicyField, string>;

const DOUBLE_CHECK_TAIL =
  'More double-checks notice sooner when Nano starts to slip. Fewer keep more ticket text on your team’s devices.';

// "about 14 ticket texts a day go", "about 1 ticket text a day goes", "fewer than 1 … goes".
function textsADay(perDay: number): string {
  if (perDay < 1) return 'fewer than 1 ticket text a day goes';
  const n = Math.round(perDay);
  return n === 1
    ? 'about 1 ticket text a day goes'
    : `about ${formatCount(n)} ticket texts a day go`;
}

// D8's live sentences for the choice the selects hold now. `nanoPerDay` is the range's answers Nano
// gave on its own, per day: with about one or more ({L} ≥ 1) the double-checks read in that volume
// (DF-09), and otherwise as a rate.
export function policySentences(
  choice: TeamPolicyChoice,
  { nanoPerDay }: { nanoPerDay: number | null },
): PolicySentences {
  const needed = formatNeeded(choice.tau);
  const x = Math.round(1 / choice.shadowRate);
  const daily = nanoPerDay === null ? 0 : Math.round(nanoPerDay);
  const doubleChecks =
    daily >= 1
      ? `At about 1 in ${formatCount(x)}, with about ${plural(daily, 'answer', 'answers')} a day that Nano gives on its own, ${textsADay(daily / x)} to the cloud for double-checks.`
      : `At about 1 in ${formatCount(x)}, about ${Math.round(choice.shadowRate * 100)}% of the answers Nano gives on its own send their ticket text to the cloud for a double-check.`;
  return {
    tau: `At ${needed}, Nano answers on its own after about ${plural(neededMatches(choice.tau), 'match', 'matches')} in a row with your team’s final answers, counted on each device from a fresh start. Higher keeps more tickets in the cloud until Nano has proven itself for longer.`,
    doubleChecks: `${doubleChecks} ${DOUBLE_CHECK_TAIL}`,
    basis: `Each device counts its own last ${formatCount(choice.window)} reviewed tickets. A bigger basis reacts more slowly when your tickets change; a smaller one reacts faster, and each mismatch weighs more.`,
  };
}

// D8's caution when the straight matches needed exceed the basis, so Nano could never answer on
// its own; null otherwise. Saving stays allowed: both values are in bounds, and reversible.
export function neverReachable(choice: TeamPolicyChoice): string | null {
  const k0 = neededMatches(choice.tau);
  if (k0 <= choice.window) return null;
  return `With trust needed at ${formatNeeded(choice.tau)}, Nano needs ${formatCount(k0)} matches in a row, more than the last ${formatCount(choice.window)} tickets can hold, so Nano would never answer on its own. Choose a bigger basis or lower trust needed.`;
}

// The read-only lines an agent sees, and everyone before a session exists (D8).
export function readOnlyLines(policy: TeamPolicyChoice): string[] {
  return [
    `Trust needed before Nano answers on its own: ${formatNeeded(policy.tau)}`,
    `Cloud double-checks: about 1 in ${formatCount(Math.round(1 / policy.shadowRate))}`,
    `Trust is based on the last ${formatCount(policy.window)} reviewed tickets`,
  ];
}

// D8's source line: whose values apply now, and since when.
export function sourceLine(
  applied: { role: 'lead' | 'agent'; updatedAt: number | null } | null,
  now: number,
): string {
  if (applied === null) return 'Now: Ratchet’s defaults';
  const who = applied.role === 'lead' ? 'set by you' : 'set by your team lead';
  return applied.updatedAt === null
    ? `Now: ${who}`
    : `Now: ${who} on ${formatDate(applied.updatedAt, now)}`;
}

// What the page knows when a save or reset fails: the browser's connectivity, and whether the
// shell has seen App Check refuse this page (Firestore reports that refusal as permission-denied).
export type PolicyFailureContext = { online: boolean; appCheckBlocked: boolean };

// E17's {cause}, from the failure's code and the page's context alone, never a message.
function policyCause(
  action: 'save' | 'reset',
  code: string,
  context: PolicyFailureContext,
): string {
  if (!context.online || code === 'unavailable') return 'you’re offline';
  if (context.appCheckBlocked || code.startsWith('appCheck/')) {
    return 'App Check blocked the request';
  }
  if (code === 'permission-denied') return 'only the team lead can change it';
  if (action === 'save' && (code === POLICY_OUT_OF_RANGE || code === 'invalid-argument')) {
    return 'the values were outside Ratchet’s limits';
  }
  return 'the request failed';
}

export function policyFailed(
  action: 'save' | 'reset',
  code: string,
  context: PolicyFailureContext,
): string {
  const cause = policyCause(action, code, context);
  return action === 'save'
    ? `Ratchet couldn’t save the team policy: ${cause}. Nothing changed.`
    : `Ratchet couldn’t go back to Ratchet’s defaults: ${cause}. The team policy is unchanged.`;
}
