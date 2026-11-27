// Export and import's words (UI-SPEC §12, §16 E30 to E32; BANK-04, D-20 to D-22): every sentence the
// two dialogs, the refusal notice and the statuses print, built from plain values so each reads one
// way and the tests pin it. The limits come from the validator's constants, never typed into copy.
// Pure: the Workspace's formats and the router's bank-file module.

import type { ResetPart, VersionKeyParts } from '@ratchet/router';
import {
  MAX_EXAMPLE_CHARS,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_EXAMPLES,
  type RefusalCode,
} from '@ratchet/router/bank-file';
import type { ImportPreview } from '../app/bank-file-actions.ts';
import type { Surface } from '../platform/embed.ts';
import { formatCount, plural } from '../workspace/format.ts';

// §12.1: the actions row, in order.
export const EXPORT_BUTTON = 'Export the example bank';
export const IMPORT_BUTTON = 'Import an example bank file';
export const IMPORT_READING = 'Reading the file…';
export const EXPORT_EMPTY = 'The example bank is empty, so there’s nothing to export.';

// §12.2: the export dialog.
export const EXPORT_TITLE = 'Export the example bank';
export const INCLUDE_TRUST = 'Include the trust record';
export const EXPORT_CLOSE = 'Close without exporting';
export const EXPORT_DOWNLOAD = 'Download the file';
export const EXPORT_PREPARING = 'Preparing the file…';
export const EXPORT_FAILED = 'Ratchet couldn’t create the file. Nothing was exported.';

// What the dialog says the file holds. A bank past what a file carries says so, since the file takes
// the newest examples only (D-22: an export must be a file Ratchet can read back).
export function exportBody(total: number): string {
  const fits = total <= MAX_IMPORT_EXAMPLES;
  const what = fits
    ? total === 1
      ? 'the 1 example'
      : `all ${formatCount(total)} examples`
    : `the newest ${formatCount(MAX_IMPORT_EXAMPLES)} of the ${formatCount(total)} examples`;
  const limit = fits
    ? ''
    : ` A file holds at most ${formatCount(MAX_IMPORT_EXAMPLES)} examples, so the rest stay on this device only.`;
  return `The file holds your customers’ ticket text: ${what} on this device, with their final answers.${limit} Keep it where you keep customer data, and delete it when you no longer need it.`;
}

export function trustHelper(triageN: number, urgencyN: number): string {
  return `Off: another device measures Nano’s trust from zero. On: it starts from this device’s trust (triage n=${formatCount(triageN)}, urgency n=${formatCount(urgencyN)}), if it runs the same Chrome version, cloud model and version of Ratchet’s instructions.`;
}

export function exportFileLine(name: string): string {
  return `Saves ${name} to your downloads.`;
}

// The status after a download, said in the polite region.
export function exportedStatus(file: {
  name: string;
  count: number;
  total: number;
  trust: boolean;
}): string {
  const how =
    file.count === file.total
      ? `Exported ${plural(file.count, 'example', 'examples')}`
      : `Exported the newest ${formatCount(file.count)} of ${plural(file.total, 'example', 'examples')}`;
  const withTrust = file.trust ? ', with the trust record' : '';
  return `${how} to ${file.name}${withTrust}. The file holds customers’ ticket text.`;
}

// §12.3: why a file is refused, one reason per validator code, printed in "This file can’t be
// imported: {reason}. Nothing changed."
function megabytes(bytes: number): string {
  return `${formatCount(bytes / (1024 * 1024))} MB`;
}

export function refusalReason(code: RefusalCode): string {
  switch (code) {
    case 'not-format':
      return 'it isn’t a Ratchet example bank file';
    case 'newer-version':
      return 'it was made by a newer version of Ratchet';
    case 'too-large':
      return `it’s larger than ${megabytes(MAX_IMPORT_BYTES)}`;
    case 'too-many':
      return `it holds more than ${formatCount(MAX_IMPORT_EXAMPLES)} examples`;
    case 'too-long':
      return `an example is longer than ${formatCount(MAX_EXAMPLE_CHARS)} characters`;
    case 'malformed-example':
      return 'some examples are incomplete, or use categories or values Ratchet doesn’t have';
    case 'malformed-trust':
      return 'its trust record is damaged';
    case 'no-examples':
      return 'it holds no examples';
    case 'unreadable':
      return 'Ratchet couldn’t read it';
  }
}

