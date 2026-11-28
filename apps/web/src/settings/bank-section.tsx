// S3, Example bank (UI-SPEC §13; BANK-03, D-18): how many examples this device keeps and how many
// are excluded, what the bank is for, the examples newest first (50 at a time), each with what
// Nano made of it and "Exclude example", and "Clear the example bank" behind the one dialog in
// Ratchet. The card follows the bank wherever it changes, here or in another Ratchet tab or panel
// (the Settings change counter). After a clear it says so, and the polite live region says it too
// (§15.4); a clear or an exclusion that fails says what did and didn't happen (E11). The actions row
// (UI-SPEC §12.1, BANK-04) holds "Export the example bank", "Import an example bank file" and "Clear
// the example bank": export opens its dialog, which names the customer data; import checks the
// chosen file before anything changes, then shows a preview of what it would replace, or a notice
// that says why it was refused (§12.3).
import type { BankEntry } from '@ratchet/router';
import { useId, useRef, useState } from 'preact/hooks';
import { createIdbExampleStore, type IdbExampleStore } from '../adapters/examples-store.ts';
import { bankActions, type ClearOutcome } from '../app/bank-actions.ts';
import {
  type ImportOutcome,
  type ImportPreview,
  importPreview,
  readImportFile,
} from '../app/bank-file-actions.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { readSeededTrust, type SeededTrust } from '../app/seed-label.ts';
import { InlineConfirm } from '../workspace/inline-confirm.tsx';
import { CATEGORY_LABELS } from '../workspace/labels.ts';
import { announce } from '../workspace/live-regions.tsx';
import { EXCLUDE_COPY } from '../workspace/record-text.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import {
  CHOOSE_ANOTHER,
  EXPORT_BUTTON,
  EXPORT_EMPTY,
  exportedStatus,
  IMPORT_BUTTON,
  IMPORT_READING,
  importedStatus,
  refusalNotice,
  seedRefusalNotice,
  transferActions,
} from './bank-file-text.ts';
import { ReadFailed, SkeletonRows } from './card-states.tsx';
import { ClearBankDialog } from './clear-bank-dialog.tsx';
import { ExportDialog, type ExportDone } from './export-dialog.tsx';
import { ImportDialog } from './import-dialog.tsx';
import {
  BANK_ALREADY_EMPTY,
  BANK_EXPLAINER,
  BANK_PAGE,
  bankCountLine,
  bankEmptyLine,
  bankRows,
  bankRowTag,
  CLEAR_FAILED,
  CLEARED_STATUS,
  excludedReason,
  sampleInboxLine,
  snippet,
  usageLine,
} from './settings-text.ts';
import { useStoreRead } from './use-store-read.ts';

// The section's anchor: the privacy page's "Settings" link lands here (plan 04-07, 04-UI-SPEC §13 P5).
export const BANK_ANCHOR = 'example-bank';

export type BankSectionProps = {
  runtime: WorkspaceRuntime | null;
  // Moves whenever the bank may have changed; onChanged moves it after this card's own changes.
  changes: number;
  onChanged(): void;
};

// The bank and which of its examples are Ratchet's sample inbox's (D-26), read together.
type Listing = Awaited<ReturnType<IdbExampleStore['listing']>> & { sample: SeededTrust | null };

function BankRow({
  entry,
  tag,
  byYou,
  runtime,
  onChanged,
}: {
  entry: BankEntry;
  // Where the answer came from, or "Sample inbox" for the sample inbox's own examples (§13.5).
  tag: string;
  byYou: boolean;
  runtime: WorkspaceRuntime;
  onChanged(): void;
}) {
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<'idle' | 'confirming' | 'busy' | 'failed'>('idle');

  async function exclude() {
    setState('busy');
    const outcome = await bankActions(runtime).exclude(entry.ticketId);
    setState(outcome === 'failed' ? 'failed' : 'idle');
    if (outcome === 'excluded') {
      onChanged();
      // The action goes with the exclusion; the keyboard stays on this row.
      row.current?.focus();
    } else {
      // One that couldn't be written: the action comes back beside its note, and focus with it
      // (code review B WR-10).
      requestAnimationFrame(() => action.current?.focus());
    }
  }

  return (
    <li ref={row} class="bank-row" tabIndex={-1} aria-labelledby={`${id}-what`}>
      <p class="bank-row-head">
        <span id={`${id}-what`} class="bank-row-category">
          {CATEGORY_LABELS[entry.output.category]}
        </span>
        <span class="tag">{tag}</span>
        {entry.excluded && (
          <span class="bank-row-excluded">
            <span class="tag">Excluded</span>
            <span class="bank-row-reason">{excludedReason(entry, byYou)}</span>
          </span>
        )}
      </p>
      {/* The ticket's own text: never translated, so Chrome's "Always translate" never sends it
          to Google (security audit N-9; Phase 4 review CR-02). */}
      <p id={`${id}-text`} class="bank-row-snippet" translate={false}>
        {snippet(entry.inputText)}
      </p>
      <p class="bank-row-stats">{usageLine(entry)}</p>
      {!entry.excluded &&
        (state === 'confirming' || state === 'busy' ? (
          <InlineConfirm
            question={EXCLUDE_COPY.question}
            confirm={EXCLUDE_COPY.confirm}
            keep={EXCLUDE_COPY.keep}
            busy={state === 'busy'}
            onConfirm={() => void exclude()}
            onKeep={() => {
              setState('idle');
              requestAnimationFrame(() => action.current?.focus());
            }}
          />
        ) : (
          <p class="bank-row-action">
            <button
              ref={action}
              type="button"
              class="text-button"
              aria-describedby={`${id}-what ${id}-text`}
              onClick={() => setState('confirming')}
            >
              Exclude example
            </button>
          </p>
        ))}
      {state === 'failed' && (
        <div class="notice notice-caution" role="status">
          <p>{EXCLUDE_COPY.failed}</p>
          <button type="button" class="text-button" onClick={() => setState('confirming')}>
            Try again
          </button>
        </div>
      )}
    </li>
  );
}

