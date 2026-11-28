// Settings' words (UI-SPEC §13 S2 to S5, §14 E11, §17): every sentence the Settings cards print,
// built from plain values, so each reads one way and the tests pin it. Pure: the Workspace's
// formats and labels, and the router's bank rule.
import {
  type BankEntry,
  type Category,
  type EffectivePolicy,
  type FieldGroup,
  type PolicyKey,
  RECOVERY_STREAK,
  shouldAutoExclude,
} from '@ratchet/router';
import type { PolicyTag } from '../platform/policy-source.ts';
import type { TeamRole } from '../team/team-service.ts';
import {
  formatCount,
  formatDay,
  formatNeeded,
  formatSeconds,
  modelDisplayName,
  plural,
} from '../workspace/format.ts';
import type { GlossaryTerm, GlossaryValues } from '../workspace/glossary.ts';
import { CATEGORY_LABELS } from '../workspace/labels.ts';
import { SEEDED_TAG, trustText } from '../workspace/receipt-text.ts';
import type { TrustNumbers } from '../workspace/trust-numbers.ts';

// S3, the example bank.
export function bankCountLine(total: number, excluded: number): string {
  return `${plural(total, 'example', 'examples')} on this device · ${formatCount(excluded)} excluded`;
}

export const BANK_EXPLAINER =
  'Reviewed tickets join the example bank. Nano uses the 3 most similar as examples, and they stay on this device.';

export function bankEmptyLine(min: number): string {
  return `The example bank is empty. Tickets join it when you confirm, correct or copy them. Nano needs ${formatCount(min)} before it can answer on its own.`;
}

export const BANK_ALREADY_EMPTY = 'The example bank is already empty.';

export const CLEAR_TITLE = 'Clear the example bank?';

export function clearDialogBody(count: number): string {
  const what = count === 1 ? 'the 1 example' : `all ${formatCount(count)} examples`;
  return `This deletes ${what} in this browser and resets trust for triage, urgency and drafts to n=0. Tickets go to the cloud until Nano re-proves itself. Other Ratchet tabs and panels on this device update too. This can’t be undone.`;
}

export const CLEARED_STATUS = 'Example bank cleared. Trust restarts at n=0.';

// E11, said where the action was taken.
export const CLEAR_FAILED = 'Ratchet couldn’t clear the example bank. Nothing was deleted.';
export const READ_FAILED = 'Ratchet couldn’t read this from storage. Reload Ratchet to try again.';

// The list shows this many rows, then "Show 50 more" (§13 S3).
export const BANK_PAGE = 50;

// Newest first, by when each example joined the bank; ties by ticket ID, so the order is stable.
export function bankRows<T extends { createdAt: number; ticketId: string }>(
  entries: readonly T[],
): T[] {
  return [...entries].sort(
    (a, b) =>
      b.createdAt - a.createdAt || (a.ticketId < b.ticketId ? -1 : a.ticketId > b.ticketId ? 1 : 0),
  );
}

const SOURCE_TAGS: Readonly<Record<BankEntry['source'], string>> = {
  agent: 'Your correction',
  cloud: 'Cloud answer',
  device: 'Nano’s answer, confirmed',
};

export function sourceTag(source: BankEntry['source']): string {
  return SOURCE_TAGS[source];
}

// How often Nano used the example, and how often that agreed; the zero rule for none agreeing.
export function usageLine({ uses, agreeCount }: Pick<BankEntry, 'uses' | 'agreeCount'>): string {
  if (uses === 0) return 'not used yet';
  if (agreeCount === 0) return `observed 0 agreements in ${plural(uses, 'use', 'uses')}`;
  return `used ${plural(uses, 'time', 'times')} · ${formatCount(agreeCount)} of ${formatCount(uses)} agreed`;
}

// Why an excluded example is out: the agent's own choice first, then the router's rule for an
// example that kept disagreeing, else the instruction-like text it entered with.
export function excludedReason(
  entry: Pick<BankEntry, 'agreeCount' | 'disagreeCount'>,
  byYou: boolean,
): string {
  if (byYou) return 'by you';
  if (shouldAutoExclude(entry)) {
    return `after ${plural(entry.disagreeCount, 'disagreement', 'disagreements')}`;
  }
  return 'instruction-like text';
}