export function refusalNotice(code: RefusalCode): string {
  return `This file can’t be imported: ${refusalReason(code)}. Nothing changed.`;
}

export const CHOOSE_ANOTHER = 'Choose another file';

// §12.3: the preview dialog.
export const IMPORT_TITLE = 'Replace this device’s example bank?';
export const PREVIEW_FILE = 'In the file';
export const PREVIEW_DEVICE = 'On this device now';
export const KEEP_BANK = 'Keep this device’s example bank';
export const REPLACE_BANK = 'Replace the example bank';
export const REPLACING_BANK = 'Replacing the example bank…';
export const IMPORT_FAILED =
  'Ratchet couldn’t import the file. This device’s example bank is unchanged.';
export const BANK_EMPTY_NOW = 'The example bank is empty.';
export const CUSTOMER_DATA_STAYS =
  'The file holds customers’ ticket text. After import it stays in this browser, like the rest of the example bank.';
export const OTHER_TABS_UPDATE = 'Other Ratchet tabs and panels on this device update too.';

export function fileExamplesLine(examples: number, excluded: number, exportedOn: string): string {
  return `${plural(examples, 'example', 'examples')}, ${formatCount(excluded)} of them excluded · exported ${exportedOn}`;
}

// The file's trust, as its groups' counts: "Trust record for triage (n=167) and urgency (n=131)".
export function fileTrustLine(
  counts: readonly { group: 'triage' | 'urgency'; n: number }[],
): string {
  if (counts.length === 0) return 'No trust record';
  const parts = counts.map(({ group, n }) => `${group} (n=${formatCount(n)})`);
  return `Trust record for ${parts.join(' and ')}`;
}

// What this device holds now: its examples and its triage trust, or that the bank is empty.
export function deviceLine(examples: number, triageText: string): string {
  if (examples === 0) return BANK_EMPTY_NOW;
  return `${plural(examples, 'example', 'examples')} · triage ${triageText}`;
}

// The outcome for trust, one sentence (md): the file's trust applies, it doesn't, or there is none.
export function trustAppliesLine(
  records: readonly { group: 'triage' | 'urgency'; text: string }[],
): string {
  const parts = records.map(({ group, text }) => `${group} ${text}`);
  return `Trust comes from the file: ${parts.join(', ')}.`;
}

export const TRUST_DIFFERS_LINE =
  'The file’s trust doesn’t apply here. Trust restarts at n=0, and the file’s examples still help Nano.';
export const TRUST_NONE_LINE = 'Trust restarts at n=0, and Nano re-proves itself on your tickets.';

export function replacesLine(examples: number): string {
  return `${plural(examples, 'example', 'examples')} here ${examples === 1 ? 'is' : 'are'} deleted and replaced.`;
}

// The status after an import, said in the polite region (§12.3 After).
export function importedStatus(
  count: number,
  trust: 'applied' | 'restarted',
  triageN: number,
): string {
  const lead = `Imported ${plural(count, 'example', 'examples')}.`;
  return trust === 'applied'
    ? `${lead} Trust came from the file (triage n=${formatCount(triageN)}).`
    : `${lead} Trust restarts at n=0.`;
}

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

// The day a file was exported, in the agent's own time zone ("Nov 25, 2026"), for the preview.
export function exportedOn(exportedAt: string): string {
  const when = new Date(exportedAt);
  return Number.isNaN(when.getTime()) ? 'on an unknown date' : DAY.format(when);
}

// RED stubs for plan 05-02 Task 2: deliberately wrong, so the tests fail on their assertions.
export function trustDiffersLine(
  _file: VersionKeyParts | null,
  _device: VersionKeyParts | null,
  _differs: readonly ResetPart[],
): string {
  return '';
}

export function flaggedLine(_count: number): string {
  return '';
}

export const SEED_REFUSED_LINE = '';
export function seedRefusalNotice(_reason: 'teacher' | 'prompt'): string {
  return '';
}

export type PreviewLines = {
  inFile: string[];
  onDevice: string;
  outcome: string;
  replaces: string | null;
};

export function previewLines(
  _preview: ImportPreview,
  _policy: { tau: number; window: number },
): PreviewLines {
  return { inFile: [], onDevice: '', outcome: '', replaces: null };
}

export type TransferActions =
  | { kind: 'buttons' }
  | { kind: 'panel'; line: string; link: string; hiddenNote: string; href: string };

export function transferActions(_surface: Surface): TransferActions {
  return { kind: 'buttons' };
}
