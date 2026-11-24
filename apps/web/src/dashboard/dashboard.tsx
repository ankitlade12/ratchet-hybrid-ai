// The dashboard (/app/dashboard; UI-SPEC §11), plan 04-01's first slice: the page head (D1) and the
// count record's title (D3), "{n} reviewed tickets" over the last 7 days, from the team's hourly
// counter documents only, never ticket text. It boots the page's runtime and shell as Settings does,
// starts the team plane (the anonymous sandbox, D-01) and the metrics, asks the flusher for a pass
// on open, and listens to the range's hour documents only while it is open (D-36). Plan 04-04 adds
// the right rail's team policy card (D8), whose trade-off sentences read the range's answers Nano
// gave on its own per day. Plan 04-05 builds the rest of the record, the timeline, the rows, the
// tiles and the days.
import { hourKey, sumCounters } from '@ratchet/router';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { StorageUnavailable, startWorkspace } from '../app/live-root.ts';
import { pageShell } from '../app/page-shell.ts';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { readShell } from '../app/shell-state.ts';
import { startMetrics } from '../metrics/metrics-root.ts';
import { type DocEntry, PortError } from '../platform/data-port.ts';
import { errorCode } from '../platform/errors.ts';
import { bundledPolicy } from '../platform/policy-source.ts';
import { startTeamPlane, type TeamPlane } from '../team/team-plane.ts';
import { formatTime, plural } from '../workspace/format.ts';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { stripItems } from '../workspace/strip-items.ts';
import { TestAdapterBand } from '../workspace/test-band.tsx';
import { PolicyCard } from './policy-card.tsx';
import './dashboard.css';

type Boot =
  | { kind: 'starting' }
  | { kind: 'ready'; runtime: WorkspaceRuntime; plane: TeamPlane }
  | { kind: 'failed'; storage: boolean };

// The range's days: "Last 7 days" (UI-SPEC D1).
const RANGE_DAYS = 7;

// The range's first hour: local midnight six days back, so the range is today and the six days
// before it (UI-SPEC D1's "Last 7 days").
export function rangeStartKey(now: number, days = RANGE_DAYS): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  return hourKey(start.getTime());
}

// D3's title: "1 reviewed ticket", "{n} reviewed tickets".
export function reviewedTitle(n: number): string {
  return plural(n, 'reviewed ticket', 'reviewed tickets');
}

// The range's reviewed tickets and the answers Nano gave on its own (byNanoV, the local share's
// numerator), and when they were read.
type Counts = { reviewed: number; byNanoV: number; at: number };

export function Dashboard() {
  const [boot, setBoot] = useState<Boot>({ kind: 'starting' });
  const [counts, setCounts] = useState<Counts | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [panelHint] = useState(
    () => new URLSearchParams(location.search).get('surface') === 'panel',
  );
  const title = useRef<HTMLHeadingElement>(null);
  const recordId = useId();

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
        // Opening the dashboard asks for a pass, within the flusher's 30 s limit (UI-SPEC D1).
        startMetrics({ db: runtime.db, plane }).requestFlush();
        setBoot({ kind: 'ready', runtime, plane });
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
  const session = plane?.session.value ?? null;
  const team = plane?.current.value ?? null;
  const teamId = team?.teamId ?? null;

  // The range's hour documents, live while the route is open (D-36).
  useEffect(() => {
    if (plane === null || teamId === null) return;
    let live = true;
    let stop: (() => void) | null = null;
    setCounts(null);
    setUnreachable(false);
    plane.data().then(
      (port) => {
        if (!live) return;
        stop = port.listenQuery(
          `teams/${teamId}/hours`,
          [['__name__', '>=', rangeStartKey(Date.now())]],
          (docs: DocEntry[]) => {
            setUnreachable(false);
            const totals = sumCounters(docs.map((doc) => doc.data));
            setCounts({ reviewed: totals.reviewed, byNanoV: totals.byNanoV, at: Date.now() });
          },
          (error) => {
            console.error(`Ratchet: team counts failed to load (${error.code})`);
            setUnreachable(true);
          },
        );
      },
      (error: unknown) => {
        console.error(`Ratchet: team data failed to load (${errorCode(error)})`);
        if (live) setUnreachable(true);
      },
    );
    return () => {
      live = false;
      stop?.();
    };
  }, [plane, teamId]);

  const shellView = readShell(pageShell);
  const surface = panelHint ? 'panel' : 'tab';
  const runtime = boot.kind === 'ready' ? boot.runtime : null;
  // Before the runtime starts, the bundled policy, as Settings reads it (03 §13 loading).
  const [bundled] = useState(bundledPolicy);
  const now = Date.now();
  const status =
    boot.kind === 'failed' || session?.kind === 'failed' || session?.kind === 'off' || unreachable
      ? 'Team counts can’t load yet'
      : session?.kind === 'waiting-online'
        ? 'Team counts load when you reconnect.'
        : session === null || session.kind === 'starting'
          ? 'Starting your sandbox…'
          : counts === null
            ? 'Loading your team’s counts…'
            : `Live · updated ${formatTime(counts.at, now)}`;

  return (
    <>
      <TestAdapterBand adapterKind={runtime?.adapterKind ?? null} />
      <StatusStrip items={stripItems(shellView, surface)} page="dashboard" surface={surface} />
      <main class="dashboard">
        <header class="dashboard-head">
          <h1 ref={title} class="dashboard-title" tabIndex={-1}>
            Dashboard
          </h1>
          <p class="dashboard-line">Last 7 days</p>
          <p class="dashboard-line">{status}</p>
          <p class="dashboard-line">
            Counts cover tickets an agent confirmed, corrected or copied.
          </p>
        </header>
        <div class="dashboard-grid">
          <div class="dashboard-main">
            <section
              class="card count-record"
              aria-labelledby={counts === null ? undefined : recordId}
              aria-label={counts === null ? 'Reviewed tickets' : undefined}
              aria-busy={counts === null ? 'true' : undefined}
            >
              {counts === null ? (
                <div aria-hidden="true" class="count-record-skeleton">
                  <span class="skeleton-line count-record-skeleton-title" />
                  <span class="skeleton-line" />
                </div>
              ) : counts.reviewed > 0 ? (
                <h2 id={recordId} class="card-title">
                  {reviewedTitle(counts.reviewed)}
                </h2>
              ) : (
                <>
                  <h2 id={recordId} class="card-title">
                    No reviewed tickets in the last 7 days
                  </h2>
                  <p class="count-record-line">
                    Counts appear after you confirm, correct or copy a ticket.
                  </p>
                  {team?.sandbox === true && (
                    <p class="count-record-line">
                      This is your sandbox, so only your own tickets count here.
                    </p>
                  )}
                </>
              )}
            </section>
          </div>
          <div class="dashboard-rail">
            <PolicyCard
              // A new current team starts a new form: no unsaved choice crosses teams.
              key={team?.teamId ?? 'none'}
              team={team}
              session={session}
              policy={runtime?.policy ?? bundled}
              nanoPerDay={counts === null ? null : counts.byNanoV / RANGE_DAYS}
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
