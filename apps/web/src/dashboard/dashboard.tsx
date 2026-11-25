// The dashboard (/app/dashboard; 04-UI-SPEC §11, §7.3): a dated record of the team's reviewed tickets,
// from the team's hourly counter documents only, never ticket text (D-36, AF-11: team totals, never
// a number per person). It boots the page's runtime and shell as Settings does, starts the team plane
// (the anonymous sandbox, D-01) and the metrics, asks the flusher for a pass on open, and listens to
// the range's `hours` and `hourDetail` documents only while it is open. The page head (D1) holds the
// team line, the range (?range=30), the status, the population and this device's pending counts;
// then D2's notices; then the open entry for the range: the count record (D3), the timeline (D4), by
// task (D5) and the tiles (D6); in the right rail, by day (D7) and the team policy card (D8, plan
// 04-04). Every D9 state has its form: skeletons while loading, the empty card, nothing while no
// count can load (E21, or offline with nothing loaded), and the last render held under E13 or E14. A
// range switch holds the last render at half opacity until the new range's documents arrive; the
// polite region says the range's summary once, on the first data and on each range change, never on
// a live update (§16). Every member sees the same team totals; only D8 differs by role (AF-11).
// Numbers come from aggregate.ts, days from days.ts, words from dashboard-text.ts.
import type { HourDoc } from '@ratchet/router';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { StorageUnavailable, startWorkspace } from '../app/live-root.ts';
import { pageShell, updateOpened } from '../app/page-shell.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { readShell } from '../app/shell-state.ts';
import { dismissTrustNotice, NOTICE_PREFIX, trustNotices } from '../app/trust-notices.ts';
import { type MetricsHandle, type MetricsPending, startMetrics } from '../metrics/metrics-root.ts';
import { type DocEntry, PortError } from '../platform/data-port.ts';
import { errorCode, reportFailure } from '../platform/errors.ts';
import { hasJudgeToken } from '../platform/judge-token.ts';
import { bundledPolicy } from '../platform/policy-source.ts';
import { swUpdate } from '../platform/sw-update.ts';
import { startTeamPlane, type TeamPlane } from '../team/team-plane.ts';
import { SegmentedControl } from '../ui/segmented-control.tsx';
import { announce } from '../workspace/live-regions.tsx';
import { NoticeStack } from '../workspace/notice-stack.tsx';
import { type Notice, type NoticeId, shellNotices } from '../workspace/notices.ts';
import { SAMPLES } from '../workspace/samples.ts';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { type StripSurface, stripItems } from '../workspace/strip-items.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import { TestAdapterBand } from '../workspace/test-band.tsx';
import { CountRecord } from './count-record.tsx';
import {
  CREATE_OR_JOIN,
  DASHBOARD_TITLE,
  type DashboardStatus,
  dashboardAnnouncement,
  EMPTY_BODY,
  EMPTY_SANDBOX,
  emptyTitle,
  OPEN_WORKSPACE,
  POPULATION_LINE,
  pendingLine,
  RANGE_LEGEND,
  RANGE_OPTIONS,
  REVIEWED_HELP,
  statusLine,
  TRY_SAMPLE,
  teamLine,
  timelineSummary,
} from './dashboard-text.ts';
import { DayLog, DayLogSkeleton } from './day-log.tsx';
import {
  calendarDay,
  dayLogRows,
  daySpan,
  hourLabel,
  localDays,
  type RangeLength,
  type RangeView,
  rangeStartKey,
  rangeView,
  shortDate,
} from './days.ts';
import { ForestSkeleton, ForestTable } from './forest-table.tsx';
import { PolicyCard } from './policy-card.tsx';
import { Tiles, TilesSkeleton } from './tiles.tsx';
import { Timeline, TimelineSkeleton } from './timeline.tsx';
import type { TimelineDay } from './timeline-geometry.ts';
import './charts.css';
import './dashboard.css';

type Boot =
  | { kind: 'starting' }
  | { kind: 'ready'; runtime: WorkspaceRuntime; plane: TeamPlane; metrics: MetricsHandle }
  | { kind: 'failed'; storage: boolean };

// The last complete snapshot of a range: both document kinds, for one team and one range, and when
// it was read.
type Snapshot = {
  teamId: string;
  range: RangeLength;
  hours: readonly HourDoc[];
  details: readonly HourDoc[];
  at: number;
};

// ?range=30 picks the last 30 days; anything else, the default 7 (UI-SPEC §7.1).
export function rangeFrom(search: string): RangeLength {
  return new URLSearchParams(search).get('range') === '30' ? 30 : 7;
}

