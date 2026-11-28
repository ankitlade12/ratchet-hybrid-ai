// The replay lab (/app/lab; 05-UI-SPEC §7, §10, §11 L1 to L8; D-05 to D-12, LAB-03, LAB-04). It
// replays Ratchet's recorded answers on the 300 synthetic tickets in the browser, through the same
// router the Workspace runs, on stores of its own, and compares it with Always cloud and Prefer on
// device on one learning curve and three arm sheets, every number from the shared report core. It
// says what plays: recorded outputs, with the computer, Chrome and Nano of the night they were
// recorded.
//
// Recorded mode imports no Firebase module. The lab never starts the Workspace runtime, the team
// plane or the sign-in, never opens the agent's `ratchet` database, and writes nothing that outlasts
// the page: its stores live in memory and vanish on reload or when the reader leaves the route.
import {
  answeredLocally,
  LAB_POLICY,
  type MeasuredReport,
  type OutcomeRow,
  outcomeRow,
  POLICY_LABELS,
  type SeriesPoint,
} from '@ratchet/router';
import { useEffect, useState } from 'preact/hooks';
import { isOnline } from '../platform/connectivity.ts';
import { announce } from '../workspace/live-regions.tsx';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { navLinks, type StripItem, surfaceHint } from '../workspace/strip-items.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import { ArmSheet } from './arm-sheet.tsx';
import {
  type Arm,
  BASELINE,
  failureOf,
  type PairName,
  type PairRun,
  pairKey,
  runPair,
  viewArms,
  viewPairs,
} from './lab-run.ts';
import {
  armStyle,
  comparisonSentence,
  curveName,
  heldOutItems,
  LAB_DESCRIPTION,
  LAB_TITLE,
  type LabView,
  neededText,
  orderLabel,
  PLAYING_LEAD,
  PLAYING_LOADING,
  playingRest,
  priceDateOf,
  type RecordingStamps,
  type RowId,
  replayingHeldOut,
  replayingStatus,
  rowHeads,
  type SheetItem,
  STATUS_DONE,
  STATUS_LOADING,
  sheetName,
  sheetRows,
  spanOf,
  summarySentence,
} from './lab-text.ts';
import { type CurveArm, LearningCurve } from './learning-curve.tsx';
import { MethodCard } from './method-card.tsx';
import { createPackReader, loadManifest } from './pack-loader.ts';
import { StateCard, type StateKind } from './state-card.tsx';
import './lab.css';
// The thin bar's and the agreement whisker's styles, Phase 4's own (D-12).
import '../dashboard/charts.css';

// Where one pair stands: waiting its turn, replaying (with the series settled so far), done, or
// failed without a substitute (E25).
type PairState =
  | { kind: 'waiting' }
  | { kind: 'running'; settled: number; total: number; series: SeriesPoint[] }
  | { kind: 'done'; run: PairRun }
  | { kind: 'failed'; failure: 'miss' | 'error' };

type LabState =
  | { phase: 'loading' }
  | { phase: 'unavailable'; kind: StateKind }
  | { phase: 'ready'; stamps: RecordingStamps | null; pairs: Readonly<Record<string, PairState>> };

// What a failed replay says in place of its numbers: it never shows a substitute (D-09).
const FAILED_LINE = {
  miss: 'Ratchet couldn’t replay this policy: a recorded answer was missing, so nothing was made up to fill it.',
  error: 'Ratchet hit an internal error replaying this policy, so its numbers aren’t shown.',
} as const;

const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

