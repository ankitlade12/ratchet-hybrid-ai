// The replay lab (/app/lab; 05-UI-SPEC §7, §11 L1, L8; D-05, D-06, D-11, LAB-03). It replays Ratchet's
// recorded answers on the 300 synthetic tickets in the browser, through the same router the
// Workspace runs, on stores of its own, and says what plays: recorded outputs, with the computer,
// Chrome and Nano of the night they were recorded.
//
// Recorded mode imports no Firebase module. The lab never starts the Workspace runtime, the team
// plane or the sign-in, never opens the agent's `ratchet` database, and writes nothing that outlasts
// the page: its stores live in memory and vanish on reload or when the reader leaves the route.
import { answeredLocally, LAB_POLICY, type SeriesPoint } from '@ratchet/router';
import { useEffect, useState } from 'preact/hooks';
import { isOnline } from '../platform/connectivity.ts';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { navLinks, type StripItem, surfaceHint } from '../workspace/strip-items.ts';
import { failureOf, type PairRun, runPair } from './lab-run.ts';
import {
  armState,
  LAB_DESCRIPTION,
  LAB_TITLE,
  LEAD_ARM,
  PLAYING_LEAD,
  PLAYING_LOADING,
  playingRest,
  type RecordingStamps,
  replayingStatus,
  STATUS_DONE,
  STATUS_LOADING,
} from './lab-text.ts';
import { LearningCurve } from './learning-curve.tsx';
import { MethodCard } from './method-card.tsx';
import { createPackReader, loadManifest } from './pack-loader.ts';
import { StateCard, type StateKind } from './state-card.tsx';
import './lab.css';

type View =
  | { phase: 'loading' }
  | { phase: 'unavailable'; kind: StateKind }
  | {
      phase: 'running';
      stamps: RecordingStamps;
      settled: number;
      total: number;
      series: SeriesPoint[];
    }
  | { phase: 'done'; stamps: RecordingStamps; total: number; run: PairRun }
  | { phase: 'failed'; stamps: RecordingStamps | null; kind: 'miss' | 'error' };

// What a failed replay says in place of numbers: it never shows a substitute (D-09).
const FAILED_LINE = {
  miss: 'Ratchet couldn’t replay this policy: a recorded answer was missing, so nothing was made up to fill it.',
  error: 'Ratchet hit an internal error replaying this policy, so its numbers aren’t shown.',
} as const;

const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

// One replay of the lead arm, started when the page opens and stopped when it closes or the reader
// leaves, so a superseded replay never reaches the view.
function useLeadReplay(attempt: number): View {
  const [view, setView] = useState<View>({ phase: 'loading' });
  useEffect(() => {
    setView({ phase: 'loading' });
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const pack = await loadManifest();
      if (signal.aborted) return;
      if (pack.kind !== 'ready') {
        setView({ phase: 'unavailable', kind: pack.kind });
        return;
      }
      let stamps: RecordingStamps | null = null;
      try {
        const run = await runPair({
          reader: createPackReader(pack.manifest),
          policy: 'ratchet',
          run: 'stream',
          signal,
          onReady: (ready) => {
            stamps = ready.stamps;
            setView({
              phase: 'running',
              stamps: ready.stamps,
              settled: 0,
              total: ready.total,
              series: [],
            });
          },
          onProgress: (settled, total) =>
            setView((current) =>
              current.phase === 'running' ? { ...current, settled, total } : current,
            ),
          // Once per animation frame, from the tickets settled so far: the line grows. Under
          // reduced motion the line is drawn once, when the arm finishes (§18).
          onFrame: (series) =>
            setView((current) =>
              current.phase === 'running' && !reducedMotion() ? { ...current, series } : current,
            ),
        });
        if (!signal.aborted) setView({ phase: 'done', stamps: run.stamps, total: run.total, run });
      } catch (error) {
        if (signal.aborted) return;
        const kind = failureOf(error);
        if (kind === 'unreachable' || kind === 'mismatch') setView({ phase: 'unavailable', kind });
        else if (kind !== null) setView({ phase: 'failed', stamps, kind });
      }
    })();
    return () => controller.abort();
  }, [attempt]);
  return view;
}

