// The example bank as a file (BANK-04, D-20 to D-23): export it, read an import file, preview what
// it would replace, and replace the bank with it. Export reads the bank and, when asked, the current
// keys' trust in one transaction, and returns the file as a Blob for the dialog to save; nothing
// else leaves the device. Import checks everything before anything changes: the size before the file
// is read, then the router's one validator; applyImport then writes the bank, the trust that applies
// and the notice in one IndexedDB transaction, starts this page's index over and tells every other
// Ratchet tab and panel with the bank-cleared hint, as Clear does (D-22).
//
// None of it writes the outbox, a ticket row or Firestore (D-23, D-28): it opens the example, meta
// and trust stores and nothing else.
import {
  type BankEntry,
  detectInjection,
  type FieldGroup,
  type ResetPart,
  shouldAutoExclude,
  type TrustSnapshot,
  trustSnapshot,
  type VersionKeyParts,
  versionKeyParts,
} from '@ratchet/router';
import {
  BANK_FILE_FORMAT,
  BANK_FILE_VERSION,
  BANK_FILE_WARNING,
  type BankFile,
  type BankFileGroup,
  type BankFileTrust,
  bankFileName,
  exportable,
  MAX_IMPORT_BYTES,
  rekeySeed,
  serializeBankFile,
  trustFit,
  type ValidateResult,
  validateBankFile,
} from '@ratchet/router/bank-file';
import { createIdbExampleStore, type SeedRecord } from '../adapters/examples-store.ts';
import { reportFailure } from '../platform/errors.ts';
import type { WorkspaceRuntime } from './runtime.ts';
import { bankImportedNotice, loadTrustNotices } from './trust-notices.ts';

// What these actions take of the runtime: the database and the example and trust stores, the keys,
// the index, the channel and the clock, and the policy's window.
export type BankFileRuntime = Pick<
  WorkspaceRuntime,
  'db' | 'versionKeys' | 'bankIndex' | 'channel' | 'clock'
> & {
  policy: Pick<WorkspaceRuntime['policy'], 'snapshot'>;
  stores: Pick<WorkspaceRuntime['stores'], 'examples' | 'trust'>;
};

// The groups a file carries trust for; drafts are never exported.
const FILE_GROUPS = ['triage', 'urgency'] as const satisfies readonly FieldGroup[];

export type ExportedFile = {
  blob: Blob;
  name: string;
  // How many examples the file holds, and how many of the bank's it had to leave out to stay within
  // what an import reads (the newest are kept).
  count: number;
  omitted: number;
  // Whether the file carries trust records: asked for, and this device had some.
  trust: boolean;
};

// YYYY-MM-DD in the agent's own time zone (D-20): the date they see, not the UTC one.
export function localDate(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

const bytesOf = (text: string): number => new TextEncoder().encode(text).byteLength;

// The file for the bank as it stands: the examples with their final answers and sticky exclusions,
// and, when asked, each group's trust under this device's current keys. Rejects, having written
// nothing anywhere, when the bank can't be read.
export async function exportBankFile(
  runtime: BankFileRuntime,
  options: { includeTrust: boolean },
): Promise<ExportedFile> {
  const tx = runtime.db.transaction(['examples', 'trust'], 'readonly');
  void tx.done.catch(() => {});
  const entries = await tx.objectStore('examples').getAll();
  const trust: BankFileTrust[] = [];
  if (options.includeTrust) {
    for (const group of FILE_GROUPS) {
      const record = await tx.objectStore('trust').get([group, runtime.versionKeys[group]]);
      if (record !== undefined) {
        trust.push({ group, versionKey: record.versionKey, state: record.state });
      }
    }
  }
  const now = runtime.clock.now();
  const fileFor = (examples: BankEntry[]): BankFile => ({
    format: BANK_FILE_FORMAT,
    version: BANK_FILE_VERSION,
    exportedAt: new Date(now).toISOString(),
    containsCustomerData: true,
    warning: BANK_FILE_WARNING,
    source: 'export',
    examples,
    ...(trust.length === 0 ? {} : { trust }),
  });
  // The size check serializes the file once; the last one measured is the file that is kept.
  const measured: { examples: readonly BankEntry[] | null; text: string } = {
    examples: null,
    text: '',
  };
  const { kept, omitted } = exportable(entries, (examples) => {
    measured.examples = examples;
    measured.text = serializeBankFile(fileFor([...examples]));
    return bytesOf(measured.text);
  });
  const body = measured.examples === kept ? measured.text : serializeBankFile(fileFor(kept));
  return {
    blob: new Blob([body], { type: 'application/json' }),
    name: bankFileName(localDate(new Date(now))),
    count: kept.length,
    omitted,
    trust: trust.length > 0,
  };
}

// An import file as picked: refused by its size before a byte of it is read (T-05-03), then read and
// checked by the validator. A file the browser can't read is "unreadable". Nothing changes.
export async function readImportFile(file: Pick<File, 'size' | 'text'>): Promise<ValidateResult> {
  if (file.size > MAX_IMPORT_BYTES) return { ok: false, code: 'too-large' };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, code: 'unreadable' };
  }
  return validateBankFile(text);
}

// One trust record of the file, as the preview shows it: how many outcomes it counts under this
// device's trust window, and whether it applies here (its key is this device's current key).
export type PreviewTrust = {
  group: BankFileGroup;
  versionKey: string;
  snapshot: TrustSnapshot;
  applies: boolean;
  // When it doesn't apply: which parts of the version key differ from this device's, in the parts'
  // fixed order (empty when it applies).
  differs: ResetPart[];
};