// The view's pairs, replayed one at a time, lead first (§11 L8), each through the shared pairing
// core, stopped when the page closes or the reader leaves, so a superseded replay never reaches the
// view.
function useReplays(view: LabView, all: boolean, attempt: number): LabState {
  const [state, setState] = useState<LabState>({ phase: 'loading' });
  useEffect(() => {
    setState({ phase: 'loading' });
    const controller = new AbortController();
    const { signal } = controller;
    const pairs = viewPairs(view, all);
    const set = (key: string, pair: PairState, stamps?: RecordingStamps) => {
      if (signal.aborted) return;
      setState((current) =>
        current.phase !== 'ready'
          ? current
          : {
              ...current,
              stamps: stamps ?? current.stamps,
              pairs: { ...current.pairs, [key]: pair },
            },
      );
    };
    void (async () => {
      const pack = await loadManifest();
      if (signal.aborted) return;
      if (pack.kind !== 'ready') {
        setState({ phase: 'unavailable', kind: pack.kind });
        return;
      }
      const reader = createPackReader(pack.manifest);
      setState({
        phase: 'ready',
        stamps: null,
        pairs: Object.fromEntries(pairs.map((pair) => [pairKey(pair), { kind: 'waiting' }])),
      });
      announce(`Replaying ${viewArms(view, all).length} policies from the recorded outputs.`);
      for (const [index, pair] of pairs.entries()) {
        const key = pairKey(pair);
        // After the first pair the files are checked, so a pair starting names itself at once.
        if (index > 0) set(key, { kind: 'running', settled: 0, total: 0, series: [] });
        try {
          const run = await runPair({
            reader,
            ...pair,
            signal,
            onReady: (ready) =>
              set(
                key,
                { kind: 'running', settled: 0, total: ready.total, series: [] },
                ready.stamps,
              ),
            onProgress: (settled, total) =>
              !signal.aborted &&
              setState((current) => {
                if (current.phase !== 'ready') return current;
                const before = current.pairs[key];
                const series = before?.kind === 'running' ? before.series : [];
                return {
                  ...current,
                  pairs: { ...current.pairs, [key]: { kind: 'running', settled, total, series } },
                };
              }),
            // Once per animation frame, from the tickets settled so far: the line grows. Under
            // reduced motion each line is drawn once, when its arm finishes (§18).
            onFrame: (series) =>
              !signal.aborted &&
              !reducedMotion() &&
              setState((current) => {
                if (current.phase !== 'ready') return current;
                const before = current.pairs[key];
                if (before?.kind !== 'running') return current;
                return { ...current, pairs: { ...current.pairs, [key]: { ...before, series } } };
              }),
          });
          set(key, { kind: 'done', run }, run.stamps);
        } catch (error) {
          if (signal.aborted) return;
          const kind = failureOf(error);
          if (kind === 'unreachable' || kind === 'mismatch') {
            setState({ phase: 'unavailable', kind });
            return;
          }
          if (kind !== null) set(key, { kind: 'failed', failure: kind });
        }
      }
    })();
    return () => controller.abort();
  }, [view, all, attempt]);
  return state;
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

const doneReport = (pair: PairState | undefined): MeasuredReport | null =>
  pair?.kind === 'done' ? pair.run.report : null;

const localCount = (report: MeasuredReport): number => report.series.filter(answeredLocally).length;

// What one arm shows: its sheet's name and rows, its line, and its replay's state.
type ArmView = {
  arm: Arm;
  key: string;
  pair: PairState;
  name: string;
  curve: CurveArm;
  row: OutcomeRow | null;
};

function armViews(
  view: LabView,
  arms: readonly Arm[],
  pairs: Readonly<Record<string, PairState>>,
): ArmView[] {
  const baseline = doneReport(pairs[pairKey(BASELINE)]);
  return arms.map((arm) => {
    const key = pairKey(arm);
    const pair = pairs[key] ?? { kind: 'waiting' };
    const report = doneReport(pair);
    const frozen = arm.heldOut
      ? doneReport(pairs[pairKey({ policy: arm.policy, run: 'frozen' })])
      : null;
    const series = report !== null ? report.series : pair.kind === 'running' ? pair.series : [];
    return {
      arm,
      key,
      pair,
      name: sheetName(arm.policy, view, arm.role),
      curve: {
        key,
        name: curveName(arm.policy, view, arm.role),
        style: armStyle(arm.policy, arm.role),
        series,
        done: report !== null,
        failed: pair.kind === 'failed',
      },
      row:
        report === null
          ? null
          : outcomeRow(report, { baseline: baseline ?? report, frozen: frozen ?? undefined }),
    };
  });
}

// The figure's text (§10.2): the lead's sentence once it finishes, then each baseline's once it does,
// Prefer on device before Always cloud.
function summaryOf(views: readonly ArmView[]): string | null {
  const lead = views[0];
  const report = lead === undefined ? null : doneReport(lead.pair);
  if (lead === undefined || report === null) return null;
  const last = report.series.at(-1);
  if (last === undefined) return null;
  const window = Math.min(last.index + 1, 50);
  const opening = summarySentence({
    name: lead.curve.name,
    local: localCount(report),
    total: report.series.length,
    needed: neededText(LAB_POLICY.tau),
    station: stationTicket(report.series),
    last: {
      local: Math.round(last.localShare50 * window),
      window,
      agree: last.triageAgree50.agree,
      scored: last.triageAgree50.n,
    },
  });
  const order = { prefer: 0, cloud: 1, lead: 2, reference: 3 } as const;
  const rest = views
    .slice(1)
    .filter((item) => item.arm.role === 'base')
    .sort((a, b) => order[a.curve.style] - order[b.curve.style])
    .flatMap((item) => {
      const done = doneReport(item.pair);
      return done === null
        ? []
        : [comparisonSentence(item.curve.name, done.series, localCount(done))];
    });
  return [opening, ...rest].join(' ');
}

function stationTicket(series: readonly SeriesPoint[]): number | null {
  const index = series.findIndex(
    (point) => point.triageBound !== null && point.triageBound >= LAB_POLICY.tau,
  );
  return index === -1 ? null : index + 1;
}

// The status line (§11 L1): loading, the pair replaying now, then done.
function statusOf(state: LabState, pairs: readonly PairName[]): string | null {
  if (state.phase === 'loading') return STATUS_LOADING;
  if (state.phase === 'unavailable') return null;
  for (const pair of pairs) {
    const at = state.pairs[pairKey(pair)];
    if (at?.kind === 'running') {
      const name = POLICY_LABELS[pair.policy];
      return replayingStatus(
        pair.run === 'frozen' ? replayingHeldOut(name) : name,
        at.settled + 1,
        at.total,
      );
    }
    if (at?.kind === 'waiting') return STATUS_LOADING;
  }
  return STATUS_DONE;
}

// The rows a finished arm prints, by id; R7 holds its skeleton until Always cloud's replay is known,
// and R9 until the held-out pair is.
function rowsOf(view: LabView, item: ArmView, pairs: Readonly<Record<string, PairState>>) {
  const report = doneReport(item.pair);
  if (report === null || item.row === null) return {};
  const baseline = pairs[pairKey(BASELINE)];
  const compared = baseline?.kind === 'done';
  const rows: Partial<Record<RowId, SheetItem[]>> = Object.fromEntries(
    sheetRows({
      policy: item.arm.policy,
      view,
      report,
      row: item.row,
      compared,
      priceDate: priceDateOf(report.cloud.pricedAt),
    }).map((row) => [row.id, row.items]),
  );
  if (!compared && baseline?.kind !== 'failed') rows.R7 = [];
  if (view === 'stream') {
    const frozen = pairs[pairKey({ policy: item.arm.policy, run: 'frozen' })];
    rows.R9 =
      frozen?.kind === 'failed'
        ? [
            {
              kind: 'line',
              pre: FAILED_LINE[frozen.failure],
              strong: '',
              post: '',
              size: 'sm',
              secondary: false,
              dot: null,
            },
          ]
        : item.arm.policy === 'inattentive' || frozen?.kind === 'done'
          ? heldOutItems(item.arm.policy, item.row)
          : [];
  }
  return rows;
}

export function Lab() {
  const surface = surfaceHint(location.search);
  const [attempt, setAttempt] = useState(0);
  const view: LabView = 'stream';
  const all = false;
  const state = useReplays(view, all, attempt);
  const online = useOnline();
  const [emphasis, setEmphasis] = useState<string | null>(null);
  // Reconnecting after the replay data couldn't be reached fetches it once more, by itself.
  const wasUnreachable = state.phase === 'unavailable' && state.kind === 'unreachable';
  const [seenOffline, setSeenOffline] = useState(false);
  useEffect(() => {
    if (!online) setSeenOffline(true);
    else if (seenOffline && wasUnreachable) {
      setSeenOffline(false);
      setAttempt((count) => count + 1);
    }
  }, [online, seenOffline, wasUnreachable]);
  const arms = viewArms(view, all);
  const pairs = state.phase === 'ready' ? state.pairs : {};
  const views = armViews(view, arms, pairs);
  const stamps = state.phase === 'ready' ? state.stamps : null;
  const status = statusOf(state, viewPairs(view, all));
  const done = status === STATUS_DONE;
  const summary = summaryOf(views);
  const baseline = doneReport(pairs[pairKey(BASELINE)]);
  const anyReport = views.map((item) => doneReport(item.pair)).find((report) => report !== null);
  const priceDate = priceDateOf(anyReport?.cloud.pricedAt ?? null);
  const span = stamps === null ? null : spanOf(stamps.start?.at ?? null, stamps.end?.at ?? null);
  const callValues =
    baseline === null
      ? {}
      : {
          base: String(
            baseline.cloud.calls.triage + baseline.cloud.calls.shadow + baseline.cloud.calls.cue,
          ),
          r: String(
            baseline.cloud.calls.triage +
              baseline.cloud.calls.shadow +
              baseline.cloud.calls.cue -
              baseline.series.length,
          ),
          s: String(LAB_POLICY.cloudDeadlineMs / 1000),
          ...(priceDate === null ? {} : { priceDate }),
        };
  // Said once when every pair of the view has finished (§17).
  const lead = views[0];
  const leadReport = lead === undefined ? null : doneReport(lead.pair);
  useEffect(() => {
    if (!done || leadReport === null) return;
    announce(
      `Replay done. ${POLICY_LABELS.ratchet}’s local share was ${localCount(leadReport)} of ${leadReport.series.length} tickets.`,
    );
  }, [done, leadReport]);
  const workspaceHref = navLinks('lab', surface)[0]?.href ?? '/app';
  const lineValues = span === null ? {} : { span };
  return (
    <>
      {/* The lab never probes Nano or attaches the runtime, so the strip has no on-device item. */}
      <StatusStrip items={online ? [] : [OFFLINE_ITEM]} page="lab" surface={surface} />
      <main class="lab" aria-busy={!done && state.phase !== 'unavailable'}>
        <header class="lab-head">
          <h1 class="lab-title">{LAB_TITLE}</h1>
          <p class="lab-description">{LAB_DESCRIPTION}</p>
          {state.phase !== 'unavailable' && (
            <p class="lab-playing">
              {stamps === null ? (
                PLAYING_LOADING
              ) : (
                <>
                  <strong>{PLAYING_LEAD}</strong>
                  {playingRest(stamps)}
                  <TermHelp term="Recorded replay" values={lineValues} />
                </>
              )}
            </p>
          )}
          {status !== null && <p class="lab-status">{status}</p>}
        </header>
        {state.phase === 'unavailable' ? (
          <StateCard
            kind={state.kind}
            online={online}
            workspaceHref={workspaceHref}
            onRetry={() => setAttempt((count) => count + 1)}
          />
        ) : (
          <>
            <LearningCurve
              arms={views.map((item) => item.curve)}
              view={view}
              runLabel={orderLabel(view, 'lead')}
              total={300}
              needed={LAB_POLICY.tau}
              summary={summary}
              emphasis={emphasis}
              onEmphasis={setEmphasis}
            />
            <div class={`arm-sheets is-${views.length}`}>
              {views.map((item) => (
                <ArmSheet
                  key={item.key}
                  policy={item.arm.policy}
                  run={item.arm.run}
                  pairKey={item.key}
                  name={item.name}
                  style={item.curve.style}
                  progress={
                    item.pair.kind === 'done'
                      ? { state: 'done', run: orderLabel(view, item.arm.role) }
                      : item.pair.kind === 'running'
                        ? {
                            state: 'replaying',
                            ticket: item.pair.settled + 1,
                            total: item.pair.total,
                          }
                        : { state: 'waiting' }
                  }
                  heads={rowHeads(item.arm.policy, view)}
                  rows={rowsOf(view, item, pairs)}
                  failure={
                    item.pair.kind === 'failed' ? (
                      <div class="notice notice-caution" role="status">
                        <p>{FAILED_LINE[item.pair.failure]}</p>
                      </div>
                    ) : undefined
                  }
                  digest={item.pair.kind === 'done' ? item.pair.run.digest : undefined}
                  values={callValues}
                  onEmphasis={setEmphasis}
                />
              ))}
            </div>
          </>
        )}
        {state.phase === 'ready' && stamps !== null && (
          <MethodCard
            stamps={stamps}
            pricedAt={anyReport?.cloud.pricedAt ?? null}
            preferShown={arms.some((arm) => arm.policy === 'firebase-default')}
            baseline={
              baseline === null
                ? null
                : {
                    calls:
                      baseline.cloud.calls.triage +
                      baseline.cloud.calls.shadow +
                      baseline.cloud.calls.cue,
                    tickets: baseline.series.length,
                    deadlineMs: LAB_POLICY.cloudDeadlineMs,
                  }
            }
          />
        )}
      </main>
    </>
  );
}