// Far more than 2 lines hold at the card's widest; the line clamp does the rest (§18 long-text).
const SNIPPET_MAX = 240;

// The example's text with its lines kept, so the subject line leads, each line's runs of spaces
// folded and blank lines dropped; cut on whole characters, so an emoji is never split (code review
// B IN-11).
export function snippet(text: string): string {
  const lines = Array.from(
    text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line !== '')
      .join('\n'),
  );
  const whole = lines.join('');
  return lines.length <= SNIPPET_MAX ? whole : `${lines.slice(0, SNIPPET_MAX).join('').trimEnd()}…`;
}

// S2, trust on this device: each row reads as the receipt's trust does; drafts are "learning"
// until trusted (§17.3). Triage and urgency add the receipt's calm "· seeded" while the sample
// inbox's outcomes count (D-26, §13.5); drafts are never seeded.
export function trustRowText(
  group: FieldGroup,
  numbers: TrustNumbers,
  tau: number,
  seeded = false,
): string {
  if (group === 'draft' && !numbers.trusted) {
    return `Nano’s drafts: learning (n=${formatCount(numbers.n)})`;
  }
  const text = trustText(numbers, tau);
  return seeded && group !== 'draft' ? `${text} · ${SEEDED_TAG}` : text;
}

// Ratchet's sample inbox in Settings (D-26; UI-SPEC §12.1, §13.5). S3 tags its own examples
// "Sample inbox" in place of their source and says when it was loaded; S2's note says how many
// outcomes each group still counts from it, and that they leave the window.
export const SAMPLE_INBOX_TAG = 'Sample inbox';

export function bankRowTag(
  entry: Pick<BankEntry, 'ticketId' | 'source'>,
  sampleIds: ReadonlySet<string> | null,
): string {
  return sampleIds?.has(entry.ticketId) === true ? SAMPLE_INBOX_TAG : sourceTag(entry.source);
}

export function sampleInboxLine(loadedAt: number, count: number): string {
  return `Includes Ratchet’s sample inbox, loaded ${formatDay(loadedAt)}: ${plural(count, 'example', 'examples')}.`;
}

type SeededCounts = Readonly<Record<'triage' | 'urgency', { seeded: number; n: number }>>;

// Null once no group counts a seeded outcome: the label has cleared.
export function seededNote(seeded: SeededCounts, loadedAt: number, window: number): string | null {
  const groups = (['triage', 'urgency'] as const).filter((group) => seeded[group].seeded > 0);
  const first = groups[0];
  if (first === undefined) return null;
  const parts = groups.map(
    (group) =>
      `${formatCount(seeded[group].seeded)} of ${plural(seeded[group].n, `${group} outcome`, `${group} outcomes`)}`,
  );
  const verb = groups.length === 1 && seeded[first].seeded === 1 ? 'comes' : 'come';
  const last = formatCount(window);
  return `Seeded: ${parts.join(' and ')} ${verb} from Ratchet’s sample inbox, loaded ${formatDay(loadedAt)}. Trust counts only its last ${last} outcomes, so after ${last} reviewed tickets that count toward trust, none of these remain.`;
}

export function demotedLine(categories: readonly Category[]): string | null {
  if (categories.length === 0) return null;
  const names = categories.map((category) => CATEGORY_LABELS[category]).join(', ');
  return `In the cloud for now: ${names}. Each returns after Nano matches ${RECOVERY_STREAK} in a row.`;
}

const UNKNOWN = 'unknown';

export function versionLine(parts: {
  chromeMajor: string;
  browserBrand: string;
  teacherModelId: string;
}): string {
  const chrome = parts.chromeMajor === UNKNOWN ? 'Chrome' : `Chrome ${parts.chromeMajor}`;
  const on = parts.browserBrand === UNKNOWN ? '' : ` on ${parts.browserBrand}`;
  return `Trust is measured separately for each Chrome version, cloud model and version of Ratchet’s instructions. Now: ${chrome}${on} · ${modelDisplayName(parts.teacherModelId)}.`;
}

export const NO_NANO_TRUST =
  'Nano isn’t available in this browser, so there’s no on-device trust to show.';