export function BankSection({ runtime, changes, onChanged }: BankSectionProps) {
  const titleId = useId();
  const reasonId = useId();
  const exportReasonId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const exportTrigger = useRef<HTMLButtonElement>(null);
  const importTrigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [reading, setReading] = useState(false);
  // The notice under the actions row when a file is refused (E31), its sentence ready to show.
  const [refusal, setRefusal] = useState<string | null>(null);
  // Where this page runs, from the frame tree (the runtime's surfaceOf(window)) and never the URL
  // (D-23): in the side panel, export and import give way to a link that opens Settings in a tab.
  const transfer = transferActions(runtime?.surface ?? 'tab');
  const [status, setStatus] = useState<ClearOutcome['kind'] | null>(null);
  // The exported and imported statuses: a sentence, said in the polite region as it appears.
  const [note, setNote] = useState<string | null>(null);
  const [pages, setPages] = useState(1);
  const bank = useStoreRead<Listing>(
    'example bank read',
    runtime === null
      ? null
      : async () => {
          const [listed, sample] = await Promise.all([
            createIdbExampleStore(runtime.db).listing(),
            readSeededTrust(runtime.db, runtime.versionKeys, runtime.policy.snapshot().window),
          ]);
          return { ...listed, sample };
        },
    changes,
  );
  const listing = bank.value;
  const rows = listing === null ? [] : bankRows(listing.entries);
  const sampleIds = listing?.sample?.exampleIds ?? null;
  const sampleCount =
    sampleIds === null ? 0 : rows.filter((entry) => sampleIds.has(entry.ticketId)).length;
  const excluded = rows.filter((entry) => entry.excluded).length;
  const empty = listing !== null && rows.length === 0;
  const shown = rows.slice(0, pages * BANK_PAGE);

  function closed(outcome: ClearOutcome | null) {
    setDialogOpen(false);
    trigger.current?.focus();
    if (outcome === null) return;
    setStatus(outcome.kind);
    setNote(null);
    if (outcome.kind === 'cleared') {
      announce(CLEARED_STATUS);
      setPages(1);
      onChanged();
    }
  }

  function exported(done: ExportDone | null) {
    setExportOpen(false);
    exportTrigger.current?.focus();
    if (done === null) return;
    const text = exportedStatus(done);
    setStatus(null);
    setNote(text);
    announce(text);
  }

  // A chosen file is checked in full before anything changes (D-22): a refusal says why and changes
  // nothing; a valid file gets its preview. The input is reset so the same file can be chosen again.
  async function chosen(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (file === undefined || runtime === null || reading) return;
    setReading(true);
    setRefusal(null);
    try {
      const result = await readImportFile(file);
      if (!result.ok) {
        setRefusal(refusalNotice(result.code));
        return;
      }
      const next = await importPreview(runtime, result);
      if (next.refused !== null) {
        setRefusal(seedRefusalNotice(next.refused));
        return;
      }
      setPreview(next);
      setImportOpen(true);
    } finally {
      setReading(false);
    }
  }

  function imported(outcome: ImportOutcome | null) {
    setImportOpen(false);
    setPreview(null);
    importTrigger.current?.focus();
    if (outcome === null || outcome.kind === 'failed') return;
    const text = importedStatus(outcome.count, outcome.trust, outcome.triageN);
    setStatus(null);
    setNote(text);
    setPages(1);
    announce(text);
    onChanged();
  }

  return (
    <section id={BANK_ANCHOR} class="card settings-section" aria-labelledby={titleId}>
      <h2 class="card-title">
        <span id={titleId}>Example bank</span>
        <TermHelp term="Example bank" />
      </h2>
      {listing === null ? (
        bank.failed ? (
          <ReadFailed />
        ) : (
          <SkeletonRows />
        )
      ) : (
        <>
          <p class="bank-count">{bankCountLine(rows.length, excluded)}</p>
          <p class="settings-line is-secondary">
            {empty && runtime !== null
              ? bankEmptyLine(runtime.policy.snapshot().bankMinSize)
              : BANK_EXPLAINER}
          </p>
          {listing.sample !== null && sampleCount > 0 && (
            <p class="settings-line is-secondary">
              {sampleInboxLine(listing.sample.loadedAt, sampleCount)}
            </p>
          )}
          {runtime !== null && shown.length > 0 && (
            <ul ref={list} class="bank-list" aria-label="Examples, newest first">
              {shown.map((entry) => (
                <BankRow
                  key={entry.ticketId}
                  entry={entry}
                  tag={bankRowTag(entry, sampleIds)}
                  byYou={listing.excludedByYou.has(entry.ticketId)}
                  runtime={runtime}
                  onChanged={onChanged}
                />
              ))}
            </ul>
          )}
          {shown.length < rows.length && (
            <p class="settings-actions">
              <button
                type="button"
                class="text-button"
                onClick={() => {
                  const first = shown.length;
                  setPages((n) => n + 1);
                  // Focus moves to the first row it showed: on the last page this button goes
                  // (code review B IN-13).
                  requestAnimationFrame(() =>
                    (list.current?.children[first] as HTMLElement | undefined)?.focus(),
                  );
                }}
              >
                Show 50 more
              </button>
            </p>
          )}
        </>
      )}
      {status === 'cleared' && <p class="settings-line">{CLEARED_STATUS}</p>}
      {note !== null && <p class="settings-line">{note}</p>}
      {status === 'failed' && (
        <div class="notice notice-caution" role="status">
          <p>{CLEAR_FAILED}</p>
          <button type="button" class="text-button" onClick={() => setDialogOpen(true)}>
            Try again
          </button>
        </div>
      )}
      {listing !== null && runtime !== null && (
        <>
          <div class="settings-actions bank-actions">
            {transfer.kind === 'panel' ? (
              <p class="bank-panel-line">
                {transfer.line}{' '}
                <a href={transfer.href} target="_blank" rel="noopener noreferrer">
                  {transfer.link}
                  <span class="visually-hidden">{transfer.hiddenNote}</span>
                </a>
              </p>
            ) : (
              <>
                <button
                  ref={exportTrigger}
                  type="button"
                  class="button button-secondary"
                  aria-disabled={empty ? 'true' : undefined}
                  aria-describedby={empty ? exportReasonId : undefined}
                  onClick={() => {
                    if (empty) return;
                    setExportOpen(true);
                  }}
                >
                  {EXPORT_BUTTON}
                </button>
                <button
                  ref={importTrigger}
                  type="button"
                  class="button button-secondary"
                  aria-busy={reading ? 'true' : undefined}
                  onClick={() => {
                    if (!reading) picker.current?.click();
                  }}
                >
                  {reading ? IMPORT_READING : IMPORT_BUTTON}
                </button>
                <input
                  ref={picker}
                  type="file"
                  class="visually-hidden"
                  accept=".json,application/json"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(event) => void chosen(event.currentTarget)}
                />
              </>
            )}
            <button
              ref={trigger}
              type="button"
              class="button button-secondary"
              aria-disabled={empty ? 'true' : undefined}
              aria-describedby={empty ? reasonId : undefined}
              onClick={() => {
                if (empty) return;
                setStatus(null);
                setNote(null);
                setDialogOpen(true);
              }}
            >
              Clear the example bank
            </button>
          </div>
          {empty && transfer.kind === 'buttons' && (
            <p id={exportReasonId} class="disabled-reason">
              {EXPORT_EMPTY}
            </p>
          )}
          {empty && (
            <p id={reasonId} class="disabled-reason">
              {BANK_ALREADY_EMPTY}
            </p>
          )}
          {refusal !== null && (
            <div class="notice notice-caution" role="status">
              <p>{refusal}</p>
              <button
                type="button"
                class="text-button"
                onClick={() => {
                  setRefusal(null);
                  picker.current?.click();
                }}
              >
                {CHOOSE_ANOTHER}
              </button>
            </div>
          )}
          <ClearBankDialog
            runtime={runtime}
            count={rows.length}
            open={dialogOpen}
            onClose={closed}
          />
          <ExportDialog
            runtime={runtime}
            total={rows.length}
            open={exportOpen}
            onClose={exported}
          />
          <ImportDialog runtime={runtime} preview={preview} open={importOpen} onClose={imported} />
        </>
      )}
    </section>
  );
}
