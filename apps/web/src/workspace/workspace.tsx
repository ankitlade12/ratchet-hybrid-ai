// The Workspace route (/app). A ticket comes in three ways (WORK-01, WORK-12): a paste, one click on
// a sample (or /app?sample=<id>), or the side panel's handoff. A paste never triages on its own, so
// the agent can choose Local only first; a sample or a handoff triages at once. The current ticket
// shows as the ticket view beside its record card, and a reopened page restores it from IndexedDB.
// The live root starts on mount; the shell bridge starts once it is up, in the side panel only.

import { signal } from '@preact/signals';
import { MAX_HANDOFF_TEXT } from '@ratchet/bridge';
import { createRealClock } from '@ratchet/router';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { StorageUnavailable, startWorkspace } from '../app/live-root.ts';
import type { TicketSource, WorkspaceRuntime } from '../app/runtime.ts';
import { type ShellBridge, startShellBridge } from '../app/shell-bridge.ts';
import { createShellState, readShell } from '../app/shell-state.ts';
import { online } from '../platform/connectivity.ts';
import { errorCode } from '../platform/errors.ts';
import { hasMod, shortcutHint } from '../platform/keyboard.ts';
import { formatCount } from './format.ts';
import { RecordCard } from './record-card.tsx';
import { ReviewStrip } from './review-strip.tsx';
import { SampleList } from './sample-list.tsx';
import { sampleById } from './samples.ts';
import { StatusStrip } from './status-strip.tsx';
import { settingsHref, stripItems } from './strip-items.ts';
import { TermHelp } from './term-help.tsx';
import { TestAdapterBand } from './test-band.tsx';
import { TicketView } from './ticket-view.tsx';
import './workspace.css';

// The shell's state, one per page (W1): it exists before the runtime, so the strip shows from the
// first frame, and the boot below attaches the runtime once it is up.
const shell = createShellState({ online, clock: createRealClock() });

// The new ticket's Local only flag, the one place every entry point reads it (paste, sample,
// /app?sample= and the shell bridge; D-23). It is off until plan 03-08 points it at the persisted
// switch, so no entry point keeps a preference of its own.
export function newTicketLocalOnly(): boolean {
  return false;
}

// The paste well's limit, the same as the bridge's (W4); the counter shows from 15,000.
const MAX_TEXT = MAX_HANDOFF_TEXT;
const COUNT_FROM = 15_000;
const HANDOFF_NOTICE_MS = 6_000;

// The neutral notices at the top of the main column (W2, W3, W17). They live outside the
// component, so a notice the shell bridge raises survives the route mounting again.
type NoticeKind = 'unknown-sample' | 'empty-handoff' | 'handoff';
const notices = signal<NoticeKind[]>([]);
let handoffTimer: ReturnType<typeof setTimeout> | undefined;

function showNotice(kind: NoticeKind): void {
  notices.value = [...notices.value.filter((shown) => shown !== kind), kind];
  if (kind !== 'handoff') return;
  clearTimeout(handoffTimer);
  handoffTimer = setTimeout(() => dismissNotice('handoff'), HANDOFF_NOTICE_MS);
}

function dismissNotice(kind: NoticeKind): void {
  notices.value = notices.value.filter((shown) => shown !== kind);
}

// A new ticket makes the notices about a missing one stale.
function clearStartNotices(): void {
  notices.value = notices.value.filter((shown) => shown === 'handoff');
}

const NOTICE_COPY: Record<NoticeKind, { first: string; rest: string; dismiss: boolean }> = {
  'unknown-sample': {
    first: 'That sample ticket isn’t available.',
    rest: 'Pick one below.',
    dismiss: true,
  },
  'empty-handoff': {
    first: 'The page sent no text.',
    rest: 'Select the ticket text, then try again.',
    dismiss: true,
  },
  handoff: {
    first: 'New ticket from the page.',
    rest: 'The previous one is in Recent.',
    dismiss: false,
  },
};

// /app?sample=<id>: the sample's id, removed from the URL at once so a reload never starts it again
// (W3). Every other query parameter (the panel's surface hint) stays.
function takeSampleParam(): string | null {
  const url = new URL(location.href);
  const id = url.searchParams.get('sample');
  if (id === null) return null;
  url.searchParams.delete('sample');
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return id;
}

