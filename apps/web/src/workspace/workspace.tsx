// The Workspace route (/app). A ticket comes in three ways (WORK-01, WORK-12): a paste, one click on
// a sample (or /app?sample=<id>), or the side panel's handoff. A paste never triages on its own, so
// the agent can choose Local only first; a sample or a handoff triages at once. The current ticket
// shows as the ticket view beside its record card, and a reopened page restores it from IndexedDB.
// The live root starts on mount; the shell bridge starts once it is up, in the side panel only.

import { signal } from '@preact/signals';
import { MAX_HANDOFF_TEXT } from '@ratchet/bridge';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { bankActions } from '../app/bank-actions.ts';
import { StorageUnavailable, startWorkspace } from '../app/live-root.ts';
import { pageShell as shell, updateOpened } from '../app/page-shell.ts';
import { PREF_LOCAL_ONLY, readPref, writePref } from '../app/prefs.ts';
import { parseHint, type TicketSource, type WorkspaceRuntime } from '../app/runtime.ts';
import { type ShellBridge, startShellBridge } from '../app/shell-bridge.ts';
import { readShell } from '../app/shell-state.ts';
import { dismissTrustNotice, NOTICE_PREFIX, trustNotices } from '../app/trust-notices.ts';
import { startMetrics } from '../metrics/metrics-root.ts';
import { errorCode, reportFailure } from '../platform/errors.ts';
import { hasJudgeToken } from '../platform/judge-token.ts';
import { hasMod, shortcutHint } from '../platform/keyboard.ts';
import { swUpdate } from '../platform/sw-update.ts';
import { startTeamPlane, type TeamPlane } from '../team/team-plane.ts';
import { DraftCard, draftCloud } from './draft-card.tsx';
import { formatCount } from './format.ts';
import { LocalOnlySwitch } from './local-only-switch.tsx';
import { NoticeStack } from './notice-stack.tsx';
import {
  type Notice,
  type NoticeId,
  resetCause,
  type StartNotice,
  shellNotices,
} from './notices.ts';
import { OnDeviceCard } from './on-device-card.tsx';
import { onDeviceState } from './on-device-state.ts';
import { RecordCard } from './record-card.tsx';
import { ReviewStrip } from './review-strip.tsx';
import { SampleList } from './sample-list.tsx';
import { sampleById } from './samples.ts';
import { SHORTCUTS_ID, ShortcutsPopover } from './shortcuts-popover.tsx';
import { StatusStrip } from './status-strip.tsx';
import { settingsHref, stripItems } from './strip-items.ts';
import { TermHelp } from './term-help.tsx';
import { TestAdapterBand } from './test-band.tsx';
import { TicketView } from './ticket-view.tsx';
import { useSiteAccess } from './use-site-access.ts';
import './workspace.css';

// The Local only switch's stored value (pref:localOnly, D-23): null until it has loaded. No entry
// point creates a ticket before then; each copies the value into its new ticket when it creates it,
// and the ticket keeps it from its first event. It is only a default: it never decides a send.
const localOnly = signal<boolean | null>(null);
let localOnlyRead: Promise<void> | null = null;

// The new ticket's Local only flag, the one place every entry point reads it (paste, sample,
// /app?sample= and the shell bridge; D-23).
export function newTicketLocalOnly(): boolean {
  return localOnly.value === true;
}

// Reads the stored value once per page; `fresh` reads it again (another page changed it). A store
// that can't be read can't save a ticket either, so the read failing leaves the switch off.
function loadLocalOnly(runtime: WorkspaceRuntime, fresh = false): Promise<void> {
  if (localOnlyRead === null || fresh) {
    localOnlyRead = readPref(runtime.db, PREF_LOCAL_ONLY).then(
      (on) => {
        localOnly.value = on;
      },
      (error: unknown) => {
        console.error(`Ratchet: Local only failed to load (${errorCode(error)})`);
        localOnly.value ??= false;
      },
    );
  }
  return localOnlyRead;
}

// The switch while a ticket is current (W14, plan 03-13): on makes that ticket Local only from now
// on, before anything else, and becomes the default for new tickets; off changes only the default,
// so a ticket already Local only stays so.
function switchLocalOnly(runtime: WorkspaceRuntime, on: boolean): void {
  if (on) void runtime.makeLocalOnly();
  void setLocalOnly(runtime, on);
}

// The agent's choice holds at once, for the next ticket from any entry point, and other open pages
// re-read it before their next ticket; a write that fails puts the switch back.
async function setLocalOnly(runtime: WorkspaceRuntime, on: boolean): Promise<void> {
  const before = localOnly.peek();
  localOnly.value = on;
  try {
    await writePref(runtime.db, PREF_LOCAL_ONLY, on);
    runtime.channel.post({ type: 'prefs-changed' });
  } catch (error) {
    console.error(`Ratchet: Local only failed to save (${errorCode(error)})`);
    localOnly.value = before;
  }
}