function statusOf(view: View): string | null {
  switch (view.phase) {
    case 'loading':
      return STATUS_LOADING;
    case 'running':
      return replayingStatus(LEAD_ARM.name, view.settled + 1, view.total);
    case 'done':
      return STATUS_DONE;
    case 'failed':
      return FAILED_LINE[view.kind];
    case 'unavailable':
      return null;
  }
}

// The browser's connectivity, kept current: offline the unreachable card waits for a connection.
function useOnline(): boolean {
  const [online, setOnline] = useState(isOnline);
  useEffect(() => {
    const update = () => setOnline(isOnline());
    addEventListener('online', update);
    addEventListener('offline', update);
    return () => {
      removeEventListener('online', update);
      removeEventListener('offline', update);
    };
  }, []);
  return online;
}

// "Offline" in the strip, marked as the strip marks it (UI-SPEC §7.2, A17).
const OFFLINE_ITEM: StripItem = {
  id: 'connectivity',
  text: 'Offline',
  tone: 'caution',
  marked: true,
  dot: false,
  action: null,
};

export function Lab() {
  const surface = surfaceHint(location.search);
  const [attempt, setAttempt] = useState(0);
  const view = useLeadReplay(attempt);
  const online = useOnline();
  // Reconnecting after the replay data couldn't be reached fetches it once more, by itself.
  const wasUnreachable = view.phase === 'unavailable' && view.kind === 'unreachable';
  const [seenOffline, setSeenOffline] = useState(false);
  useEffect(() => {
    if (!online) setSeenOffline(true);
    else if (seenOffline && wasUnreachable) {
      setSeenOffline(false);
      setAttempt((count) => count + 1);
    }
  }, [online, seenOffline, wasUnreachable]);
  // The recording night's stamps, once known; with none, the line says it is loading.
  const stamps = view.phase === 'running' || view.phase === 'done' ? view.stamps : null;
  const status = statusOf(view);
  const workspaceHref = navLinks('lab', surface)[0]?.href ?? '/app';
  return (
    <>
      {/* The lab never probes Nano or attaches the runtime, so the strip has no on-device item. */}
      <StatusStrip items={online ? [] : [OFFLINE_ITEM]} page="lab" surface={surface} />
      <main class="lab" aria-busy={view.phase === 'loading' || view.phase === 'running'}>
        <header class="lab-head">
          <h1 class="lab-title">{LAB_TITLE}</h1>
          <p class="lab-description">{LAB_DESCRIPTION}</p>
          {view.phase !== 'unavailable' && (
            <p class="lab-playing">
              {stamps === null ? (
                PLAYING_LOADING
              ) : (
                <>
                  <strong>{PLAYING_LEAD}</strong>
                  {playingRest(stamps)}
                </>
              )}
            </p>
          )}
          {status !== null && <p class="lab-status">{status}</p>}
        </header>
        {view.phase === 'running' || view.phase === 'done' ? (
          <LearningCurve
            series={view.phase === 'done' ? view.run.report.series : view.series}
            done={view.phase === 'done'}
            total={view.total}
            needed={LAB_POLICY.tau}
            local={
              view.phase === 'done' ? view.run.report.series.filter(answeredLocally).length : 0
            }
          />
        ) : null}
        {view.phase === 'unavailable' ? (
          <StateCard
            kind={view.kind}
            online={online}
            workspaceHref={workspaceHref}
            onRetry={() => setAttempt((count) => count + 1)}
          />
        ) : (
          <section
            class="card lab-arm"
            aria-labelledby="lab-arm-ratchet"
            data-arm="ratchet"
            data-digest={view.phase === 'done' ? view.run.digest : undefined}
          >
            <h2 id="lab-arm-ratchet" class="card-title">
              {LEAD_ARM.name}
            </h2>
            <p class="lab-arm-state">
              {armState(
                view.phase === 'done'
                  ? { state: 'done', run: LEAD_ARM.run }
                  : view.phase === 'running'
                    ? { state: 'replaying', ticket: view.settled + 1, total: view.total }
                    : { state: 'waiting' },
              )}
            </p>
          </section>
        )}
        {stamps !== null && (
          <MethodCard
            stamps={stamps}
            pricedAt={view.phase === 'done' ? (view.run.report.cloud.pricedAt ?? null) : null}
          />
        )}
      </main>
    </>
  );
}
