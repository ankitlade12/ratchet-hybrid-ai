// Settings' words (UI-SPEC §13 S2 to S5, §14 E11, §17): every sentence the Settings cards print,
// built from plain values, so each reads one way and the tests pin it. Pure: the Workspace's
// formats and labels, and the router's bank rule.
import {
  type BankEntry,
  type Category,
  type ClampSource,
  type EffectivePolicy,
  type FieldGroup,
  type PolicyKey,
  RECOVERY_STREAK,
  shouldAutoExclude,
} from '@ratchet/router';
import { formatCount, modelDisplayName, plural } from '../workspace/format.ts';
import type { GlossaryTerm, GlossaryValues } from '../workspace/glossary.ts';
import { CATEGORY_LABELS } from '../workspace/labels.ts';
import { trustText } from '../workspace/receipt-text.ts';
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
// folded and blank lines dropped.
export function snippet(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');
  return lines.length <= SNIPPET_MAX ? lines : `${lines.slice(0, SNIPPET_MAX).trimEnd()}…`;
}

// S2, trust on this device: each row reads as the receipt's trust does; drafts are "learning"
// until trusted (§17.3).
export function trustRowText(group: FieldGroup, numbers: TrustNumbers, tau: number): string {
  if (group === 'draft' && numbers.n > 0 && !numbers.trusted) {
    return `Nano’s drafts: learning (n=${formatCount(numbers.n)})`;
  }
  return trustText(numbers, tau);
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

// S5, how Ratchet decides (D-37): the policy as sentences. Contract stub (03-11 Task 3 RED).
export type PolicyRow = {
  key: PolicyKey;
  text: string;
  source: string;
  help: GlossaryTerm | null;
  values?: GlossaryValues;
};

export function policySentences(
  _policy: EffectivePolicy,
  _sources: Record<PolicyKey, ClampSource>,
): PolicyRow[] {
  return [];
}

export const POLICY_FOOTER = '';
