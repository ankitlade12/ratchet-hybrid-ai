import { type ReadonlySignal, type Signal, signal } from '@preact/signals';
import {
  type Availability,
  type Clock,
  createRouter,
  type DraftReason,
  type ExampleStore,
  type FieldGroup,
  type FinalizeDecision,
  type Hasher,
  MIN_DWELL_MS,
  type ModelAdapter,
  POLICIES,
  type Rng,
  type Router,
  type TicketEvent,
  type TrustStore,
  wordEditRatio,
} from '@ratchet/router';
import type { IDBPDatabase } from 'idb';
import { type BankIndex, createBankIndex } from '../adapters/bank-index.ts';
import { recordCategoryLatency } from '../adapters/category-latency.ts';
import { createIdbExampleStore } from '../adapters/examples-store.ts';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import { createIdbJobQueue, type IdbJobQueue } from '../adapters/job-queue.ts';
import {
  createIdbTicketStore,
  DELTA_WINDOW_MS,
  type IdbTicketStore,
  type TicketRow,
  type TicketSource,
} from '../adapters/ticket-store.ts';
import { createIdbTrustStore } from '../adapters/trust-store.ts';
import { type Surface, surfaceOf } from '../platform/embed.ts';
import { errorCode, reportFailure } from '../platform/errors.ts';
import type { ClampedPolicySource } from '../platform/policy-source.ts';
import { copyDecision } from '../workspace/finalize-actions.ts';
import { announce as announceLive } from '../workspace/live-regions.tsx';
import {
  DONE_SHOWS_MS,
  type DownloadOwner,
  downloadAnnouncement,
  type OnDeviceFacts,
  parseOwner,
  quarterReached,
} from '../workspace/on-device-state.ts';
import { RECENT_LIMIT, type RecentRow, recentRows } from '../workspace/recent.ts';
import { arrivalMessage, type ReviewItem, reviewKey } from '../workspace/review-items.ts';
import { initView, reduce, type ViewInput, type WorkspaceView } from '../workspace/view-model.ts';
import { type JobRunner, type LockManagerLike, startJobRunner } from './job-runner.ts';
import { PREF_HIDE_CONSENT, readPref, WAS_AVAILABLE, writePref } from './prefs.ts';
import { captureReviewItem, dismissReviewItem, loadReviewItems } from './review-capture.ts';

export type { TicketSource } from '../adapters/ticket-store.ts';

// The hints one browsing context sends the others over BroadcastChannel 'ratchet' (research P2):
// a type and an ID, never ticket text. A receiver re-reads IndexedDB and never trusts the content.
export type HintMessage =
  | { type: 'ticket-changed'; id: string }
  | { type: 'bank-changed'; ticketId: string }
  | { type: 'bank-cleared' }
  | { type: 'jobs-changed' }
  // A Changed after review item was stored or dismissed: re-read the list.
  | { type: 'reviews-changed' }
  // A preference changed (pref:localOnly): re-read it before the next ticket.
  | { type: 'prefs-changed' }
  // A download started or settled in another context: re-read download:owner and availability.
  | { type: 'download-changed' };

// An event this page's FIFO writer has made durable (plan 04-01, D-24): its ticket, the seq the row
// gave it and its type. Team metrics count from these, never from onEvent, which fires at emit,
// before the write lands.
export type CommittedEvent = { ticketId: string; seq: number; type: TicketEvent['type'] };

// The BroadcastChannel surface the runtime uses; tests pass a channel of their own.
export type HintChannel = Pick<
  BroadcastChannel,
  'postMessage' | 'addEventListener' | 'removeEventListener'
>;

// The model adapter as the runtime holds it: any adapter, and the live one's consented download of
// Gemini Nano (ONB-02, D-27). The scripted test adapter has none, so its download stops (O10).
export type RuntimeAdapter = ModelAdapter & {
  initializeDeviceModel?(onProgress: (loaded: number) => void): Promise<void>;
};

// meta: which surface started this device's download, and when (D-27), so another Ratchet tab or
// panel says the download is under way instead of offering it again.
export const DOWNLOAD_OWNER_KEY = 'download:owner';

// The availability probe runs at most once a second, whatever asks for it (D-26).
export const PROBE_GAP_MS = 1_000;

// meta: the last warm-up (D-16), { coldMs, warmFirstTextMs, at }: how long it took, and the first
// text of the next triage this page ran after it (null until then). Settings shows the pair, and
// the live check and the README read it.
export const WARMUP_KEY = 'warmup:last';
export type WarmUpRecord = { coldMs: number; warmFirstTextMs: number | null; at: number };

// A page that becomes visible after this long without a device call warms Nano again: Chrome may
// have unloaded the model meanwhile (research A2, a design value).
export const REWARM_IDLE_MS = 5 * 60_000;

// The most tickets this device keeps (D-13): beyond it the oldest finalized ones go.
export const TICKET_CAP = 500;

// The agent's draft edits are kept on the ticket's row this long after the last change (D-02).
export const DRAFT_EDIT_DEBOUNCE_MS = 500;

// Everything the runtime needs from its composition root (live-root.ts), so a test or the scripted
// test build can pass its own.
export type RuntimeParts = {
  db: IDBPDatabase<RatchetDB>;
  adapter: RuntimeAdapter;
  // The policy as it stands now, with its sources, Ratchet's defaults, the team policy in force
  // and its listeners (D-29 to D-31); the router takes one snapshot of it per ticket.
  policy: ClampedPolicySource;
  clock: Clock;
  rng: Rng;
  hash: Hasher;
  versionKeys: Record<FieldGroup, string>;
  versionParts: {
    teacherModelId: string;
    chromeMajor: string;
    browserBrand: string;
    promptVersion: string;
  };
  online(): boolean;
  adapterKind: 'live' | 'scripted';
  // Where this page runs; each surface keeps its own current ticket. Tests pass it; the page reads
  // the frame tree (surfaceOf), never the ?surface= hint.
  surface?: Surface;
  // The cross-context channel; the page opens BroadcastChannel 'ratchet'.
  channel?: HintChannel;
  // Whether this page is visible, so its JobRunner may claim work; the page reads
  // document.visibilityState.
  isVisible?: () => boolean;
  // Where visibilitychange fires; the page's document unless a test passes its own.
  visibility?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  // The Web Locks that cap cloud jobs across pages; the page uses navigator.locks.
  locks?: LockManagerLike;
  // The shared Web Locks that mark the tickets the pages show (T-03-48); navigator.locks by default.
  shownLocks?: ShownLocks;
  // The polite live region (§15.4); the page uses the shared one.
  announce?: (message: string) => void;
  // Where Copy draft writes (plan 03-12); the page uses navigator.clipboard.
  clipboard?: Pick<Clipboard, 'writeText'>;
};

