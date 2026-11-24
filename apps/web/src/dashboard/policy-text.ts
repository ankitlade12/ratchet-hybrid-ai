// The team policy card's words (04-UI-SPEC D8; D-32, DF-09), pure: the options each field offers
// within POLICY's bounds and the sentence beside each field, recomputed on every change before
// saving, so a lead reads what a choice costs before making it. Every count comes from the
// router's own trust math; none is typed in. Fixture-safe: values only from dependency-free modules.
import type { TeamPolicyChoice } from '../platform/team-policy.ts';
import { formatCount, formatNeeded, plural } from '../workspace/format.ts';
import { straightMatchesNeeded } from '../workspace/trust-numbers.ts';

// The options, both of POLICY's ends included (edge DASH-03 boundary): trust needed, cloud
// double-checks as 1 in N (stored as exactly 1/N), and the basis.
export const TAU_OPTIONS: readonly number[] = [0.8, 0.825, 0.85, 0.875, 0.9, 0.925, 0.95, 0.97];
export const DOUBLE_CHECK_OPTIONS: readonly number[] = [2, 3, 4, 5, 10, 20];
export const BASIS_OPTIONS: readonly number[] = [50, 100, 150, 200, 300, 400, 500];

export type PolicyField = 'tau' | 'doubleChecks' | 'basis';
export type FieldOption = { value: string; label: string };
// What the three selects hold, as their option values.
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
export const SAVE = 'Save team policy';
export const SAVING = 'Saving…';
export const NO_CHANGES = 'No changes to save.';
export const SAVED = 'Saved. Open Workspaces use it for their next ticket.';
export const SAVE_FAILED =
  'Ratchet couldn’t save the team policy: the request failed. Nothing changed.';

const doubleCheckLabel = (n: number) => `About 1 in ${formatCount(n)}`;
const basisLabel = (n: number) => `the last ${formatCount(n)} reviewed tickets`;

// Each field's options, as values and labels.
export function policyOptions(field: PolicyField): FieldOption[] {
  switch (field) {
    case 'tau':
      return TAU_OPTIONS.map((tau) => ({ value: String(tau), label: formatNeeded(tau) }));
    case 'doubleChecks':
      return DOUBLE_CHECK_OPTIONS.map((n) => ({ value: String(n), label: doubleCheckLabel(n) }));
    case 'basis':
      return BASIS_OPTIONS.map((n) => ({ value: String(n), label: basisLabel(n) }));
  }
}

// The selects' values for a policy's three numbers: trust needed and the basis as themselves, the
// double-checks as the N of "1 in N".
export function fieldsOf(policy: TeamPolicyChoice): PolicyFields {
  return {
    tau: String(policy.tau),
    doubleChecks: String(Math.round(1 / policy.shadowRate)),
    basis: String(policy.window),
  };
}

// What saving writes for the selects' values: 1 in N is stored as exactly 1/N (edge DASH-03
// precision), so a saved value reads back as the same option.
export function choiceOf(fields: PolicyFields): TeamPolicyChoice {
  return {
    tau: Number(fields.tau),
    shadowRate: 1 / Number(fields.doubleChecks),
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

export type PolicySentences = Record<PolicyField, string>;

// D8's live sentences for the choice the selects hold now.
export function policySentences(choice: TeamPolicyChoice): PolicySentences {
  const needed = formatNeeded(choice.tau);
  const x = formatCount(Math.round(1 / choice.shadowRate));
  const pct = Math.round(choice.shadowRate * 100);
  return {
    tau: `At ${needed}, Nano answers on its own after about ${plural(neededMatches(choice.tau), 'match', 'matches')} in a row with your team’s final answers, counted on each device from a fresh start. Higher keeps more tickets in the cloud until Nano has proven itself for longer.`,
    doubleChecks: `At about 1 in ${x}, about ${pct}% of the answers Nano gives on its own send their ticket text to the cloud for a double-check. More double-checks notice sooner when Nano starts to slip. Fewer keep more ticket text on your team’s devices.`,
    basis: `Each device counts its own last ${formatCount(choice.window)} reviewed tickets. A bigger basis reacts more slowly when your tickets change; a smaller one reacts faster, and each mismatch weighs more.`,
  };
}

// The read-only lines an agent sees, and everyone before a session exists (D8).
export function readOnlyLines(policy: TeamPolicyChoice): string[] {
  return [
    `Trust needed before Nano answers on its own: ${formatNeeded(policy.tau)}`,
    `Cloud double-checks: about 1 in ${formatCount(Math.round(1 / policy.shadowRate))}`,
    `Trust is based on the last ${formatCount(policy.window)} reviewed tickets`,
  ];
}
