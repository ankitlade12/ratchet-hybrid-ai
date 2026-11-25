// S3, Example bank (UI-SPEC §13; BANK-03, D-18): how many examples this device keeps and how many
// are excluded, what the bank is for, the examples newest first (50 at a time), each with what
// Nano made of it and "Exclude example", and "Clear the example bank" behind the one dialog in
// Ratchet. The card follows the bank wherever it changes, here or in another Ratchet tab or panel
// (the Settings change counter). After a clear it says so, and the polite live region says it too
// (§15.4); a clear or an exclusion that fails says what did and didn't happen (E11). No export or
// import appears: that is Phase 5 (BANK-04).
import type { BankEntry } from '@ratchet/router';
import { useId, useRef, useState } from 'preact/hooks';
import { createIdbExampleStore, type IdbExampleStore } from '../adapters/examples-store.ts';
import { bankActions, type ClearOutcome } from '../app/bank-actions.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { InlineConfirm } from '../workspace/inline-confirm.tsx';
import { CATEGORY_LABELS } from '../workspace/labels.ts';
import { announce } from '../workspace/live-regions.tsx';
import { EXCLUDE_COPY } from '../workspace/record-text.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import { ReadFailed, SkeletonRows } from './card-states.tsx';
import { ClearBankDialog } from './clear-bank-dialog.tsx';
import {
  BANK_ALREADY_EMPTY,
  BANK_EXPLAINER,
  BANK_PAGE,
  bankCountLine,
  bankEmptyLine,
  bankRows,
  CLEAR_FAILED,
  CLEARED_STATUS,
  excludedReason,
  snippet,
  sourceTag,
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

type Listing = Awaited<ReturnType<IdbExampleStore['listing']>>;

function BankRow({
  entry,
  byYou,
  runtime,
  onChanged,
}: {
  entry: BankEntry;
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
        <span class="tag">{sourceTag(entry.source)}</span>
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
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [status, setStatus] = useState<ClearOutcome['kind'] | null>(null);
  const [pages, setPages] = useState(1);
  const bank = useStoreRead<Listing>(
    'example bank read',
    runtime === null ? null : () => createIdbExampleStore(runtime.db).listing(),
    changes,
  );
  const listing = bank.value;
  const rows = listing === null ? [] : bankRows(listing.entries);
  const excluded = rows.filter((entry) => entry.excluded).length;
  const empty = listing !== null && rows.length === 0;
  const shown = rows.slice(0, pages * BANK_PAGE);

  function closed(outcome: ClearOutcome | null) {
    setDialogOpen(false);
    trigger.current?.focus();
    if (outcome === null) return;
    setStatus(outcome.kind);
    if (outcome.kind === 'cleared') {
      announce(CLEARED_STATUS);
      setPages(1);
      onChanged();
    }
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
          {runtime !== null && shown.length > 0 && (
            <ul ref={list} class="bank-list" aria-label="Examples, newest first">
              {shown.map((entry) => (
                <BankRow
                  key={entry.ticketId}
                  entry={entry}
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
      {status === 'failed' && (
        <div class="notice notice-caution" role="status">
          <p>{CLEAR_FAILED}</p>
          <button type="button" class="text-button" onClick={() => setDialogOpen(true)}>
            Try again
          </button>
        </div>
      )}
      {listing !== null && runtime !== null && (
        <div class="settings-actions">
          <button
            ref={trigger}
            type="button"
            class="button button-secondary"
            aria-disabled={empty ? 'true' : undefined}
            aria-describedby={empty ? reasonId : undefined}
            onClick={() => {
              if (empty) return;
              setStatus(null);
              setDialogOpen(true);
            }}
          >
            Clear the example bank
          </button>
          {empty && (
            <p id={reasonId} class="disabled-reason">
              {BANK_ALREADY_EMPTY}
            </p>
          )}
          <ClearBankDialog
            runtime={runtime}
            count={rows.length}
            open={dialogOpen}
            onClose={closed}
          />
        </div>
      )}
    </section>
  );
}
