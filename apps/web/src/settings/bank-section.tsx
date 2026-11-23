// S3, Example bank (UI-SPEC §13; BANK-03, D-18): how many examples this device keeps and how many
// are excluded, what the bank is for, and "Clear the example bank" behind the one dialog in
// Ratchet. The count follows the bank wherever it changes: this page's own bank events, and the
// bank-changed and bank-cleared hints from every other Ratchet tab and panel. After a clear it says
// so, and the polite live region says it too (§15.4); a clear that fails says nothing was deleted.
import type { BankEntry } from '@ratchet/router';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { ClearOutcome } from '../app/bank-actions.ts';
import { parseHint, type WorkspaceRuntime } from '../app/runtime.ts';
import { announce } from '../workspace/live-regions.tsx';
import { TermHelp } from '../workspace/term-help.tsx';
import { ReadFailed, SkeletonRows } from './card-states.tsx';
import { ClearBankDialog } from './clear-bank-dialog.tsx';
import {
  BANK_ALREADY_EMPTY,
  BANK_EXPLAINER,
  bankCountLine,
  bankEmptyLine,
  CLEAR_FAILED,
  CLEARED_STATUS,
} from './settings-text.ts';
import { useStoreRead } from './use-store-read.ts';

export type BankSectionProps = { runtime: WorkspaceRuntime | null };

// A number that moves whenever the bank may have changed, here or in another context.
function useBankChanges(runtime: WorkspaceRuntime | null): [number, () => void] {
  const [changes, setChanges] = useState(0);
  const again = () => setChanges((n) => n + 1);
  useEffect(() => {
    if (runtime === null) return;
    const stop = runtime.onEvent((event) => {
      if (event.type === 'bank.changed') again();
    });
    const hints = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ratchet');
    hints?.addEventListener('message', (event) => {
      const type = parseHint(event.data)?.type;
      if (type === 'bank-changed' || type === 'bank-cleared') again();
    });
    return () => {
      stop();
      hints?.close();
    };
  }, [runtime]);
  return [changes, again];
}

export function BankSection({ runtime }: BankSectionProps) {
  const titleId = useId();
  const reasonId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [changes, changed] = useBankChanges(runtime);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [status, setStatus] = useState<ClearOutcome['kind'] | null>(null);
  const bank = useStoreRead<BankEntry[]>(
    'example bank read',
    runtime === null ? null : () => runtime.stores.examples.all(),
    changes,
  );
  const entries = bank.value;
  const total = entries?.length ?? 0;
  const excluded = entries?.filter((entry) => entry.excluded).length ?? 0;
  const empty = entries !== null && total === 0;

  function closed(outcome: ClearOutcome | null) {
    setDialogOpen(false);
    trigger.current?.focus();
    if (outcome === null) return;
    setStatus(outcome.kind);
    if (outcome.kind === 'cleared') {
      announce(CLEARED_STATUS);
      changed();
    }
  }

  return (
    <section class="card settings-section" aria-labelledby={titleId}>
      <h2 class="card-title">
        <span id={titleId}>Example bank</span>
        <TermHelp term="Example bank" />
      </h2>
      {entries === null ? (
        bank.failed ? (
          <ReadFailed />
        ) : (
          <SkeletonRows />
        )
      ) : (
        <>
          <p class="bank-count">{bankCountLine(total, excluded)}</p>
          <p class="settings-line is-secondary">
            {empty && runtime !== null
              ? bankEmptyLine(runtime.policy.snapshot().bankMinSize)
              : BANK_EXPLAINER}
          </p>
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
      {entries !== null && runtime !== null && (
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
          <ClearBankDialog runtime={runtime} count={total} open={dialogOpen} onClose={closed} />
        </div>
      )}
    </section>
  );
}