// The paste well's limit, the same as the bridge's (W4); the counter shows from 15,000.
const MAX_TEXT = MAX_HANDOFF_TEXT;
const COUNT_FROM = 15_000;
const HANDOFF_NOTICE_MS = 6_000;

// The Workspace's own notices about how a ticket arrived (W2, W3, W17), shown in the notice stack
// after the shell's. They live outside the component, so a notice the shell bridge raises survives
// the route mounting again.
const startNotices = signal<StartNotice[]>([]);
let handoffTimer: ReturnType<typeof setTimeout> | undefined;

function showNotice(kind: StartNotice): void {
  startNotices.value = [...startNotices.value.filter((shown) => shown !== kind), kind];
  if (kind !== 'handoff') return;
  clearTimeout(handoffTimer);
  handoffTimer = setTimeout(() => dismissNotice('handoff'), HANDOFF_NOTICE_MS);
}

function dismissNotice(kind: StartNotice): void {
  startNotices.value = startNotices.value.filter((shown) => shown !== kind);
}

// A new ticket makes the notices about a missing one stale.
function clearStartNotices(): void {
  startNotices.value = startNotices.value.filter((shown) => shown === 'handoff');
}

// A notice's one action, only ever from a click (§9.7): the update's "Reload Ratchet" applies the
// waiting version, another "Reload Ratchet" reloads the page, "Dismiss notice" dismisses (a
// re-proving notice for good, W18; T12 for this page's plane; the panel's site-access notice in the
// panel's own storage, §14), and "{n} more notices" shows every re-proving notice.
function runNoticeAction(
  notice: Notice,
  runtime: WorkspaceRuntime | null,
  plane: TeamPlane | null,
  showAllReproving: () => void,
  dismissSiteAccess: () => void,
): void {
  if (notice.action === 'update') {
    void swUpdate.reload();
  } else if (notice.action === 'reload') {
    location.reload();
  } else if (notice.action === 'expand') {
    showAllReproving();
  } else if (notice.id === 'membership-lost') {
    plane?.dismissNotice('membership-lost');
  } else if (notice.id === 'site-access') {
    dismissSiteAccess();
  } else if (notice.id === 'unknown-sample' || notice.id === 'empty-handoff') {
    dismissNotice(notice.id);
  } else if (notice.id.startsWith(NOTICE_PREFIX) && runtime !== null) {
    void dismissTrustNotice(runtime.db, notice.id).catch((error: unknown) =>
      reportFailure('notice dismissal', error),
    );
  }
}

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