// The range into the URL, keeping the rest (the panel hint), without a navigation.
function keepRange(range: RangeLength): void {
  const url = new URL(location.href);
  if (range === 30) url.searchParams.set('range', '30');
  else url.searchParams.delete('range');
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

const withSurface = (path: string, surface: StripSurface) =>
  surface === 'panel' ? `${path}${path.includes('?') ? '&' : '?'}surface=panel` : path;

// The dropped-row count (E20) this device has already shown on a Dashboard, so the notice shows once.
const DROPPED_SEEN_KEY = 'dashboard:dropped-seen';

const NOTHING_PENDING: MetricsPending = {
  reviewed: 0,
  onlyLaterUpdates: false,
  oldestAt: null,
  dropped: 0,
};

export function Dashboard() {
  const [boot, setBoot] = useState<Boot>({ kind: 'starting' });
  const [range, setRange] = useState<RangeLength>(() => rangeFrom(location.search));
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  // The page's own read of the team's counts failed: out of reach (E13) or refused (E15).
  const [readFailed, setReadFailed] = useState<'unreachable' | 'denied' | null>(null);
  const [panelHint] = useState(
    () => new URLSearchParams(location.search).get('surface') === 'panel',
  );
  const title = useRef<HTMLHeadingElement>(null);
  const announced = useRef<string | null>(null);
  // E13's "Try again" asks the listeners for a fresh start.
  const [attempt, setAttempt] = useState(0);
  // "{n} more notices" asked to show every re-proving notice (W18).
  const [allReproving, setAllReproving] = useState(false);
  const [judgeToken] = useState(() => hasJudgeToken());
  const [focusRequest, setFocusRequest] = useState<{ id: NoticeId } | null>(null);
  // E20: the dropped count already shown, from meta, and whether this view shows the notice.
  const [droppedSeen, setDroppedSeen] = useState<number | null>(null);
  const [droppedShown, setDroppedShown] = useState(false);

  // After an in-app navigation, the page's h1 takes focus (UI-SPEC §7.2). Settings' "Change team
  // policy" names #team-policy: the browser's own jump ran before this page drew the card, so the
  // page scrolls to it (UI-SPEC §7.1).
  useEffect(() => {
    if (document.documentElement.dataset.navigated === 'true') title.current?.focus();
    if (location.hash === '#team-policy') document.getElementById('team-policy')?.scrollIntoView();
  }, []);

  useEffect(() => {
    let live = true;
    startWorkspace().then(
      (runtime) => {
        if (!live) return;
        pageShell.attach(runtime);
        const plane = startTeamPlane({ db: runtime.db });
        pageShell.attachTeam(plane);
        const metrics = startMetrics({ db: runtime.db, plane });
        // Opening the dashboard asks for a pass, within the flusher's 30 s limit (UI-SPEC D1).
        metrics.requestFlush();
        setBoot({ kind: 'ready', runtime, plane, metrics });
        void runtime.probeAvailability();
      },
      (error: unknown) => {
        console.error(`Ratchet: the dashboard failed to start (${errorCode(error)})`);
        if (live) setBoot({ kind: 'failed', storage: error instanceof StorageUnavailable });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const plane = boot.kind === 'ready' ? boot.plane : null;
  const runtime = boot.kind === 'ready' ? boot.runtime : null;
  const session = plane?.session.value ?? null;
  const team = plane?.current.value ?? null;
  const teamId = team?.teamId ?? null;
  const pending = boot.kind === 'ready' ? boot.metrics.pending.value : NOTHING_PENDING;

  // A real team's members, for the team line (D1); the sandbox has only its own user.
  const realTeam = team !== null && !team.sandbox;
  useEffect(() => (realTeam ? plane?.watchTeam() : undefined), [plane, realTeam]);
  const members = plane?.teamState.value.members;
  const memberCount = members?.kind === 'ready' ? members.items.length : null;

  // The range's hour documents of both kinds, live while the route is open (D-36). A snapshot counts
  // once both kinds have arrived for this team and range.
  useEffect(() => {
    if (plane === null || teamId === null) return;
    let live = true;
    const stops: (() => void)[] = [];
    const got: { hours: DocEntry[] | null; details: DocEntry[] | null } = {
      hours: null,
      details: null,
    };
    setReadFailed(null);
    plane.data().then(
      (port) => {
        if (!live) return;
        const start = rangeStartKey(localDays(range, Date.now()));
        const listen = (kind: 'hours' | 'hourDetail') =>
          port.listenQuery(
            `teams/${teamId}/${kind}`,
            [['__name__', '>=', start]],
            (docs) => {
              if (!live) return;
              if (kind === 'hours') got.hours = docs;
              else got.details = docs;
              setReadFailed(null);
              if (got.hours !== null && got.details !== null) {
                setSnapshot({
                  teamId,
                  range,
                  hours: got.hours,
                  details: got.details,
                  at: Date.now(),
                });
              }
            },
            (error) => {
              if (!live) return;
              console.error(`Ratchet: team counts failed to load (${error.code})`);
              setReadFailed(error.code === 'permission-denied' ? 'denied' : 'unreachable');
            },
          );
        stops.push(listen('hours'), listen('hourDetail'));
      },
      (error: unknown) => {
        console.error(`Ratchet: team data failed to load (${errorCode(error)})`);
        if (live) setReadFailed('unreachable');
      },
    );
    return () => {
      live = false;
      for (const stop of stops) stop();
    };
  }, [plane, teamId, range, attempt]);

  // E20 shows once for each new drop: the count shown is kept in meta as soon as it shows, and the
  // notice stays in this view until it is dismissed.
  useEffect(() => {
    if (runtime === null) return;
    runtime.db.get('meta', DROPPED_SEEN_KEY).then(
      (row) => setDroppedSeen(typeof row?.value === 'number' ? row.value : 0),
      (error: unknown) => {
        reportFailure('dropped counts read', error);
        setDroppedSeen(0);
      },
    );
  }, [runtime]);
  useEffect(() => {
    if (runtime === null || droppedSeen === null || pending.dropped <= droppedSeen) return;
    setDroppedShown(true);
    setDroppedSeen(pending.dropped);
    runtime.db
      .put('meta', { key: DROPPED_SEEN_KEY, value: pending.dropped })
      .catch((error: unknown) => reportFailure('dropped counts mark', error));
  }, [runtime, droppedSeen, pending.dropped]);

  useEffect(() => {
    if (focusRequest === null) return;
    document.querySelector<HTMLElement>(`[data-notice="${focusRequest.id}"]`)?.focus();
  }, [focusRequest]);

  // The snapshot shown: this team's; another range's is held (at half opacity) until this one's
  // arrives. Another team's is never shown under this one's name.
  const held = snapshot !== null && snapshot.teamId === teamId ? snapshot : null;
  const current = held !== null && held.range === range ? held : null;
  const now = Date.now();
  const tz = undefined;
  const today = calendarDay(now, tz);
  const view: RangeView | null = useMemo(() => {
    if (held === null) return null;
    return rangeView(held.hours, held.details, localDays(held.range, now, tz), tz);
    // The days move on at midnight with the next render; the documents only with a snapshot.
  }, [held, today.id]);

  // §16: the range's summary, once on the first data and once per range change.
  useEffect(() => {
    if (current === null || view === null) return;
    const key = `${current.teamId}|${current.range}`;
    if (announced.current === key) return;
    announced.current = key;
    announce(
      dashboardAnnouncement(
        view.range.reviewed,
        current.range,
        view.range.answered.onDevice,
        view.range.text.neverLeft,
      ),
    );
  }, [current, view]);

  const shellView = readShell(pageShell);
  const surface: StripSurface = panelHint ? 'panel' : 'tab';
  // Before the runtime starts, the bundled policy, as Settings reads it (03 §13 loading).
  const [bundled] = useState(bundledPolicy);
  const teamShell = shellView.team;
  // App Check refused (E14) or stuck after an offline boot (D-44): the reads can't come back either.
  const paused =
    shellView.cloud.appCheckBlocked ||
    shellView.appCheckStuck ||
    teamShell?.unreachable === true ||
    readFailed !== null;
  const status: DashboardStatus =
    boot.kind === 'failed' ||
    session?.kind === 'failed' ||
    session?.kind === 'off' ||
    teamShell?.sandboxFailed === true
      ? { kind: 'no-session' }
      : session?.kind === 'waiting-online'
        ? { kind: 'offline', at: null }
        : session === null || session.kind === 'starting'
          ? { kind: 'starting' }
          : paused
            ? { kind: 'paused', at: held?.at ?? null }
            : !shellView.online
              ? { kind: 'offline', at: held?.at ?? null }
              : current === null && held === null
                ? { kind: 'loading' }
                : { kind: 'live', at: (current ?? held)?.at ?? now };
  const pendingText = pendingLine(pending, shellView.online, now);
  const switching = held !== null && current === null;
  const lightEditRatio = (runtime?.policy ?? bundled).snapshot().draftHeavyEditRatio;

  // D2: the shell's notices for the Dashboard, in D2's order.
  const notices = shellNotices(
    {
      ...shellView,
      judgeToken,
      updateOpened: updateOpened.value,
      updateFailed: swUpdate.failed.value,
      workspaceFailed: boot.kind === 'failed' && !boot.storage,
      start: [],
      reproving: trustNotices.value,
      allReproving,
      route: 'dashboard',
      teamData: readFailed,
      countsDropped: droppedShown,
    },
    null,
  );

  // A notice's one action, only ever from a click (§9.7).
  function runNoticeAction(notice: Notice): void {
    if (notice.action === 'update') void swUpdate.reload();
    else if (notice.action === 'reload') location.reload();
    else if (notice.action === 'expand') setAllReproving(true);
    else if (notice.action === 'retry') {
      setAttempt((count) => count + 1);
      void plane?.retrySignIn().catch((error: unknown) => reportFailure('team retry', error));
    } else if (notice.id === 'counts-dropped') setDroppedShown(false);
    else if (
      notice.id === 'membership-lost' ||
      notice.id === 'account-switched' ||
      notice.id === 'signed-in-elsewhere'
    ) {
      plane?.dismissNotice(notice.id);
    } else if (notice.id.startsWith(NOTICE_PREFIX) && runtime !== null) {
      void dismissTrustNotice(runtime.db, notice.id).catch((error: unknown) =>
        reportFailure('notice dismissal', error),
      );
    }
  }

  const switchRange = (next: RangeLength) => {
    keepRange(next);
    setRange(next);
  };

  return (
    <>
      <TestAdapterBand adapterKind={runtime?.adapterKind ?? null} />
      <StatusStrip
        items={stripItems(shellView, surface)}
        page="dashboard"
        surface={surface}
        onOpenUpdate={() => {
          updateOpened.value = true;
          setFocusRequest({ id: 'update' });
        }}
        onFocusNotice={(id) => setFocusRequest({ id })}
      />
      <main class="dashboard">
        <header class="dashboard-head">
          <div class="dashboard-head-row">
            <h1 ref={title} class="dashboard-title" tabIndex={-1}>
              {DASHBOARD_TITLE}
            </h1>
            <div class="dashboard-head-tools">
              <SegmentedControl
                legend={RANGE_LEGEND}
                name="dashboard-range"
                options={RANGE_OPTIONS.map((option) => ({
                  value: option.days,
                  label: option.label,
                }))}
                value={range}
                onChange={(next) => switchRange(next as RangeLength)}
              />
              {/* The live line sits beside the range in a tab (04-UI-SPEC Amendment 1), under it
                  in the panel. */}
              <p class="dashboard-line dashboard-status">{statusLine(status, now)}</p>
            </div>
          </div>
          {/* The team line and the population line share a row in a tab (Amendment 1), one under
              the other in the panel. */}
          <div class="dashboard-head-facts">
            {team !== null && (
              <p class="dashboard-line dashboard-team">
                {teamLine(team, memberCount)}
                {team.sandbox && (
                  <>
                    <span class="dashboard-sep" aria-hidden="true">
                      {' · '}
                    </span>
                    <a class="text-button" href={withSurface('/app/team', surface)}>
                      {CREATE_OR_JOIN}
                    </a>
                  </>
                )}
              </p>
            )}
            <p class="dashboard-line">
              {POPULATION_LINE}
              <TermHelp entry={REVIEWED_HELP} />
            </p>
          </div>
          {pendingText !== null && (
            <p class={pendingText.stuck ? 'dashboard-line is-caution' : 'dashboard-line'}>
              {pendingText.text}
            </p>
          )}
        </header>
        <NoticeStack notices={notices} onAction={runNoticeAction} class="dashboard-notices" />
        <div class="dashboard-grid">
          <div class={switching ? 'dashboard-main is-switching' : 'dashboard-main'}>
            <Record
              status={status}
              view={view}
              range={held?.range ?? range}
              sandbox={team?.sandbox === true}
              surface={surface}
              today={today}
              lightEditRatio={lightEditRatio}
            />
          </div>
          <div class="dashboard-rail">
            <div class={switching ? 'dashboard-log is-switching' : 'dashboard-log'}>
              <ByDay status={status} view={view} today={today} />
            </div>
            <PolicyCard
              // A new current team starts a new form: no unsaved choice crosses teams.
              key={team?.teamId ?? 'none'}
              team={team}
              session={session}
              policy={runtime?.policy ?? bundled}
              nanoPerDay={view === null ? null : view.range.localShare.a / view.days.length}
              data={() =>
                plane === null ? Promise.reject(new PortError('unavailable')) : plane.data()
              }
              appCheckBlocked={shellView.cloud.appCheckBlocked}
            />
          </div>
        </div>
      </main>
    </>
  );
}

// No count can load: E21 (no session), or offline with nothing loaded yet. D3 to D7 then give way
// to the notice or the status line.
function nothingToShow(status: DashboardStatus): boolean {
  return status.kind === 'no-session' || (status.kind === 'offline' && status.at === null);
}

// The open entry (D3 to D6), or what stands in for it: the loading skeletons, the empty card, or
// nothing while no count can load.
function Record({
  status,
  view,
  range,
  sandbox,
  surface,
  today,
  lightEditRatio,
}: {
  status: DashboardStatus;
  view: RangeView | null;
  range: RangeLength;
  sandbox: boolean;
  surface: StripSurface;
  today: ReturnType<typeof calendarDay>;
  lightEditRatio: number;
}) {
  if (view === null) return nothingToShow(status) ? null : <RecordSkeleton />;
  if (view.range.reviewed === 0) {
    return <EmptyRecord range={range} sandbox={sandbox} surface={surface} />;
  }
  const first = view.days[0] ?? today;
  const last = view.days.at(-1) ?? today;
  const days: TimelineDay[] = view.byDay
    .filter((entry) => entry.aggregate.reviewed > 0)
    .map((entry) => ({
      id: entry.day.id,
      label: shortDate(entry.day, today),
      reviewed: entry.aggregate.reviewed,
      localShare: entry.aggregate.localShare,
      agreement: entry.aggregate.triage.all,
    }));
  return (
    <>
      <CountRecord
        range={view.range}
        span={daySpan(first, last, today)}
        privacyHref={withSurface('/app/privacy', surface)}
      />
      <Timeline
        days={days}
        hours={view.hours}
        summary={timelineSummary(
          days.map((day) => ({
            day: day.label,
            localShare: day.localShare,
            agreement: day.agreement,
          })),
          view.range.triage.all,
        )}
        hourName={(key) => hourLabel(key, today)}
      />
      <ForestTable range={view.range} lightEditRatio={lightEditRatio} />
      <Tiles range={view.range} />
    </>
  );
}

// D7 in the rail: the day log, its loading rows, or nothing (the empty card or no count to load).
function ByDay({
  status,
  view,
  today,
}: {
  status: DashboardStatus;
  view: RangeView | null;
  today: ReturnType<typeof calendarDay>;
}) {
  if (view === null) return nothingToShow(status) ? null : <DayLogSkeleton />;
  if (view.range.reviewed === 0) return null;
  return <DayLog rows={dayLogRows(view.byDay, today)} />;
}

// D9's loading record: a 160 × 16 title skeleton, the two 8px tracks and four 13px lines; then the
// timeline's still frame.
function RecordSkeleton() {
  return (
    <>
      <section class="card count-record" aria-label="Reviewed tickets" aria-busy="true">
        <div class="count-record-skeleton" aria-hidden="true">
          <span class="skeleton-line count-record-skeleton-title" />
          <div class="count-record-columns">
            <div class="count-record-column">
              <span class="skeleton-track" />
              <span class="skeleton-line" />
              <span class="skeleton-line" />
            </div>
            <div class="count-record-column">
              <span class="skeleton-track" />
              <span class="skeleton-line" />
              <span class="skeleton-line" />
            </div>
          </div>
        </div>
      </section>
      <TimelineSkeleton />
      <ForestSkeleton />
      <TilesSkeleton />
    </>
  );
}

// D9's empty card, in place of D3 to D7: what makes counts appear, and the two ways to get one.
function EmptyRecord({
  range,
  sandbox,
  surface,
}: {
  range: RangeLength;
  sandbox: boolean;
  surface: StripSurface;
}) {
  const sample = SAMPLES[0]?.id ?? 'charged-twice';
  return (
    <section class="card dashboard-empty" aria-labelledby="dashboard-empty-title">
      <h2 id="dashboard-empty-title" class="card-title">
        {emptyTitle(range)}
      </h2>
      <p class="dashboard-empty-line">{EMPTY_BODY}</p>
      {sandbox && <p class="dashboard-empty-line">{EMPTY_SANDBOX}</p>}
      <div class="dashboard-empty-actions">
        <a class="button button-secondary" href={withSurface('/app', surface)}>
          {OPEN_WORKSPACE}
        </a>
        <a class="text-button" href={withSurface(`/app?sample=${sample}`, surface)}>
          {TRY_SAMPLE}
        </a>
      </div>
    </section>
  );
}
