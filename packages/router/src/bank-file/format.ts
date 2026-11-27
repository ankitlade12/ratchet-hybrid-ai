// The example bank file, format version 1 (BANK-04, D-20): what an export writes, an import reads and
// Ratchet's sample inbox is built in. Pure data and one serializer, with no Firebase, DOM or Node.
// Files people export become inputs Ratchet must keep reading, so later fields are only ever added
// under version 1, never renamed (reversibility: costly).
//
// The serializer builds every object field by field, in one canonical key order, from the fields the
// format names and nothing else: an entry that carries an extra property (a uid, a token) never has
// it written (D-20, T-05-07), and the same file value always gives the same bytes.
import type { TrustState } from '../core/trust.ts';
import type { BankEntry, Outcome } from '../ports.ts';
import { CATEGORY_KEYS } from '../prompts/taxonomy.ts';

export const BANK_FILE_FORMAT = 'ratchet-example-bank';
export const BANK_FILE_VERSION = 1;

// What an import will read (D-22, T-05-03). Copy prints these, so a limit is never typed twice.
export const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
export const MAX_IMPORT_EXAMPLES = 2000;
export const MAX_EXAMPLE_CHARS = 30000;

// The one plain line every file carries beside containsCustomerData (D-20).
export const BANK_FILE_WARNING =
  "This file holds your customers' ticket text. Keep it where you keep customer data.";

// The groups whose trust a file can carry: drafts are never exported or seeded.
export type BankFileGroup = 'triage' | 'urgency';

export type BankFileTrust = { group: BankFileGroup; versionKey: string; state: TrustState };

// Where a sample inbox came from (D-24): the computer and browser that recorded the replay, when,
// and the version keys the recording's trust was earned under. Kept as plain, display-ready values.
export type SeedProvenance = {
  // The recording computer as the sample inbox's dialog names it, "Apple M4 Mac".
  device: string;
  // The browser it recorded on, "Google Chrome 157.0.8103.79".
  chrome: string;
  // Gemini Nano's own version, "2025.8.8.1141", and the base model it was built on, "v3Nano
  // 2025.06.30.1229" (empty when the stamps name none).
  nano: string;
  nanoBase: string;
  // The recording night's first and last stamps, as ISO 8601 UTC times.
  recorded: { start: string; end: string };
  recordedVersionKeys: Record<BankFileGroup, string>;
};

export type BankFile = {
  format: typeof BANK_FILE_FORMAT;
  version: typeof BANK_FILE_VERSION;
  exportedAt: string;
  containsCustomerData: true;
  warning: string;
  source: 'export' | 'seed';
  // Only a seed file carries its replay's provenance.
  provenance?: SeedProvenance;
  examples: BankEntry[];
  trust?: BankFileTrust[];
};

// The file's name: the bank, then the agent's local date as YYYY-MM-DD (D-20).
export function bankFileName(localDate: string): string {
  return `ratchet-example-bank-${localDate}.json`;
}

function outcomeOf(outcome: Outcome) {
  return {
    ticketId: outcome.ticketId,
    category: outcome.category,
    agree: outcome.agree,
    at: outcome.at,
  };
}

function exampleOf(entry: BankEntry) {
  const { output } = entry;
  return {
    id: entry.id,
    ticketId: entry.ticketId,
    task: 'triage',
    inputText: entry.inputText,
    output: {
      category: output.category,
      urgency: output.urgency,
      sentiment: output.sentiment,
      order_id: output.order_id,
      product: output.product,
      customer_name: output.customer_name,
      amount: output.amount,
    },
    source: entry.source,
    createdAt: entry.createdAt,
    uses: entry.uses,
    agreeCount: entry.agreeCount,
    disagreeCount: entry.disagreeCount,
    excluded: entry.excluded,
    version: entry.version,
  };
}

function trustOf(record: BankFileTrust) {
  const { state } = record;
  // The taxonomy's order, so a window or a streak never depends on the order it was written in.
  const byCategory: Record<string, ReturnType<typeof outcomeOf>[]> = {};
  const streak: Record<string, number> = {};
  for (const category of CATEGORY_KEYS) {
    const kept = state.byCategory[category];
    if (kept !== undefined) byCategory[category] = kept.map(outcomeOf);
    const run = state.streak[category];
    if (run !== undefined) streak[category] = run;
  }
  return {
    group: record.group,
    versionKey: record.versionKey,
    state: { ring: state.ring.map(outcomeOf), byCategory, demoted: [...state.demoted], streak },
  };
}

function provenanceOf(provenance: SeedProvenance) {
  return {
    device: provenance.device,
    chrome: provenance.chrome,
    nano: provenance.nano,
    nanoBase: provenance.nanoBase,
    recorded: { start: provenance.recorded.start, end: provenance.recorded.end },
    recordedVersionKeys: {
      triage: provenance.recordedVersionKeys.triage,
      urgency: provenance.recordedVersionKeys.urgency,
    },
  };
}

// The file as text: canonical key order, two-space indent and a trailing newline. The customer-data
// flag and its warning are always written, whatever the value says (D-20, T-05-07).
export function serializeBankFile(file: BankFile): string {
  const out: Record<string, unknown> = {
    format: BANK_FILE_FORMAT,
    version: BANK_FILE_VERSION,
    exportedAt: file.exportedAt,
    containsCustomerData: true,
    warning: BANK_FILE_WARNING,
    source: file.source,
  };
  if (file.provenance !== undefined) out.provenance = provenanceOf(file.provenance);
  out.examples = file.examples.map(exampleOf);
  if (file.trust !== undefined) out.trust = file.trust.map(trustOf);
  return `${JSON.stringify(out, null, 2)}\n`;
}

// Newest first by when each example joined the bank, ties by ticket ID: the order Settings lists
// them in, and the file's own order, so the same bank gives the same file.
export function newestFirst(entries: readonly BankEntry[]): BankEntry[] {
  return [...entries].sort(
    (a, b) =>
      b.createdAt - a.createdAt || (a.ticketId < b.ticketId ? -1 : a.ticketId > b.ticketId ? 1 : 0),
  );
}

// The examples a file can carry and still import (D-22): the newest MAX_IMPORT_EXAMPLES, and fewer
// while the whole file would pass MAX_IMPORT_BYTES. A bank is not capped, but an export that the same
// app refuses to read would be a trap, so the file says how many it left out and the dialog tells
// the agent before the download. `bytesOf` is the size of the file those examples would make.
export function exportable(
  entries: readonly BankEntry[],
  bytesOf: (kept: readonly BankEntry[]) => number,
): { kept: BankEntry[]; omitted: number } {
  let kept = newestFirst(entries).slice(0, MAX_IMPORT_EXAMPLES);
  let bytes = bytesOf(kept);
  while (bytes > MAX_IMPORT_BYTES && kept.length > 1) {
    kept = kept.slice(0, Math.max(1, Math.floor((kept.length * MAX_IMPORT_BYTES * 0.95) / bytes)));
    bytes = bytesOf(kept);
  }
  return { kept, omitted: entries.length - kept.length };
}