export type ImportPreview = {
  file: BankFile;
  // How many examples the file leaves excluded, and how many of those the import's own check
  // flagged though the file did not.
  excludedInFile: number;
  flaggedNow: number;
  trust: PreviewTrust[];
  // What this device holds now: its examples and its triage and urgency trust.
  device: {
    examples: number;
    triage: TrustSnapshot;
    urgency: TrustSnapshot;
    // This device's version-key parts, which a differing record is named against.
    parts: VersionKeyParts | null;
  };
  // A sample inbox whose teacher model or instructions differ from this build's (E33): none of it
  // applies, and nothing may be written.
  refused: 'teacher' | 'prompt' | null;
};

type Valid = Extract<ValidateResult, { ok: true }>;

// What the file holds and what it would replace; reads the bank and trust, changes nothing. Ratchet's
// sample inbox is moved to this browser's keys first (a seed whose cloud model or instructions differ
// is refused, with nothing to apply); a file already moved is moved again to no effect.
export async function importPreview(
  runtime: BankFileRuntime,
  valid: Pick<Valid, 'file' | 'flaggedNow'>,
): Promise<ImportPreview> {
  const { flaggedNow } = valid;
  const keys = { triage: runtime.versionKeys.triage, urgency: runtime.versionKeys.urgency };
  let file = valid.file;
  let refused: ImportPreview['refused'] = null;
  if (file.source === 'seed') {
    const moved = rekeySeed(file, keys);
    if (moved.ok) file = moved.file;
    else refused = moved.reason;
  }
  const { window } = runtime.policy.snapshot();
  const trust = trustFit(file, keys).map(
    (fit): PreviewTrust => ({
      group: fit.record.group,
      versionKey: fit.record.versionKey,
      snapshot: trustSnapshot(fit.record.state, window),
      applies: fit.applies,
      differs: fit.applies ? [] : fit.differs,
    }),
  );
  const [examples, triage, urgency] = await Promise.all([
    runtime.stores.examples.size(),
    runtime.stores.trust.snapshot('triage', runtime.versionKeys.triage),
    runtime.stores.trust.snapshot('urgency', runtime.versionKeys.urgency),
  ]);
  return {
    file,
    excludedInFile: file.examples.filter((example) => example.excluded).length,
    flaggedNow,
    trust,
    device: {
      examples,
      triage,
      urgency,
      parts: versionKeyParts(runtime.versionKeys.triage)?.parts ?? null,
    },
    refused,
  };
}

export type ImportOutcome =
  | {
      kind: 'imported';
      count: number;
      // Whether trust came from the file or restarts at n=0, and the triage outcomes it counts.
      trust: 'applied' | 'restarted';
      triageN: number;
    }
  | { kind: 'failed' };

// The examples the agent had excluded on the exporting device, which the file can only say as
// excluded: those the router's own rules would not have excluded (neither instruction-like text nor
// repeated disagreement), so Settings says "by you" and not a reason that isn't true.
function excludedByYou(entries: readonly BankEntry[]): Set<string> {
  return new Set(
    entries
      .filter(
        (entry) =>
          entry.excluded && !shouldAutoExclude(entry) && !detectInjection(entry.inputText).flagged,
      )
      .map((entry) => entry.ticketId),
  );
}

// Replaces this device's example bank with the file's, in one transaction (D-22): the examples, the
// trust records that apply here (a record under another version key is dropped, as after an update),
// and, when trust restarts, the re-proving notice. Then this page's index starts over and every
// other context rebuilds its own on the hint. 'failed' means nothing changed.
export async function applyImport(
  runtime: BankFileRuntime,
  preview: ImportPreview,
): Promise<ImportOutcome> {
  // A sample inbox made with another cloud model or other instructions has nothing that applies.
  if (preview.refused !== null) return { kind: 'failed' };
  const { file } = preview;
  const now = runtime.clock.now();
  const applied = preview.trust.filter((record) => record.applies);
  const states = new Map((file.trust ?? []).map((record) => [record.versionKey, record.state]));
  const records = applied.flatMap(({ group, versionKey }) => {
    const state = states.get(versionKey);
    return state === undefined ? [] : [{ group, versionKey, state }];
  });
  const restarts = applied.length === 0;
  // The sample inbox leaves its mark (D-26): which examples and outcomes are its own, so every place
  // that shows trust can say it is seeded until they leave the window. Any other file clears it.
  const seed: SeedRecord | null =
    file.source === 'seed' && file.provenance !== undefined
      ? {
          loadedAt: now,
          versionKeys: { triage: runtime.versionKeys.triage, urgency: runtime.versionKeys.urgency },
          exampleIds: file.examples.map((example) => example.ticketId),
          outcomeTicketIds: [
            ...new Set(records.flatMap((record) => record.state.ring.map((o) => o.ticketId))),
          ],
          provenance: file.provenance,
        }
      : null;
  let count: number;
  try {
    await createIdbExampleStore(runtime.db).replaceAll({
      examples: file.examples,
      trust: records,
      seed,
      excludedByYou: excludedByYou(file.examples),
      versionKeys: runtime.versionKeys,
      notice: restarts ? bankImportedNotice(now) : null,
    });
    count = file.examples.length;
  } catch (error) {
    reportFailure('example bank import', error);
    return { kind: 'failed' };
  }
  try {
    await loadTrustNotices(runtime.db);
  } catch (error) {
    reportFailure('trust notices read', error);
  }
  try {
    await runtime.bankIndex.rebuild();
  } catch (error) {
    reportFailure('bank index', error);
  }
  runtime.channel.post({ type: 'bank-cleared' });
  return {
    kind: 'imported',
    count,
    trust: restarts ? 'restarted' : 'applied',
    triageN: applied.find((record) => record.group === 'triage')?.snapshot.n ?? 0,
  };
}