// S5, how Ratchet decides (D-37): the policy as sentences, each with where its value came from
// (clampParam's source, or the team's policy document, D-31) and the term help it needs. The prompt
// version and the thinking level stay off the page: they mean nothing to the agent.
export type PolicyRow = {
  key: PolicyKey;
  text: string;
  source: string;
  help: GlossaryTerm | null;
  values?: GlossaryValues;
};

// A value the team's document sets reads as its lead's choice (04-UI-SPEC §14): "set by you" for
// the lead, a sandbox's included, and "set by your team lead" for an agent. A team value past a
// bound is tagged "held at its limit" first, as any clamped value is.
export const SET_BY_YOU = 'set by you';
export const SET_BY_LEAD = 'set by your team lead';

function policyTag(tag: PolicyTag, role: TeamRole | null): string {
  switch (tag) {
    case 'team':
      return role === 'lead' ? SET_BY_YOU : SET_BY_LEAD;
    case 'remote':
      return 'set remotely';
    case 'clamped':
      return 'held at its limit';
    case 'default':
      return 'built-in default';
  }
}

// `role` is the reader's in the team whose policy applies, or null with no team policy.
export function policySentences(
  policy: EffectivePolicy,
  sources: Record<PolicyKey, PolicyTag>,
  role: TeamRole | null = null,
): PolicyRow[] {
  const needed = formatNeeded(policy.tau);
  const window = formatCount(policy.window);
  const x = formatCount(Math.round(1 / policy.shadowRate));
  const row = (
    key: PolicyKey,
    text: string,
    help: GlossaryTerm | null = null,
    values?: GlossaryValues,
  ): PolicyRow => ({
    key,
    text,
    source: policyTag(sources[key], role),
    help,
    ...(values === undefined ? {} : { values }),
  });
  return [
    row('trust_tau', `Trust needed to answer on device: ${needed}`, 'Trust', { needed }),
    row('trust_window', `Trust is based on your last ${window} reviewed tickets`, 'Trust basis', {
      window,
    }),
    row(
      'shadow_rate',
      `Cloud double-checks: about 1 in ${x} on-device answers`,
      'Cloud double-check',
      { x },
    ),
    row(
      'bank_min_size',
      `Nano answers on its own once the example bank holds ${plural(policy.bankMinSize, 'ticket', 'tickets')}`,
      'Example bank',
    ),
    row(
      'cloud_deadline_ms',
      `If the cloud takes longer than ${formatSeconds(policy.cloudDeadlineMs)}, Ratchet shows the on-device answer, unverified`,
      'Unverified',
    ),
    row(
      'draft_heavy_edit_ratio',
      `A draft counts as heavily edited when more than ${Math.round(policy.draftHeavyEditRatio * 100)}% of its words change`,
    ),
    row('cloud_model_id', `Cloud model: ${modelDisplayName(policy.cloudModelId)}`),
    row(
      'local_routing_kill_switch',
      policy.killSwitch
        ? 'On-device answers: paused by Ratchet’s policy'
        : 'On-device answers: allowed',
    ),
  ];
}

export const POLICY_FOOTER =
  'Read-only. Ratchet sets these remotely and keeps each within built-in limits.';

// S5's footer by whose policy applies (04-UI-SPEC §14): Ratchet's own (03's text), the team lead's
// for an agent, or the reader's own for a lead, a sandbox's included, who gets "Change team policy".
export function policyFooter(team: { name: string; sandbox: boolean; role: TeamRole } | null): {
  text: string;
  change: boolean;
} {
  if (team === null) return { text: POLICY_FOOTER, change: false };
  return team.role === 'agent'
    ? {
        text: `Read-only. Your team lead sets the first three for ${team.name}; Ratchet sets the rest remotely and keeps each within built-in limits.`,
        change: false,
      }
    : {
        text: 'Your team policy sets the first three. Ratchet sets the rest remotely and keeps each within built-in limits.',
        change: true,
      };
}

export const CHANGE_TEAM_POLICY = 'Change team policy';

// The dashboard's team policy card, keeping the panel's hint (§7).
export function changePolicyHref(surface: 'panel' | 'tab'): string {
  return `/app/dashboard${surface === 'panel' ? '?surface=panel' : ''}#team-policy`;
}