function startFrom(runtime: WorkspaceRuntime, text: string, source: TicketSource): void {
  clearStartNotices();
  runtime
    .startTicket({ text, source, localOnly: newTicketLocalOnly() })
    .catch((error: unknown) =>
      console.error(`Ratchet: triage failed to start (${errorCode(error)})`),
    );
}

type BootState =
  | { kind: 'starting' }
  | { kind: 'ready'; runtime: WorkspaceRuntime; bridge: ShellBridge }
  | {
      kind: 'failed';
      storage: boolean;
    };

export default function Workspace() {
  const [boot, setBoot] = useState<BootState>({ kind: 'starting' });
  const [text, setText] = useState('');
  const [starting, setStarting] = useState(false);
  // Panel-only copy follows the ?surface=panel hint; panel behavior follows the frame tree (§7).
  const [panelHint] = useState(
    () => new URLSearchParams(location.search).get('surface') === 'panel',
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const hadTicket = useRef(false);
  const fieldId = useId();
  const reasonId = useId();
  const countId = useId();

  useEffect(() => {
    let live = true;
    startWorkspace().then(
      (runtime) => {
        if (!live) return;
        shell.attach(runtime);
        const bridge = startShellBridge(window, runtime, {
          newTicketLocalOnly,
          onTicket: (replaced) => {
            clearStartNotices();
            if (replaced) showNotice('handoff');
          },
          onEmpty: () => showNotice('empty-handoff'),
        });
        setBoot({ kind: 'ready', runtime, bridge });
        void runtime.probeAvailability();
        const id = takeSampleParam();
        if (id === null) return;
        const sample = sampleById(id);
        if (sample !== undefined) {
          startFrom(runtime, sample.text, { kind: 'sample', id: sample.id });
          return;
        }
        // The notice says "Pick one below", so it shows over the empty Workspace and its samples;
        // a current ticket stays in Recent, as a sample that starts would leave it (W3, D-02).
        if (runtime.view.value !== null) runtime.newTicket();
        showNotice('unknown-sample');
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

  // The paste well takes focus when the Workspace first opens empty, and again after New ticket
  // (UI-SPEC §8, §15.2).
  useEffect(() => {
    if (view !== null) {
      hadTicket.current = true;
      return;
    }
    const active = document.activeElement;
    if (hadTicket.current || active === null || active === document.body) input.current?.focus();
    hadTicket.current = false;
  }, [view?.ticketId ?? null, boot.kind]);

  const tooLong = text.length > MAX_TEXT;
  const reason =
    boot.kind === 'failed' && boot.storage
      ? 'Ratchet can’t use this browser’s storage.'
      : text.trim() === ''
        ? 'Paste a ticket first.'
        : tooLong
          ? 'Too long: Ratchet takes up to 20,000 characters. Trim the quoted history and try again.'
          : null;
  const describedBy = [
    text.length >= COUNT_FROM ? countId : null,
    reason === null ? null : reasonId,
  ]
    .filter((id) => id !== null)
    .join(' ');

  async function triagePaste() {
    if (reason !== null || boot.kind === 'failed' || starting) return;
    const ticket = text;
    setStarting(true);
    try {
      const ready = runtime ?? (await startWorkspace());
      // The well gives way to the ticket view once this one is under way.
      setText('');
      startFrom(ready, ticket, { kind: 'paste' });
    } catch (error) {
      console.error(`Ratchet: triage failed to start (${errorCode(error)})`);
    } finally {
      setStarting(false);
    }
  }

  async function pickSample(id: string) {
    const sample = sampleById(id);
    if (sample === undefined || boot.kind === 'failed') return;
    try {
      startFrom(runtime ?? (await startWorkspace()), sample.text, {
        kind: 'sample',
        id: sample.id,
      });
    } catch (error) {
      console.error(`Ratchet: triage failed to start (${errorCode(error)})`);
    }
  }

  const shortcut = boot.kind === 'ready' ? boot.bridge.shortcut.value : null;
  const cloudOnly = runtime?.availability.value === 'unavailable';
  // Internal links keep the panel's ?surface= hint (§7).
  const linkSurface = panelHint ? 'panel' : 'tab';
  const triageHint = shortcutHint('triage');
  const shownNotices = notices.value;

  return (
    <>
      <TestAdapterBand adapterKind={runtime?.adapterKind ?? null} />
      <StatusStrip
        items={stripItems(readShell(shell), linkSurface)}
        page="workspace"
        surface={linkSurface}
      />
      <main class="workspace">
        <h1 class="visually-hidden">Ratchet Workspace</h1>
        {(boot.kind === 'failed' || shownNotices.length > 0) && (
          <div class="workspace-notices">
            {boot.kind === 'failed' && (
              <div class="notice notice-critical" role="alert">
                {boot.storage ? (
                  <p>
                    Ratchet can’t use this browser’s storage, so it can’t keep tickets or learn.
                    Allow site data for this site, then reload.
                  </p>
                ) : (
                  <p>
                    Ratchet couldn’t load this page. Your tickets are safe on this device. Reload
                    Ratchet to try again.
                  </p>
                )}
                <button
                  type="button"
                  class="button button-secondary"
                  onClick={() => location.reload()}
                >
                  Reload Ratchet
                </button>
              </div>
            )}
            {shownNotices.map((kind) => {
              const copy = NOTICE_COPY[kind];
              return (
                <div key={kind} class="notice notice-neutral" role="status">
                  <p>
                    <strong>{copy.first}</strong> {copy.rest}
                  </p>
                  {copy.dismiss && (
                    <button type="button" class="text-button" onClick={() => dismissNotice(kind)}>
                      Dismiss notice
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div class="workspace-ticket">
          {view !== null ? (
            <TicketView
              view={view}
              now={runtime?.clock.now() ?? view.createdAt}
              purged={view.text === ''}
              onNewTicket={() => runtime?.newTicket()}
            />
          ) : (
            <>
              <section class="card paste-well" aria-labelledby={`${fieldId}-title`}>
                <h2 id={`${fieldId}-title`} class="card-title">
                  New ticket
                </h2>
                <label for={fieldId} class="field-label">
                  Ticket text
                </label>
                <textarea
                  ref={input}
                  id={fieldId}
                  class="paste-input"
                  value={text}
                  placeholder="Subject line first, then the customer’s message"
                  aria-describedby={describedBy === '' ? undefined : describedBy}
                  aria-invalid={tooLong ? 'true' : undefined}
                  onInput={(event) => setText(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && hasMod(event)) {
                      event.preventDefault();
                      void triagePaste();
                    }
                  }}
                />
                {text.length >= COUNT_FROM && (
                  <p id={countId} class={`paste-count${tooLong ? ' is-over' : ''}`}>
                    {formatCount(text.length)} of {formatCount(MAX_TEXT)} characters
                  </p>
                )}
                <div class="paste-actions">
                  <button
                    type="button"
                    class="button button-primary"
                    aria-disabled={reason === null ? undefined : 'true'}
                    aria-describedby={reason === null ? undefined : reasonId}
                    aria-busy={starting ? 'true' : undefined}
                    onClick={() => void triagePaste()}
                  >
                    {starting ? 'Triaging…' : 'Triage ticket'} <kbd>{triageHint}</kbd>
                  </button>
                </div>
                {reason !== null && (
                  <p id={reasonId} class="disabled-reason">
                    {reason}
                  </p>
                )}
              </section>
              <div class="start-hints">
                {panelHint ? (
                  <>
                    <p>
                      {shortcut
                        ? `Paste a ticket, or select text on any page and press ${shortcut}.`
                        : 'Paste a ticket, or select text on any page, right-click and choose Triage with Ratchet.'}
                    </p>
                    <p>
                      Press <kbd>{triageHint}</kbd> to triage a pasted ticket.
                    </p>
                  </>
                ) : (
                  <p>
                    Paste a ticket, subject line first, then press <kbd>{triageHint}</kbd> to
                    triage.
                  </p>
                )}
                {cloudOnly && (
                  <p>
                    This browser can’t run on-device AI, so the cloud answers every ticket.{' '}
                    <TermHelp term="On-device AI" />{' '}
                    <a class="text-button" href={settingsHref(linkSurface, '#on-device-ai')}>
                      See requirements
                    </a>
                  </p>
                )}
              </div>
              <SampleList onPick={(sample) => void pickSample(sample.id)} />
            </>
          )}
        </div>
        <div class="workspace-record">
          {view !== null ? (
            <RecordCard view={view} runtime={runtime} interactive />
          ) : (
            <div class="card teaching-card">
              <p>
                Triage shows here: the category first, then urgency, fields and where the ticket
                text went. A draft reply follows.
              </p>
            </div>
          )}
        </div>
        {runtime !== null && <ReviewStrip runtime={runtime} />}
      </main>
    </>
  );
}