// A paste or a sample becomes a ticket once Local only has loaded (D-23).
function startFrom(runtime: WorkspaceRuntime, text: string, source: TicketSource): void {
  clearStartNotices();
  loadLocalOnly(runtime)
    .then(() => runtime.startTicket({ text, source, localOnly: newTicketLocalOnly() }))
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
    let prefs: BroadcastChannel | null = null;
    startWorkspace().then(
      (runtime) => {
        if (!live) return;
        shell.attach(runtime);
        void runtime.probeAvailability();
        // Another tab or panel changed Local only: this page's next ticket follows it.
        if (typeof BroadcastChannel !== 'undefined') {
          prefs = new BroadcastChannel('ratchet');
          prefs.addEventListener('message', (event) => {
            if (parseHint(event.data)?.type === 'prefs-changed') void loadLocalOnly(runtime, true);
          });
        }
        // Local only is known before any entry point can create a ticket (D-23): the switch, the
        // shell bridge and /app?sample= wait for it, and a paste or a sample waits in startFrom.
        void loadLocalOnly(runtime, true).then(() => {
          if (!live) return;
          const bridge = startShellBridge(window, runtime, {
            newTicketLocalOnly,
            onTicket: (replaced) => {
              clearStartNotices();
              if (replaced) showNotice('handoff');
            },
            onEmpty: () => showNotice('empty-handoff'),
          });
          setBoot({ kind: 'ready', runtime, bridge });
          const id = takeSampleParam();
          if (id === null) return;
          const sample = sampleById(id);
          if (sample !== undefined) {
            startFrom(runtime, sample.text, { kind: 'sample', id: sample.id });
            return;
          }
          // The notice says "Pick one below", so it shows over the empty Workspace and its
          // samples; a current ticket stays in Recent, as a sample that starts would leave it (W3,
          // D-02).
          if (runtime.view.value !== null) runtime.newTicket();
          showNotice('unknown-sample');
        });
      },
      (error: unknown) => {
        console.error(`Ratchet: the Workspace failed to start (${errorCode(error)})`);
        if (live) setBoot({ kind: 'failed', storage: error instanceof StorageUnavailable });
      },
    );
    return () => {
      live = false;
      prefs?.close();
    };
  }, []);

  const runtime = boot.kind === 'ready' ? boot.runtime : null;
  const view = runtime?.view.value ?? null;
  const shellView = readShell(shell);
  // The side panel's withheld site access (§14, D-32): the shell's fact, from the bridge the page
  // started, and the agent's dismissal, from this panel's own storage.
  const { siteAccess, siteAccessDismissed, dismissSiteAccess } = useSiteAccess(
    runtime,
    boot.kind === 'ready' ? boot.bridge : null,
  );
  // The page's team plane, once started: T12's dismissal goes to it.
  const [plane, setPlane] = useState<TeamPlane | null>(null);

  // Plan 04-01 (D-01, D-24, D-35): once the runtime is up and this render has committed, the team
  // plane starts the invisible anonymous session and its sandbox, and every event this page makes
  // durable goes to the metrics recorder, which counts a ticket once it is reviewed. Neither loads
  // Firestore before the Workspace's first paint, and neither ever blocks it.
  useEffect(() => {
    if (runtime === null) return;
    const started = startTeamPlane({ db: runtime.db });
    // The shell carries the plane's notices: T12 shows here when a membership is lost (D-14).
    shell.attachTeam(started);
    setPlane(started);
    const metrics = startMetrics({ db: runtime.db, plane: started });
    return runtime.onCommitted((committed) => {
      // A streamed piece of a draft changes no count.
      if (committed.type === 'draft.delta') return;
      metrics
        .recordTicket(committed.ticketId)
        .catch((error: unknown) => reportFailure('team counts', error));
    });
  }, [runtime]);

  // A page that was hidden or frozen may have missed a bank hint: its index catches up from
  // bankRevision when the Workspace shows and whenever the page becomes visible again.
  useEffect(() => {
    if (runtime === null) return;
    const sync = () => {
      if (document.visibilityState !== 'visible') return;
      runtime.bankIndex
        .syncRevision()
        .catch((error: unknown) => reportFailure('bank index sync', error));
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [runtime]);
  // Whether a judge token is stored, read once: saving or removing one reloads the page (D-28).
  const [judgeToken] = useState(() => hasJudgeToken());

  // "Cloud blocked" and "Update ready" move focus to their notice once it is on screen; each click
  // is a new request, so a second click focuses it again.
  const [focusRequest, setFocusRequest] = useState<{ id: NoticeId } | null>(null);
  // "{n} more notices" asked to show every re-proving notice (W18).
  const [allReproving, setAllReproving] = useState(false);
  useEffect(() => {
    if (focusRequest === null) return;
    document.querySelector<HTMLElement>(`[data-notice="${focusRequest.id}"]`)?.focus();
  }, [focusRequest]);

  // The paste well takes focus when the Workspace first opens empty, and again after New ticket
  // (UI-SPEC §8, §15.2). Arriving by an in-app navigation with a ticket current, the record card
  // takes it instead (04-UI-SPEC §7.2's /app exception).
  const arriving = useRef(true);
  useEffect(() => {
    if (view !== null) {
      const active = document.activeElement;
      if (
        arriving.current &&
        boot.kind === 'ready' &&
        document.documentElement.dataset.navigated === 'true' &&
        (active === null || active === document.body)
      ) {
        document.querySelector<HTMLElement>('.record-card')?.focus();
      }
      if (boot.kind === 'ready') arriving.current = false;
      hadTicket.current = true;
      return;
    }
    if (boot.kind === 'ready') arriving.current = false;
    const active = document.activeElement;
    if (hadTicket.current || active === null || active === document.body) input.current?.focus();
    hadTicket.current = false;
  }, [view?.ticketId ?? null, boot.kind]);

  const tooLong = text.length > MAX_TEXT;
  // E9 disables Triage with its reason, from the same storage state as its notice.
  const reason =
    shellView.storage === 'unavailable'
      ? 'Ratchet can’t use this browser’s storage.'
      : text.trim() === ''
        ? 'Paste a ticket first.'
        : tooLong
          ? `Too long: Ratchet takes up to ${formatCount(MAX_TEXT)} characters. Trim the quoted history and try again.`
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

  // The Local-only block's "Turn off Local only and start over" (W6, D-23): the switch goes off and
  // the same text comes back to the paste well as a new ticket that waits for "Triage ticket", so
  // the text goes to the cloud only on that second, explicit click.
  function startOver(ready: WorkspaceRuntime, ticketText: string) {
    void setLocalOnly(ready, false);
    setText(ticketText);
    ready.newTicket();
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
  // On-device AI's state (§12); the Workspace shows its card only in the states §12 gives it.
  const onDevice =
    runtime === null
      ? null
      : onDeviceState({
          ...runtime.onDevice.value,
          availability: runtime.availability.value,
          now: runtime.clock.now(),
        });
  // Internal links keep the panel's ?surface= hint (§7).
  const linkSurface = panelHint ? 'panel' : 'tab';
  const triageHint = shortcutHint('triage');
  const notices = shellNotices(
    {
      ...shellView,
      judgeToken,
      updateOpened: updateOpened.value,
      updateFailed: swUpdate.failed.value,
      workspaceFailed: boot.kind === 'failed' && !boot.storage,
      start: startNotices.value,
      reproving: trustNotices.value,
      allReproving,
      route: 'workspace',
      siteAccess,
      siteAccessDismissed,
    },
    view === null ? null : view.finalized !== null,
  );

  return (
    <>
      <TestAdapterBand adapterKind={runtime?.adapterKind ?? null} />
      <StatusStrip
        items={stripItems(shellView, linkSurface)}
        page="workspace"
        surface={linkSurface}
        onOpenUpdate={() => {
          updateOpened.value = true;
          setFocusRequest({ id: 'update' });
        }}
        onFocusNotice={(id) => setFocusRequest({ id })}
      />
      {/* Never translated (security audit N-9): Chrome's opt-in "Always translate" would send the
          ticket text, its fields and the draft to Google's translator. Ratchet is English-only. */}
      <main class="workspace" translate={false}>
        <h1 class="visually-hidden">Ratchet Workspace</h1>
        <NoticeStack
          notices={notices}
          onAction={(notice) =>
            runNoticeAction(notice, runtime, plane, () => setAllReproving(true), dismissSiteAccess)
          }
          class="workspace-notices"
        />
        <div class="workspace-ticket">
          {runtime !== null && onDevice?.inWorkspace === true && (
            <OnDeviceCard
              id={onDevice.id}
              progress={runtime.onDevice.value.progress}
              where="workspace"
              // Synchronously inside the click: the download starts within the gesture (D-27).
              onEnable={() => void runtime.enableOnDevice()}
              onKeepCloud={() => {
                void runtime.keepUsingCloud();
                // The card goes with the click; the keyboard moves on to the paste well, or with a
                // ticket open, to its record (code review B WR-10).
                (input.current ?? document.querySelector<HTMLElement>('.record-card'))?.focus();
              }}
            />
          )}
          {view !== null ? (
            <TicketView
              view={view}
              now={runtime?.clock.now() ?? view.createdAt}
              purged={view.text === ''}
              onNewTicket={() => runtime?.newTicket()}
              localOnlySwitch={
                runtime !== null && localOnly.value !== null ? (
                  <LocalOnlySwitch
                    on={localOnly.value}
                    availability={runtime.availability.value}
                    ticketLocalOnly={view.localOnly}
                    onChange={(on) => switchLocalOnly(runtime, on)}
                    onMakeTicketLocalOnly={() => void runtime.makeLocalOnly()}
                  />
                ) : undefined
              }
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
                {/* Never spellchecked: Chrome's Enhanced spell check sends a field's text to
                    Google, and this is the customer's (code review B WR-03). */}
                <textarea
                  ref={input}
                  id={fieldId}
                  class="paste-input"
                  spellcheck={false}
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
                  {runtime !== null && localOnly.value !== null && (
                    <LocalOnlySwitch
                      on={localOnly.value}
                      availability={runtime.availability.value}
                      onChange={(on) => void setLocalOnly(runtime, on)}
                    />
                  )}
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
              {/* The samples first, so all five sit in the panel's first viewport; the hint lines
                  follow them (finish review W5, amendment A4). */}
              <SampleList onPick={(sample) => void pickSample(sample.id)} />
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
                <p>
                  <button type="button" class="text-button" popovertarget={SHORTCUTS_ID}>
                    Keyboard shortcuts
                  </button>
                </p>
              </div>
            </>
          )}
        </div>
        <div class="workspace-record">
          {view !== null ? (
            <>
              <RecordCard
                view={view}
                runtime={runtime}
                interactive
                resetCause={resetCause(trustNotices.value, 'triage')}
                onExclude={
                  runtime === null ? undefined : () => bankActions(runtime).exclude(view.ticketId)
                }
                onStartOver={runtime === null ? undefined : () => startOver(runtime, view.text)}
              />
              {/* W11: the draft follows the record, in the panel's column and the tab's right one. */}
              <DraftCard
                view={view}
                runtime={runtime}
                interactive
                purged={view.text === ''}
                cloud={draftCloud(shellView)}
              />
            </>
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
      <ShortcutsPopover />
    </>
  );
}