export type WorkspaceRuntime = {
  // The current ticket's view, or null when no ticket is current.
  view: Signal<WorkspaceView | null>;
  availability: Signal<Availability | 'checking'>;
  // Reads availability again, as boot, each new ticket and the page becoming visible do: at most
  // once a second, so a call within a second of the last one reads nothing new (D-26).
  probeAvailability(): Promise<void>;
  adapter: RuntimeAdapter;
  // On-device AI beyond availability (UI-SPEC §12): this page's download and its progress, and what
  // this device recorded. onDeviceState() turns it into O1 to O11.
  onDevice: ReadonlySignal<OnDeviceFacts>;
  // The download, only ever from a click on "Enable on-device AI" or "Show progress" (D-27). The
  // click handler calls it synchronously: its first act is the SDK's download, inside the gesture.
  // A page runs one download at a time; a second call returns the first.
  enableOnDevice(): Promise<void>;
  // "Keep using the cloud": the Workspace stops offering the download on this device
  // (pref:hideConsent); Settings still offers it.
  keepUsingCloud(): Promise<void>;
  // Starts a new current ticket and triages it; resolves with its ID once triage settles.
  startTicket(input: { text: string; source: TicketSource; localOnly: boolean }): Promise<string>;
  // Triages the current ticket again (a new revision), with its ID, text and sticky Local only.
  retriage(): Promise<void>;
  // Resolves whether the router recorded the decision on the current ticket: false with no current
  // ticket, a finalize that failed, or one the router declined (code review B WR-09).
  finalize(decision: FinalizeDecision): Promise<boolean>;
  newTicket(): void;
  onEvent(listener: (event: TicketEvent) => void): () => void;
  // After each event this page wrote has landed in IndexedDB, in write order (plan 04-01, D-24).
  onCommitted(listener: (committed: CommittedEvent) => void): () => void;
  stores: { examples: ExampleStore; trust: TrustStore; tickets: IdbTicketStore };
  bankIndex: BankIndex;
  router: Router;
  policy: RuntimeParts['policy'];
  versionKeys: Record<FieldGroup, string>;
  versionParts: RuntimeParts['versionParts'];
  clock: Clock;
  db: IDBPDatabase<RatchetDB>;
  adapterKind: 'live' | 'scripted';
  surface: Surface;
  channel: { post(message: HintMessage): void };
  // The last tickets on this device, newest first, without this surface's current one (W16).
  recent: Signal<RecentRow[]>;
  // Makes a stored ticket this surface's current one, shown as it was.
  openTicket(id: string): Promise<void>;
  // Resolves once every event and ticket write made so far has landed in IndexedDB; given a
  // ticket, once that ticket's pending event appends and review captures have.
  eventsSettled(ticketId?: string): Promise<void>;
  // The shared job queue (D-14): counts() is the one definition of pending work (D-25).
  jobs: IdbJobQueue;
  // This page's JobRunner: it drains the queue whenever the page is visible and can run the work.
  runner: JobRunner;
  // Changed after review (W15): every undismissed item across tickets, raises first.
  reviewItems: Signal<ReviewItem[]>;
  // Persists a dismissal; false, with the item kept, when it can't be written (E11).
  dismissReview(key: string): Promise<boolean>;
  // The current ticket's draft (plan 03-12; D-09, D-11, D-19). The automatic draft starts after its
  // answer. copyDraft writes the clipboard first, synchronously inside the click, then finalizes
  // through copyDecision when the dwell allows and records the draft outcome; it resolves false,
  // having recorded nothing, when the clipboard refused the text. Regenerate always uses the cloud;
  // Retry drafts again as the triage was answered.
  copyDraft(text: string): Promise<boolean>;
  regenerateDraft(): Promise<void>;
  retryDraft(): Promise<void>;
  // Plan 03-13 (D-02): the agent's edit of the current ticket's draft, or null for the draft as
  // drafted, kept on its row DRAFT_EDIT_DEBOUNCE_MS after the last change. A write that fails
  // names its ticket in draftEditFailed until a later one lands (E11).
  editDraft(text: string | null): void;
  draftEditFailed: ReadonlySignal<string | null>;
  // Plan 03-13 (W11's clipboard fallback): the agent copied the whole draft by hand after the
  // clipboard refused it; it counts as Copy.
  copiedByHand(text: string): Promise<void>;
  // Plan 03-13 (D-23, WORK-07): Local only turned on while a ticket is current. It is local only
  // from now on, sticky, in every page: the router stops minting permits and queueing work for it,
  // its queued checks go, and its row keeps when (localOnlySince) for the record card's note.
  makeLocalOnly(): Promise<void>;
};

const report = reportFailure;

