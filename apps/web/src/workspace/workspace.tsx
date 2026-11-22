// The Workspace route (/app), in its tracer form (D-34): paste a ticket, triage it through the live
// router, read the record card and its receipt, and Confirm. The live root starts on mount and the
// on-device availability is probed once it is up.
import { useEffect, useId, useState } from 'preact/hooks';
import { StorageUnavailable, startWorkspace } from '../app/live-root.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { errorCode } from '../platform/errors.ts';
import { hasMod, shortcutHint } from '../platform/keyboard.ts';
import { RecordCard } from './record-card.tsx';
import { TestAdapterBand } from './test-band.tsx';

type BootState =
  | { kind: 'starting' }
  | { kind: 'ready'; runtime: WorkspaceRuntime }
  | {
      kind: 'failed';
      storage: boolean;
    };

export default function Workspace() {
  const [boot, setBoot] = useState<BootState>({ kind: 'starting' });
  const [text, setText] = useState('');
  const fieldId = useId();
  const reasonId = useId();

  useEffect(() => {
    let live = true;
    startWorkspace().then(
      (runtime) => {
        if (!live) return;
        setBoot({ kind: 'ready', runtime });
        void runtime.probeAvailability();
      },
      (error: unknown) => {
        console.error(`Ratchet: the Workspace failed to start (${errorCode(error)})`);
        if (live) setBoot({ kind: 'failed', storage: error instanceof StorageUnavailable });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const runtime = boot.kind === 'ready' ? boot.runtime : null;
  const view = runtime?.view.value ?? null;
  const reason =
    boot.kind === 'failed' && boot.storage
      ? 'Ratchet can’t use this browser’s storage.'
      : text.trim() === ''
        ? 'Paste a ticket first.'
        : null;

  async function triage() {
    if (reason !== null || boot.kind === 'failed') return;
    const ticket = text;
    try {
      const ready = runtime ?? (await startWorkspace());
      // The well clears for the next ticket once this one is under way.
      setText('');
      await ready.startTicket({ text: ticket, source: { kind: 'paste' }, localOnly: false });
    } catch (error) {
      console.error(`Ratchet: triage failed to start (${errorCode(error)})`);
    }
  }

  return (
    <>
      <TestAdapterBand adapterKind={runtime?.adapterKind ?? null} />
      <main class="workspace">
        <h1 class="visually-hidden">Ratchet Workspace</h1>
        {boot.kind === 'failed' && (
          <div class="notice notice-critical" role="alert">
            {boot.storage ? (
              <p>
                Ratchet can’t use this browser’s storage, so it can’t keep tickets or learn. Allow
                site data for this site, then reload.
              </p>
            ) : (
              <p>
                Ratchet couldn’t load this page. Your tickets are safe on this device. Reload
                Ratchet to try again.
              </p>
            )}
            <button type="button" class="button button-secondary" onClick={() => location.reload()}>
              Reload Ratchet
            </button>
          </div>
        )}
        <section class="card paste-well" aria-labelledby={`${fieldId}-title`}>
          <h2 id={`${fieldId}-title`} class="card-title">
            New ticket
          </h2>
          <label for={fieldId} class="field-label">
            Ticket text
          </label>
          <textarea
            id={fieldId}
            class="paste-input"
            value={text}
            placeholder="Subject line first, then the customer’s message"
            onInput={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && hasMod(event)) {
                event.preventDefault();
                void triage();
              }
            }}
          />
          <div class="paste-actions">
            <button
              type="button"
              class="button button-primary"
              aria-disabled={reason === null ? undefined : 'true'}
              aria-describedby={reason === null ? undefined : reasonId}
              onClick={() => void triage()}
            >
              Triage ticket <kbd>{shortcutHint('triage')}</kbd>
            </button>
          </div>
          {reason !== null && (
            <p id={reasonId} class="disabled-reason">
              {reason}
            </p>
          )}
        </section>
        {view !== null && <RecordCard view={view} runtime={runtime} interactive />}
      </main>
    </>
  );
}