// Each page holds a shared Web Lock named for the ticket it shows, for as long as it shows it, and
// the browser drops it when the page goes, so retention can ask which tickets any page shows right
// now (T-03-48): two tabs share one current:tab record, but each holds its own lock.
export const SHOWN_LOCK_PREFIX = 'ratchet:shown:';
export type ShownLocks = {
  request<T>(
    name: string,
    options: { mode: 'shared' },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
  query(): Promise<{ held?: { name?: string }[] }>;
};

type CurrentTicket = { id: string; text: string; localOnly: boolean };

// A hint as received: only the known types, with a bounded ID, re-built from the data (T-03-15). A
// receiver re-reads IndexedDB and never trusts the message for anything more.
const MAX_HINT_ID = 128;
const isHintId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_HINT_ID;

export function parseHint(data: unknown): HintMessage | null {
  if (typeof data !== 'object' || data === null) return null;
  const fields = data as Record<string, unknown>;
  switch (fields.type) {
    case 'ticket-changed':
      return isHintId(fields.id) ? { type: 'ticket-changed', id: fields.id } : null;
    case 'bank-changed':
      return isHintId(fields.ticketId) ? { type: 'bank-changed', ticketId: fields.ticketId } : null;
    case 'bank-cleared':
      return { type: 'bank-cleared' };
    case 'jobs-changed':
      return { type: 'jobs-changed' };
    case 'reviews-changed':
      return { type: 'reviews-changed' };
    case 'prefs-changed':
      return { type: 'prefs-changed' };
    case 'download-changed':
      return { type: 'download-changed' };
    default:
      return null;
  }
}

// A reopened ticket's view: the same reducer over the same inputs the live view saw (D-13): the
// ticket, the trust its route was decided on, its persisted log, its send ledger, then `restored`.
// Unless this context is still working on it (`live`), a log that stops mid-triage reads as
// interrupted.
export function restoredView(row: TicketRow, live = false): WorkspaceView {
  // Local only turned on mid-ticket (plan 03-13) joins the log where the agent turned it on, so the
  // view is the one the agent saw; a ticket with that time was not created Local only.
  const since = row.localOnlySince ?? null;
  let view = initView({
    id: row.id,
    text: row.text,
    source: row.source,
    localOnly: since === null && (row.routing?.input.localOnly ?? false),
    createdAt: row.createdAt,
  });
  const trustAtRouting = row.routing?.trustAtRouting ?? null;
  if (trustAtRouting !== null)
    view = reduce(view, { kind: 'trust-at-routing', snapshot: trustAtRouting });
  let turnedOn = since === null;
  for (const event of row.events) {
    if (!turnedOn && since !== null && event.at > since) {
      view = reduce(view, { kind: 'local-only-on', at: since });
      turnedOn = true;
    }
    view = reduce(view, event);
  }
  if (!turnedOn && since !== null) view = reduce(view, { kind: 'local-only-on', at: since });
  view = reduce(view, { kind: 'ledger', entries: row.sends });
  // Every Copy of its draft (plan 03-13), and the agent's edit of the draft, which the reducer
  // keeps only for the draft it was made on.
  for (const copy of row.copies ?? []) {
    view = reduce(view, { kind: 'copy', at: copy.at, counted: copy.counted });
  }
  if (typeof row.draftEdit === 'string') {
    view = reduce(view, { kind: 'draft-edit', text: row.draftEdit, at: row.draftEditAt ?? 0 });
  }
  return reduce(view, { kind: 'restored', live });
}

// One runtime per page: the stores, the bank index, one router with the Ratchet policy, and the
// event sink every Workspace surface reads through `view` and onEvent.
export async function createWorkspaceRuntime(parts: RuntimeParts): Promise<WorkspaceRuntime> {
  const examples = createIdbExampleStore(parts.db);
  // The window as the policy has it when trust is read or taught, not as it was at boot (WR-06).
  const trust = createIdbTrustStore(parts.db, { window: () => parts.policy.snapshot().window });
  const tickets = createIdbTicketStore(parts.db, parts.clock);
  // The leased IndexedDB queue every page of the origin shares (D-14): checks survive the page.
  const jobs = createIdbJobQueue(parts.db, { clock: parts.clock, rng: parts.rng });
  const surface = parts.surface ?? surfaceOf(window);
  const channel = parts.channel ?? new BroadcastChannel('ratchet');
  const bankIndex = createBankIndex(examples);
  // The retriever must hold the bank before the first triage reads it.
  await bankIndex.load();
  const router = createRouter({
    adapter: parts.adapter,
    retriever: bankIndex.retriever,
    examples,
    tickets,
    jobs,
    trust,
    policy: parts.policy,
    config: POLICIES.ratchet.config,
    clock: parts.clock,
    rng: parts.rng,
    hash: parts.hash,
    versionKeys: parts.versionKeys,
    // Read when work runs, never from when it was queued (D-15).
    connectivity: parts.online,
  });

  const view = signal<WorkspaceView | null>(null);
  const availability = signal<Availability | 'checking'>('checking');
  const listeners = new Set<(event: TicketEvent) => void>();
  const committedListeners = new Set<(committed: CommittedEvent) => void>();
  let current: CurrentTicket | null = null;
  const recent = signal<RecentRow[]>([]);
  // Started once the page has restored its current ticket; hints and enqueues wake it.
  let runner: JobRunner | null = null;
  const reviewItems = signal<ReviewItem[]>([]);
  const say = parts.announce ?? announceLive;
  const onDevice = signal<OnDeviceFacts>({
    progress: null,
    owner: null,
    startedHere: false,
    wasAvailable: false,
    hiddenInWorkspace: false,
    error: false,
    doneAt: null,
  });
  // This page's download while it runs: one at a time, so a second click starts nothing (ONB-02).
  let download: Promise<void> | null = null;
  // The probe's once-a-second limit and the probe in flight (D-26).
  let lastProbeAt = Number.NEGATIVE_INFINITY;
  let probing: Promise<void> | null = null;
  // The download's milestones, each said once (§12): its last quarter, and whether it has said
  // unpacking.
  let saidQuarter = 0;
  let saidUnpacking = false;
  // The warm-up in flight (D-16), when this page last finished a device call, and the warm-up whose
  // record still waits for the next triage's first text.
  let warming: Promise<void> | null = null;
  let lastDeviceAt = Number.NEGATIVE_INFINITY;
  let awaitingFirstText: WarmUpRecord | null = null;
  // Text retention (D-13): finalized tickets whose text a job or a surface still needed when this
  // page last asked, asked again after each drain of the job queue, whose claims drop the jobs of
  // finished tickets; and the retention pass in flight, so passes run one at a time.
  const retained = new Set<string>();
  let retiring: Promise<unknown> = Promise.resolve();
  // This page's shown-ticket lock (T-03-48): the ticket it marks, how to let it go, and the last
  // release, which settles once the browser has dropped that lock.
  const shownLocks: ShownLocks | null =
    parts.shownLocks ?? (typeof navigator === 'undefined' ? null : (navigator.locks ?? null));
  let shownId: string | null = null;
  let letGo: (() => void) | null = null;
  let held: Promise<unknown> = Promise.resolve();
  let released: Promise<unknown> = Promise.resolve();

  // Marks the ticket this page shows now, or none, and lets go of the one it showed before.
  function markShown(id: string | null): void {
    if (id === shownId) return;
    letGo?.();
    letGo = null;
    released = held;
    shownId = id;
    if (id === null || shownLocks === null) {
      held = Promise.resolve();
      return;
    }
    const kept = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    held = shownLocks
      .request(SHOWN_LOCK_PREFIX + id, { mode: 'shared' }, () => kept)
      .catch((error: unknown) => report('shown ticket lock', error));
  }

  // The tickets any page of this origin shows right now, once this page's last let-go has landed.
  async function shownTickets(): Promise<Set<string>> {
    if (shownLocks === null) return new Set();
    await released;
    const snapshot = await shownLocks.query();
    return new Set(
      (snapshot.held ?? [])
        .map((lock) => lock.name ?? '')
        .filter((name) => name.startsWith(SHOWN_LOCK_PREFIX))
        .map((name) => name.slice(SHOWN_LOCK_PREFIX.length)),
    );
  }

  function setOnDevice(next: Partial<OnDeviceFacts>): void {
    onDevice.value = { ...onDevice.peek(), ...next };
  }

  // The tickets this page is triaging or finalizing: another page's hint never replaces their live
  // view, and the router keeps their state (evict refuses them too).
  const working = new Map<string, number>();
  // Tickets another page changed while this page was working on them: once the work ends, this
  // router drops its state and the view re-reads the stored ticket, as a hint does at once when this
  // page is idle. A draft keeps a ticket busy for seconds after its triage (plan 03-12).
  const changedMeanwhile = new Set<string>();
  async function busy<T>(id: string, run: () => Promise<T>): Promise<T> {
    working.set(id, (working.get(id) ?? 0) + 1);
    try {
      return await run();
    } finally {
      const left = (working.get(id) ?? 1) - 1;
      if (left > 0) working.set(id, left);
      else {
        working.delete(id);
        if (changedMeanwhile.delete(id)) {
          router.evict(id);
          if (current?.id === id) void rereadCurrent(id);
        }
      }
    }
  }

  // This context's ticket writes, one at a time in the order they were made (research P2): the log
  // keeps the order the router emitted, and a hint goes out only once its write has landed.
  let tail: Promise<unknown> = Promise.resolve();
  function write<T>(step: () => Promise<T>): Promise<T> {
    const run = tail.then(step);
    tail = run.catch(() => {});
    return run;
  }
  // Per ticket, the last write its events caused, append and capture alike: the writer runs in
  // order, so once that one lands, every earlier one for the ticket has too.
  const ticketWrites = new Map<string, Promise<unknown>>();

  // The Changed after review list, re-read after this page's captures and dismissals and after
  // another page's hint; a burst runs at most one read behind the one in flight.
  let reviewsRunning = false;
  let reviewsAgain = false;
  async function refreshReviews(): Promise<void> {
    if (reviewsRunning) {
      reviewsAgain = true;
      return;
    }
    reviewsRunning = true;
    do {
      reviewsAgain = false;
      try {
        reviewItems.value = await loadReviewItems(parts.db);
      } catch (error) {
        report('review items read', error);
      }
    } while (reviewsAgain);
    reviewsRunning = false;
  }

  // Recent (W16), re-read after this page's writes and after another page's hints; a burst of
  // changes runs at most one read behind the one in flight.
  let recentRunning = false;
  let recentAgain = false;
  async function refreshRecent(): Promise<void> {
    if (recentRunning) {
      recentAgain = true;
      return;
    }
    recentRunning = true;
    do {
      recentAgain = false;
      try {
        // This page's own writes land first, so a row never shows less than this page showed.
        await tail;
        const id = current?.id ?? null;
        const rows = await tickets.recent(RECENT_LIMIT, id === null ? [] : [id]);
        recent.value = recentRows(
          rows.map((row) => ({ view: restoredView(row, working.has(row.id)), purged: row.purged })),
          current?.id ?? null,
        );
      } catch (error) {
        report('recent tickets read', error);
      }
    } while (recentAgain);
    recentRunning = false;
  }

  // Another page changed this surface's current ticket: show it as stored now, once this page's own
  // writes have landed. Per ticket, a burst runs at most one read behind the one in flight.
  const rereads = new Map<string, boolean>();
  async function rereadCurrent(id: string): Promise<void> {
    if (rereads.has(id)) {
      rereads.set(id, true);
      return;
    }
    do {
      rereads.set(id, false);
      try {
        await tail;
        const row = await tickets.ticket(id);
        if (row !== undefined && current?.id === id && !working.has(id)) show(row);
      } catch (error) {
        report('ticket read', error);
      }
    } while (rereads.get(id) === true);
    rereads.delete(id);
  }

  // BroadcastChannel never delivers to its sender, so this context updates itself directly.
  function post(message: HintMessage): void {
    try {
      channel.postMessage(message);
    } catch (error) {
      report('cross-context hint', error);
    }
  }

  // An input for one ticket changes the view only while that ticket is the current one.
  function dispatch(ticketId: string, input: ViewInput): void {
    const shown = view.value;
    if (shown !== null && shown.ticketId === ticketId) view.value = reduce(shown, input);
  }

  async function readLedger(ticketId: string): Promise<void> {
    try {
      const entries = await tickets.sends(ticketId);
      // The ledger only grows, so a read that settles late with fewer entries is stale.
      if (entries.length < (view.value?.ledger.length ?? 0)) return;
      dispatch(ticketId, { kind: 'ledger', entries });
    } catch (error) {
      report('send ledger read', error);
    }
  }

  // A streaming draft's pieces are written together (plan 03-13): a piece waits up to
  // DELTA_WINDOW_MS for the ones after it, so a draft costs about four writes a second. Any other
  // event of the ticket, the window's end, or a wait for the ticket's writes writes what has
  // gathered first, so the log keeps the router's order.
  const heldDeltas = new Map<
    string,
    { event: TicketEvent; timer: ReturnType<typeof setTimeout> }
  >();
  function holdDelta(event: TicketEvent & { type: 'draft.delta' }): void {
    const held = heldDeltas.get(event.ticketId);
    if (held?.event.type === 'draft.delta') {
      held.event = { ...held.event, text: held.event.text + event.text };
      return;
    }
    const timer = setTimeout(() => releaseDelta(event.ticketId), DELTA_WINDOW_MS);
    heldDeltas.set(event.ticketId, { event, timer });
  }
  function releaseDelta(ticketId: string): void {
    const held = heldDeltas.get(ticketId);
    if (held === undefined) return;
    heldDeltas.delete(ticketId);
    clearTimeout(held.timer);
    store(held.event);
  }

  function persist(event: TicketEvent): void {
    if (event.type === 'draft.delta') {
      holdDelta(event);
      return;
    }
    releaseDelta(event.ticketId);
    store(event);
  }

  // Every event joins its ticket's persisted log (D-13); the view takes it at once, and a reopened
  // page rebuilds the same view from the log. A check result that came back changed becomes a
  // Changed after review item once its append lands, built from the stored event's own ticket
  // whatever ticket is on screen (WORK-09, D-24).
  function store(event: TicketEvent): void {
    const changed = event.type === 'check.done' && event.result === 'changed';
    const done = write(async () => {
      const stored = await tickets.appendEvent(event.ticketId, event);
      if (!changed) return { stored, item: null };
      try {
        return { stored, item: await captureReviewItem(parts.db, stored) };
      } catch (error) {
        report('review item save', error);
        return { stored, item: null };
      }
    });
    ticketWrites.set(event.ticketId, done);
    done.then(
      ({ stored, item }) => {
        post({ type: 'ticket-changed', id: event.ticketId });
        const committed: CommittedEvent = {
          ticketId: stored.ticketId,
          seq: stored.seq,
          type: stored.type,
        };
        for (const listener of committedListeners) {
          try {
            listener(committed);
          } catch (error) {
            report('commit listener', error);
          }
        }
        // The current ticket is never in Recent; any other one may have changed its row.
        if (event.ticketId !== current?.id) void refreshRecent();
        if (item !== null) {
          void refreshReviews();
          post({ type: 'reviews-changed' });
          say(arrivalMessage(item));
        }
      },
      (error: unknown) => report('ticket event save', error),
    );
  }

  function sink(event: TicketEvent): void {
    dispatch(event.ticketId, event);
    persist(event);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        report('event listener', error);
      }
    }
    if (event.type === 'bank.changed') {
      void bankIndex.apply(event.exampleTicketId).catch((error) => report('bank index', error));
      // The example bank is shared: other pages re-read this entry into their own index.
      post({ type: 'bank-changed', ticketId: event.exampleTicketId });
    }
    // "Where the text went" reads the write-ahead ledger, never the route (D-21).
    if (event.type.startsWith('cloud.')) void readLedger(event.ticketId);
    // A job this page just queued is in IndexedDB already: run it now if it can run.
    if (event.type === 'check.queued') runner?.wake();
    if (event.type === 'device.done') {
      deviceCallDone(event.firstTextMs);
      saveCategoryTime(event.categoryMs);
    }
    // A new draft replaces the one the agent was editing (W11).
    if (event.type === 'draft.started') dropEdit(event.ticketId);
    // The draft follows the current ticket's answer (D-09). It starts once the router's own
    // bookkeeping for the answer is done: the answer's emit is still on the stack here.
    if (event.type === 'answer' && event.answer !== null && event.ticketId === current?.id) {
      const id = event.ticketId;
      queueMicrotask(() => void startDraft(id, 'auto'));
    }
  }

  // One draft call for a ticket, as this page's own work on it (a hint never replaces its view
  // meanwhile). A draft that held the device lane may have kept device jobs waiting.
  function startDraft(ticketId: string, reason: DraftReason): Promise<void> {
    return busy(ticketId, () => router.draft(ticketId, { reason }, sink))
      .catch((error: unknown) => {
        report('draft', error);
        dispatch(ticketId, { kind: 'failed', where: 'draft', name: errorCode(error) });
      })
      .finally(() => runner?.afterForeground());
  }

  // The agent's draft edits (D-02): the latest one waits DRAFT_EDIT_DEBOUNCE_MS for the next, then
  // joins the ticket's row behind this page's other writes, so a reopened panel shows it. A new
  // current ticket writes it at once; a new draft drops it, since it was made on the draft that
  // went. A write that fails names its ticket until a later one lands (E11).
  const draftEditFailed = signal<string | null>(null);
  let pendingEdit: {
    id: string;
    text: string | null;
    at: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  function saveEdit(): void {
    const edit = pendingEdit;
    if (edit === null) return;
    pendingEdit = null;
    clearTimeout(edit.timer);
    write(() => tickets.saveDraftEdit(edit.id, edit.text, edit.at)).then(
      () => {
        if (draftEditFailed.peek() === edit.id) draftEditFailed.value = null;
        post({ type: 'ticket-changed', id: edit.id });
      },
      (error: unknown) => {
        report('draft edit save', error);
        draftEditFailed.value = edit.id;
      },
    );
  }
  function editDraft(text: string | null): void {
    const ticket = current;
    if (ticket === null) return;
    if (pendingEdit !== null && pendingEdit.id !== ticket.id) saveEdit();
    if (pendingEdit !== null) clearTimeout(pendingEdit.timer);
    pendingEdit = {
      id: ticket.id,
      text,
      at: parts.clock.now(),
      timer: setTimeout(saveEdit, DRAFT_EDIT_DEBOUNCE_MS),
    };
  }
  function dropEdit(ticketId: string): void {
    if (pendingEdit?.id !== ticketId) return;
    clearTimeout(pendingEdit.timer);
    pendingEdit = null;
  }

  // After the clipboard took the draft (D-19, D-11): every Copy is kept on the view with its time;
  // one at or after the dwell finalizes with the strongest reason so far; then the draft outcome,
  // which the router counts only when D-11 lets it.
  async function afterCopy(ticketId: string, text: string, at: number): Promise<void> {
    const shown = view.value;
    const decision =
      shown !== null && shown.ticketId === ticketId ? copyDecision(shown, at, MIN_DWELL_MS) : null;
    const counted = decision !== null;
    dispatch(ticketId, { kind: 'copy', at, counted });
    // The team metrics' draft numbers (plan 04-01, D-24): how much the agent changed the draft shown
    // before copying it, and who drafted it. Numbers only: the purge never has to reach them.
    const draft = shown !== null && shown.ticketId === ticketId ? shown.draft : null;
    const numbers =
      draft?.done === true
        ? { editRatio: wordEditRatio(draft.text, text), tier: draft.tier }
        : { tier: draft?.tier ?? null };
    // Every Copy joins the ticket's row before the Copy resolves (plan 03-13): Changed after review
    // reads whether the draft was copied from there, whichever page or ticket is on screen when a
    // check comes back (D-24, WORK-09).
    try {
      await write(() => tickets.recordCopy(ticketId, { at, counted, ...numbers }));
      post({ type: 'ticket-changed', id: ticketId });
    } catch (error) {
      report('copy save', error);
    }
    if (decision !== null) await finalizeTicket(ticketId, decision);
    try {
      await busy(ticketId, () =>
        router.draftOutcome(ticketId, { action: 'copied', finalText: text, at }, sink),
      );
    } catch (error) {
      report('draft outcome', error);
    }
  }

  // A review of a ticket: the router's finalize, its failure on the view, then text retention.
  // Resolves whether the router recorded it: its finalized event reached this page.
  async function finalizeTicket(ticketId: string, decision: FinalizeDecision): Promise<boolean> {
    let recorded = false;
    const heard = (event: TicketEvent) => {
      if (event.ticketId === ticketId && event.type === 'finalized') recorded = true;
    };
    listeners.add(heard);
    try {
      // A ticket another page triaged comes back from its snapshot inside the router (D-13).
      await busy(ticketId, () => router.finalize(ticketId, decision, sink));
    } catch (error) {
      report('finalize', error);
      dispatch(ticketId, { kind: 'failed', where: 'finalize', name: errorCode(error) });
    } finally {
      listeners.delete(heard);
    }
    // Reviewed: its text goes once no job needs it and no surface shows it (D-13), so while it
    // is current here it stays, and goes when the agent moves on.
    void retire([ticketId]);
    return recorded;
  }

  async function saveWarmUp(record: WarmUpRecord): Promise<void> {
    try {
      await parts.db.put('meta', { key: WARMUP_KEY, value: record });
    } catch (error) {
      report('warm-up save', error);
    }
  }

  // The live time to category (the user's decision of 2026-11-22): each on-device call that
  // completed its category adds its time to meta latency:category, numbers only, for Settings and
  // the README.
  function saveCategoryTime(categoryMs: number | null): void {
    if (categoryMs === null) return;
    void recordCategoryLatency(parts.db, categoryMs).catch((error: unknown) =>
      report('category time save', error),
    );
  }

  // A device call finished in this page: the model is loaded now. The first one after a warm-up
  // completes the warm-up's record with its first text, the warm figure (D-16).
  function deviceCallDone(firstTextMs: number | null): void {
    lastDeviceAt = parts.clock.now();
    const record = awaitingFirstText;
    if (record === null || firstTextMs === null || !Number.isFinite(firstTextMs)) return;
    awaitingFirstText = null;
    void saveWarmUp({ ...record, warmFirstTextMs: firstTextMs });
  }

  // The warm-up (D-16, ROUTE-09): when Nano is available and the adapter can warm, one tiny call in
  // the device lane's background class, shown as "Warming up on-device AI…" until it settles, so
  // the cold call lands before the agent's first ticket. The router skips it while the lane is
  // busy, and the adapter while another context holds Nano; then nothing is recorded.
  function warmUp(): Promise<void> {
    if (warming !== null) return warming;
    if (parts.adapter.warm === undefined || availability.peek() !== 'available') {
      return Promise.resolve();
    }
    setOnDevice({ warming: true });
    const run = (async () => {
      let result: { latencyMs: number } | null = null;
      try {
        result = await router.warm();
      } finally {
        setOnDevice({ warming: false });
      }
      if (result === null) return;
      const at = parts.clock.now();
      lastDeviceAt = at;
      const record: WarmUpRecord = { coldMs: result.latencyMs, warmFirstTextMs: null, at };
      awaitingFirstText = record;
      await saveWarmUp(record);
    })()
      .catch((error: unknown) => report('on-device warm-up', error))
      .finally(() => {
        warming = null;
      });
    warming = run;
    return run;
  }

  async function triageCurrent(ticket: CurrentTicket): Promise<void> {
    try {
      const snapshot = await trust.snapshot('triage', parts.versionKeys.triage);
      dispatch(ticket.id, { kind: 'trust-at-routing', snapshot });
    } catch (error) {
      report('trust read', error);
    }
    try {
      await busy(ticket.id, () =>
        router.triage(
          {
            ticketId: ticket.id,
            text: ticket.text,
            localOnly: ticket.localOnly,
            online: parts.online(),
          },
          sink,
        ),
      );
    } catch (error) {
      // The router awaits IndexedDB reads before any route label (WR-03's limit). A rejected triage
      // emits nothing more, so the view leaves its streaming state instead of waiting forever.
      report('triage', error);
      dispatch(ticket.id, { kind: 'failed', where: 'triage', name: errorCode(error) });
    }
    // The foreground device call is over: background work may have been waiting for the lane.
    runner?.afterForeground();
  }

  // Text retention (D-13; research P2): asks the store to remove these tickets' text, behind this
  // page's own writes, then keeps the store at its cap, and resolves with the tickets that lost
  // their text. The store refuses a ticket that is open, has a jobs row or is current on any
  // surface; a finalized one refused is asked again later. A ticket that lost its text is dropped
  // from this router, so it keeps no copy of the text to send or save, and the other pages hear of
  // it. One this page is still working on (its draft streaming, Nano's practice sample) is dropped
  // once that work ends (code review CR-02); meanwhile the store takes no text back into its row.
  function retire(ids: Iterable<string>): Promise<string[]> {
    const batch = [...new Set(ids)];
    const run = retiring.then(async () => {
      const gone: string[] = [];
      for (const id of batch) {
        try {
          const shown = await shownTickets();
          if (await write(() => tickets.purge(id, shown))) {
            retained.delete(id);
            gone.push(id);
          } else if (await stillHeld(id)) {
            retained.add(id);
          } else {
            retained.delete(id);
          }
        } catch (error) {
          report('ticket text purge', error);
        }
      }
      let evicted: string[] = [];
      try {
        const shown = await shownTickets();
        evicted = await write(() => tickets.enforceCap(TICKET_CAP, shown));
      } catch (error) {
        report('ticket cap', error);
      }
      for (const id of [...gone, ...evicted]) {
        retained.delete(id);
        if (!router.evict(id) && working.has(id)) changedMeanwhile.add(id);
        post({ type: 'ticket-changed', id });
      }
      if (gone.length > 0 || evicted.length > 0) void refreshRecent();
      return gone;
    });
    retiring = run.catch(() => {});
    return run;
  }

  // A finalized ticket that still keeps its text: something needed it when the store was asked.
  async function stillHeld(id: string): Promise<boolean> {
    const row = await tickets.ticket(id);
    return row !== undefined && row.state === 'finalized' && !row.purged;
  }

  // Makes a stored ticket the current one and shows it as it was shown.
  function show(row: TicketRow): void {
    const restored = restoredView(row, working.has(row.id));
    current = { id: row.id, text: row.text, localOnly: restored.localOnly };
    markShown(row.id);
    view.value = restored;
  }

  // Another page's hints: a type and an ID, so this page re-reads what changed (research P2).
  channel.addEventListener('message', (event) => {
    const hint = parseHint(event.data);
    switch (hint?.type) {
      case 'ticket-changed':
        // What this router held for the ticket is stale now, unless it is working on it here; then
        // it is dropped once that work ends.
        if (working.has(hint.id)) changedMeanwhile.add(hint.id);
        router.evict(hint.id);
        void refreshRecent();
        if (current?.id === hint.id) void rereadCurrent(hint.id);
        break;
      case 'bank-changed':
        void bankIndex.apply(hint.ticketId).catch((error) => report('bank index', error));
        break;
      case 'bank-cleared':
        void bankIndex.rebuild().catch((error) => report('bank index', error));
        break;
      case 'jobs-changed':
        // Another page queued or finished work: what is due now may be this page's to run.
        runner?.wake();
        break;
      case 'reviews-changed':
        void refreshReviews();
        break;
      case 'download-changed':
        // Another context's download started or settled: its record is read whatever the probe's
        // once-a-second limit, and the probe follows if it may.
        void readOwner();
        void probe();
        break;
      default:
        break;
    }
  });

  // On open, this surface's current ticket comes back from IndexedDB (WORK-11, D-02).
  try {
    const id = await tickets.current(surface);
    const row = id === null ? undefined : await tickets.ticket(id);
    if (row !== undefined) show(row);
    else if (id !== null) await tickets.setCurrent(surface, null);
  } catch (error) {
    report('current ticket read', error);
  }
  void refreshRecent();
  // The list is there when the page is: items outlive the tab that captured them.
  await refreshReviews();
  // At boot, every finalized ticket whose text nothing needs anymore loses it (D-13).
  void tickets.retained().then(
    (ids) => retire(ids),
    (error: unknown) => report('retained tickets read', error),
  );

  function eventsSettled(ticketId?: string): Promise<void> {
    // A draft piece still gathering is a write already made: it goes now.
    if (ticketId === undefined) for (const id of [...heldDeltas.keys()]) releaseDelta(id);
    else releaseDelta(ticketId);
    const pending = ticketId === undefined ? tail : ticketWrites.get(ticketId);
    return (pending ?? Promise.resolve()).then(
      () => undefined,
      () => undefined,
    );
  }

  runner = startJobRunner({
    queue: jobs,
    router,
    sink,
    isOnline: parts.online,
    isVisible: parts.isVisible ?? pageVisible,
    locks: parts.locks ?? navigator.locks,
    clock: parts.clock,
    // A job's row keeps its ticket's text from the purge until its writes have landed (D-13).
    settled: (ticketId) => eventsSettled(ticketId),
    committed: () => post({ type: 'jobs-changed' }),
    // After each commit the job's ticket may lose its text; after each drain, so may the tickets
    // this page saw held back by a job the claims have dropped since.
    tickets: { purge: async (id) => (await retire([id])).includes(id) },
    drained: () => {
      if (retained.size > 0) void retire(retained);
    },
    report,
  });

  // availability() with the triage create options (D-26); a probe that fails reads unavailable.
  // The first one that reads available is kept, so a later downloadable reads as removed (O9).
  async function readAvailability(): Promise<void> {
    try {
      availability.value = await parts.adapter.availability();
    } catch (error) {
      report('on-device availability', error);
      availability.value = 'unavailable';
    }
    if (availability.peek() === 'available' && !onDevice.peek().wasAvailable) {
      setOnDevice({ wasAvailable: true });
      writePref(parts.db, WAS_AVAILABLE, true).catch((error: unknown) =>
        report('on-device history save', error),
      );
    }
  }

  // What another context recorded about its download (D-27).
  async function readOwner(): Promise<void> {
    try {
      setOnDevice({ owner: parseOwner((await parts.db.get('meta', DOWNLOAD_OWNER_KEY))?.value) });
    } catch (error) {
      report('download owner read', error);
    }
  }

  // A probe on boot, on each new ticket and when the page becomes visible again, never more than
  // once a second (D-26). `force` is for the probe that ends a download, which must see the model
  // arrive: it follows one already running instead of sharing its answer.
  function probe(force = false): Promise<void> {
    const now = parts.clock.now();
    if (!force && (probing !== null || now - lastProbeAt < PROBE_GAP_MS)) {
      return probing ?? Promise.resolve();
    }
    lastProbeAt = now;
    const run = (probing ?? Promise.resolve())
      .then(() => Promise.all([readAvailability(), readOwner()]))
      .then(() => undefined);
    probing = run;
    void run.finally(() => {
      if (probing === run) probing = null;
    });
    return run;
  }

  // The monitor's progress, 0 to 1, as Chrome reports it; it never moves back.
  function onProgress(loaded: number): void {
    const previous = onDevice.peek().progress;
    const progress = previous === null ? loaded : Math.max(previous, loaded);
    setOnDevice({ progress });
    const quarter = quarterReached(progress);
    if (quarter !== 0 && quarter > saidQuarter) {
      saidQuarter = quarter;
      say(downloadAnnouncement(quarter));
    }
    if (progress >= 1 && !saidUnpacking) {
      saidUnpacking = true;
      say(downloadAnnouncement('unpacking'));
    }
  }

  // Other contexts read the record to show the download as under way (O7), and the hint tells them
  // to. Best effort: without it they still see Chrome's own 'downloading'.
  async function recordOwner(owner: DownloadOwner): Promise<void> {
    try {
      await parts.db.put('meta', { key: DOWNLOAD_OWNER_KEY, value: owner });
      setOnDevice({ owner });
      post({ type: 'download-changed' });
    } catch (error) {
      report('download owner save', error);
    }
  }

  // Once this page's download settles, its record goes, unless a later download replaced it.
  async function clearOwner(owner: DownloadOwner): Promise<void> {
    try {
      const stored = parseOwner((await parts.db.get('meta', DOWNLOAD_OWNER_KEY))?.value);
      if (stored?.at === owner.at && stored.surface === owner.surface) {
        await parts.db.delete('meta', DOWNLOAD_OWNER_KEY);
      }
      setOnDevice({ owner: null });
      post({ type: 'download-changed' });
    } catch (error) {
      report('download owner clear', error);
    }
  }

  // The download has settled: Chrome says whether the model is here now. Available is O11 for its
  // 6 s; anything else, a rejection included, is a stopped download (O10), unless Chrome still
  // reads 'downloading' (O7).
  async function settleDownload(failure: unknown): Promise<void> {
    if (failure !== undefined) report('on-device download', failure);
    await probe(true);
    if (availability.peek() !== 'available') {
      setOnDevice({ startedHere: false, progress: null, error: true });
      say('The download stopped.');
      return;
    }
    const doneAt = parts.clock.now();
    setOnDevice({ startedHere: false, progress: null, error: false, doneAt });
    say(downloadAnnouncement('ready'));
    void parts.clock.sleep(DONE_SHOWS_MS).then(() => {
      if (onDevice.peek().doneAt === doneAt) setOnDevice({ doneAt: null });
    });
  }

  function enableOnDevice(): Promise<void> {
    if (download !== null) return download;
    saidQuarter = 0;
    saidUnpacking = false;
    // Before any await, inside the click: Chrome starts a download from create() only during the
    // user's gesture, and the SDK's call is what reaches create() (D-27).
    const started =
      parts.adapter.initializeDeviceModel?.(onProgress) ??
      Promise.reject(new Error('This adapter has no on-device download'));
    const owner: DownloadOwner = { surface, at: parts.clock.now() };
    setOnDevice({ startedHere: true, error: false, doneAt: null });
    say(downloadAnnouncement('start'));
    void recordOwner(owner);
    const running = started
      .then(
        () => settleDownload(undefined),
        (error: unknown) => settleDownload(error),
      )
      .finally(() => {
        download = null;
        void clearOwner(owner);
      });
    download = running;
    return running;
  }

  // A page that becomes visible again may be on a device whose model changed meanwhile, and after
  // a long idle Chrome may have unloaded the model: then it is warmed again (D-16).
  const visibility = parts.visibility ?? (typeof document === 'undefined' ? undefined : document);
  visibility?.addEventListener('visibilitychange', () => {
    if (!(parts.isVisible ?? pageVisible)()) return;
    void probe().then(() => {
      if (parts.clock.now() - lastDeviceAt >= REWARM_IDLE_MS) void warmUp();
    });
  });

  // What this device kept, read before the page can show a card, so a hidden offer never shows for
  // a moment; then the boot probe.
  try {
    const [hidden, was] = await Promise.all([
      readPref(parts.db, PREF_HIDE_CONSENT),
      readPref(parts.db, WAS_AVAILABLE),
    ]);
    setOnDevice({ hiddenInWorkspace: hidden, wasAvailable: was });
  } catch (error) {
    report('on-device facts read', error);
  }
  // The boot probe, then the warm-up on open when it reads available (D-16).
  void probe().then(() => warmUp());

  return {
    view,
    availability,
    probeAvailability: () => probe(),
    adapter: parts.adapter,
    onDevice,
    enableOnDevice,
    async keepUsingCloud() {
      setOnDevice({ hiddenInWorkspace: true });
      try {
        await writePref(parts.db, PREF_HIDE_CONSENT, true);
      } catch (error) {
        report('consent preference save', error);
      }
    },
    async startTicket(input) {
      // Every ticket re-reads what this browser can do now (D-26).
      void probe();
      saveEdit();
      const previous = current?.id ?? null;
      const ticket: CurrentTicket = {
        id: crypto.randomUUID(),
        text: input.text,
        localOnly: input.localOnly,
      };
      const createdAt = parts.clock.now();
      current = ticket;
      markShown(ticket.id);
      view.value = initView({ ...ticket, source: input.source, createdAt });
      try {
        // The row exists before the router writes its first send or snapshot to it.
        await write(() =>
          tickets.createTicket({
            id: ticket.id,
            text: input.text,
            source: input.source,
            createdAt,
          }),
        );
        await write(() => tickets.setCurrent(surface, ticket.id));
      } catch (error) {
        report('ticket save', error);
        dispatch(ticket.id, { kind: 'failed', where: 'ticket save', name: errorCode(error) });
        return ticket.id;
      }
      // The ticket that was current may lose its text now that no surface shows it (D-13).
      if (previous !== null) void retire([previous]);
      post({ type: 'ticket-changed', id: ticket.id });
      // The ticket that was current joins Recent.
      void refreshRecent();
      await triageCurrent(ticket);
      return ticket.id;
    },
    async retriage() {
      const ticket = current;
      if (ticket === null) return;
      // Local only is sticky: once on for this ticket, a new revision keeps it.
      const localOnly = ticket.localOnly || view.value?.localOnly === true;
      current = { ...ticket, localOnly };
      await triageCurrent(current);
    },
    async finalize(decision) {
      const ticket = current;
      if (ticket === null) return false;
      return finalizeTicket(ticket.id, decision);
    },
    newTicket() {
      saveEdit();
      const previous = current?.id ?? null;
      current = null;
      markShown(null);
      view.value = null;
      write(() => tickets.setCurrent(surface, null)).catch((error: unknown) =>
        report('current ticket save', error),
      );
      // The ticket that was current may lose its text now (D-13); it runs behind the write above.
      if (previous !== null) void retire([previous]);
      void refreshRecent();
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onCommitted(listener) {
      committedListeners.add(listener);
      return () => {
        committedListeners.delete(listener);
      };
    },
    stores: { examples, trust, tickets },
    bankIndex,
    router,
    policy: parts.policy,
    versionKeys: parts.versionKeys,
    versionParts: parts.versionParts,
    clock: parts.clock,
    db: parts.db,
    adapterKind: parts.adapterKind,
    surface,
    channel: { post },
    recent,
    async openTicket(id) {
      saveEdit();
      const previous = current?.id ?? null;
      try {
        // Everything this page wrote is in the log first, so the opened view misses nothing.
        await tail;
        const row = await tickets.ticket(id);
        if (row !== undefined) {
          show(row);
          await write(() => tickets.setCurrent(surface, id));
          // The ticket it replaced may lose its text now (D-13).
          if (previous !== null && previous !== id) void retire([previous]);
        }
      } catch (error) {
        report('ticket open', error);
      }
      void refreshRecent();
    },
    eventsSettled,
    jobs,
    runner,
    reviewItems,
    async dismissReview(key) {
      try {
        await dismissReviewItem(parts.db, key);
      } catch (error) {
        report('dismiss review item', error);
        return false;
      }
      reviewItems.value = reviewItems.value.filter((item) => reviewKey(item) !== key);
      post({ type: 'reviews-changed' });
      void refreshReviews();
      return true;
    },
    copyDraft(text) {
      const ticket = current;
      const at = parts.clock.now();
      // Before any await: Chrome lets a page write the clipboard only within the agent's click.
      let wrote: Promise<void>;
      try {
        wrote = (parts.clipboard ?? navigator.clipboard).writeText(text);
      } catch (error) {
        wrote = Promise.reject(error);
      }
      return wrote.then(
        async () => {
          if (ticket !== null) await afterCopy(ticket.id, text, at);
          return true;
        },
        (error: unknown) => {
          report('clipboard write', error);
          return false;
        },
      );
    },
    async regenerateDraft() {
      if (current !== null) await startDraft(current.id, 'regenerate');
    },
    async retryDraft() {
      if (current !== null) await startDraft(current.id, 'retry');
    },
    editDraft,
    draftEditFailed,
    async copiedByHand(text) {
      // The browser already put the selection on the clipboard: it counts as Copy (W11).
      if (current !== null) await afterCopy(current.id, text, parts.clock.now());
    },
    async makeLocalOnly() {
      const ticket = current;
      if (ticket === null || ticket.localOnly || view.value?.localOnly === true) return;
      const at = parts.clock.now();
      current = { ...ticket, localOnly: true };
      dispatch(ticket.id, { kind: 'local-only-on', at });
      // The router first: from this moment no permit is minted for the ticket in this page, and
      // its snapshot tells every other page (D-23).
      try {
        await busy(ticket.id, () => router.makeLocalOnly(ticket.id, sink));
      } catch (error) {
        report('local only', error);
      }
      try {
        await write(() => tickets.setLocalOnlySince(ticket.id, at));
      } catch (error) {
        report('local only save', error);
      }
      // Its queued checks will never run: they go now, so no page counts them as waiting.
      try {
        if ((await jobs.cancelQueued(ticket.id)) > 0) post({ type: 'jobs-changed' });
      } catch (error) {
        report('queued checks cancel', error);
      }
      post({ type: 'ticket-changed', id: ticket.id });
    },
  };
}

// A page claims background work only while someone can see it (D-14).
function pageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}
