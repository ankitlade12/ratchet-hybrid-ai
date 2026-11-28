// The replay lab (/app/lab; 05-UI-SPEC §7, §10, §11 L1 to L8; D-05 to D-12, LAB-03, LAB-04). It
// replays Ratchet's recorded answers on the 300 synthetic tickets in the browser, through the same
// router the Workspace runs, on stores of its own, and compares it with Always cloud and Prefer on
// device on one learning curve and three arm sheets, every number from the shared report core. The
// other five policies sit behind a checkbox as compact sheets with small multiples; the run selector
// shows Ratchet on the shuffled order and on the second recording. It says what plays: recorded
// outputs, with the computer, Chrome and Nano of the night they were recorded.
//
// Each replayed pair is kept in a result cache for the page's life, so a switch renders cached pairs
// at once and replays only the rest; a switch or "Replay again" supersedes the replays in flight,
// whose results never reach the view. When the replay data lists the published evaluation's digests,
// each shown replay's fingerprint is compared with its own (E26 when one differs).
//
// Recorded mode imports no Firebase module. The lab never starts the Workspace runtime, the team
// plane or the sign-in, never opens the agent's `ratchet` database, and writes nothing that outlasts
// the page: its stores live in memory and vanish on reload or when the reader leaves the route.
import {
  answeredLocally,
  DIGESTS_FILE,
  type EvalDigests,
  LAB_POLICY,
  type MeasuredReport,
  type OutcomeRow,
  outcomeRow,
  POLICY_LABELS,
  parseDigests,
  type SeriesPoint,
} from '@ratchet/router';
import { useEffect, useRef, useState } from 'preact/hooks';
import { isOnline } from '../platform/connectivity.ts';
import { swUpdate } from '../platform/sw-update.ts';
import { announce } from '../workspace/live-regions.tsx';
import { NoticeStack } from '../workspace/notice-stack.tsx';
import { updateNotice } from '../workspace/notices.ts';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { navLinks, type StripItem, surfaceHint } from '../workspace/strip-items.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import { ArmSheet } from './arm-sheet.tsx';
import { createLabCache, type LabCache } from './lab-cache.ts';
import { LabControls } from './lab-controls.tsx';
import {
  type Arm,
  BASELINE,
  failureOf,
  type PairName,
  type PairRun,
  pairKey,
  runPair,
  searchFor,
  viewArms,
  viewFromSearch,
  viewPairs,
} from './lab-run.ts';
import {
  armStyle,
  checkedText,
  comparisonSentence,
  curveName,
  differsNotice,
  doneAnnouncement,
  doneStatus,
  failedCopy,
  hasShift,
  heldOutCells,
  heldOutItems,
  LAB_DESCRIPTION,
  LAB_TITLE,
  type LabView,
  MULTIPLES_LEGEND,
  neededText,
  OTHERS_HEADING,
  orderLabel,
  PLAYING_LEAD,
  PLAYING_LOADING,
  playingRest,
  priceDateOf,
  type RecordingStamps,
  type RowId,
  type RunFacts,
  replayingHeldOut,
  replayingStatus,
  rowHeads,
  runSummary,
  type SheetItem,
  STATUS_LOADING,
  sheetName,
  sheetRows,
  spanOf,
  summarySentence,
  tableCells,
  viewLabel,
} from './lab-text.ts';
import { type CurveArm, LearningCurve, useLayout } from './learning-curve.tsx';
import { MethodCard } from './method-card.tsx';
import { createPackReader, loadManifest, loadPackFile, type PackReader } from './pack-loader.ts';
import { SmallMultiple } from './small-multiple.tsx';
import { StateCard, type StateKind } from './state-card.tsx';
import { OthersTable, OutcomeTables } from './table-view.tsx';
import './lab.css';
// The thin bar's, the agreement whisker's and the tooltip's styles, Phase 4's own (D-12).
import '../dashboard/charts.css';

// Where one pair stands: waiting its turn, replaying (with the series settled so far), done, or
// failed without a substitute (E25).
type PairState =
  | { kind: 'waiting' }
  | { kind: 'running'; settled: number; total: number; series: SeriesPoint[] }
  | { kind: 'done'; run: PairRun }
  | { kind: 'failed'; failure: 'miss' | 'error' };

// The replay data, once its manifest is read and the published digests (if listed) are checked.
type Pack =
  | { phase: 'loading' }
  | { phase: 'unavailable'; kind: StateKind }
  | {
      phase: 'ready';
      reader: PackReader;
      cache: LabCache<PairRun>;
      // The published evaluation's fingerprints, or null when the data lists none.
      digests: EvalDigests | null;
      // Whether a pair has replayed from these files yet: after it, a pair names itself at once.
      checked: { current: boolean };
    };

const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

// The manifest, its reader and the published digests, read once per attempt.
function usePack(attempt: number): [Pack, (kind: StateKind) => void] {
  const [pack, setPack] = useState<Pack>({ phase: 'loading' });
  useEffect(() => {
    setPack({ phase: 'loading' });
    let live = true;
    void (async () => {
      const state = await loadManifest();
      if (!live) return;
      if (state.kind !== 'ready') {
        setPack({ phase: 'unavailable', kind: state.kind });
        return;
      }
      let digests: EvalDigests | null = null;
      // The published digests are read through the same per-file check as every other file; a file
      // that parses to nothing means no published digests (D-06).
      if (state.manifest.files.some((file) => file.name === DIGESTS_FILE)) {
        const file = await loadPackFile(state.manifest, DIGESTS_FILE);
        if (!live) return;
        if (file.kind !== 'ready') {
          setPack({ phase: 'unavailable', kind: file.kind });
          return;
        }
        digests = parseDigests(file.text);
      }
      setPack({
        phase: 'ready',
        reader: createPackReader(state.manifest),
        cache: createLabCache<PairRun>(),
        digests,
        checked: { current: false },
      });
    })();
    return () => {
      live = false;
    };
  }, [attempt]);
  return [pack, (kind) => setPack({ phase: 'unavailable', kind })];
}

// The view's pairs, replayed one at a time, lead first (§11 L8), each through the shared pairing core
// and the result cache: cached pairs show at once, the rest replay, and a newer view or "Replay
// again" supersedes the replays in flight, whose results never reach the view.
function useReplays(
  pack: Pack,
  view: LabView,
  all: boolean,
  replay: number,
  onUnavailable: (kind: StateKind) => void,
): { pairs: Readonly<Record<string, PairState>>; stamps: RecordingStamps | null } {
  const [pairs, setPairs] = useState<Readonly<Record<string, PairState>>>({});
  const [stamps, setStamps] = useState<RecordingStamps | null>(null);
  const replayed = useRef(replay);
  useEffect(() => {
    if (pack.phase !== 'ready') return;
    const { reader, cache, checked } = pack;
    cache.supersede();
    const bypass = replayed.current !== replay;
    replayed.current = replay;
    const list = viewPairs(view, all);
    const kept = (pair: PairName) => (bypass ? undefined : cache.get(pair.policy, pair.run));
    setPairs(
      Object.fromEntries(
        list.map((pair) => {
          const run = kept(pair);
          return [pairKey(pair), run === undefined ? { kind: 'waiting' } : { kind: 'done', run }];
        }),
      ),
    );
    const first = list.map(kept).find((run) => run !== undefined);
    if (first !== undefined) setStamps(first.stamps);
    let live = true;
    const set = (key: string, pair: PairState) => {
      if (live) setPairs((current) => ({ ...current, [key]: pair }));
    };
    const update = (key: string, change: (before: PairState | undefined) => PairState | null) => {
      if (!live) return;
      setPairs((current) => {
        const next = change(current[key]);
        return next === null ? current : { ...current, [key]: next };
      });
    };
    if (list.some((pair) => kept(pair) === undefined))
      announce(`Replaying ${viewArms(view, all).length} policies from the recorded outputs.`);
    void (async () => {
      for (const pair of list) {
        if (!live) return;
        if (kept(pair) !== undefined) continue;
        const key = pairKey(pair);
        // After the first pair the files are checked, so a pair starting names itself at once.
        if (checked.current) set(key, { kind: 'running', settled: 0, total: 0, series: [] });
        try {
          const run = await cache.run(
            pair.policy,
            pair.run,
            (signal) =>
              runPair({
                reader,
                ...pair,
                signal,
                onReady: (ready) => {
                  if (signal.aborted || !live) return;
                  setStamps(ready.stamps);
                  set(key, { kind: 'running', settled: 0, total: ready.total, series: [] });
                },
                onProgress: (settled, total) =>
                  !signal.aborted &&
                  update(key, (before) => ({
                    kind: 'running',
                    settled,
                    total,
                    series: before?.kind === 'running' ? before.series : [],
                  })),
                // Once per animation frame, from the tickets settled so far: the line grows. Under
                // reduced motion each line is drawn once, when its arm finishes (§18).
                onFrame: (series) =>
                  !signal.aborted &&
                  !reducedMotion() &&
                  update(key, (before) =>
                    before?.kind === 'running' ? { ...before, series } : null,
                  ),
              }),
            { bypass },
          );
          if (run === null || !live) return;
          checked.current = true;
          set(key, { kind: 'done', run });
        } catch (error) {
          if (!live) return;
          const kind = failureOf(error);
          if (kind === 'unreachable' || kind === 'mismatch') {
            onUnavailable(kind);
            return;
          }
          checked.current = true;
          if (kind !== null) set(key, { kind: 'failed', failure: kind });
        }
      }
    })();
    return () => {
      live = false;
      cache.supersede();
    };
  }, [pack, view, all, replay]);
  return { pairs, stamps };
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

// "Update ready", as on every page: it opens the update notice (E6).
const UPDATE_ITEM: StripItem = {
  id: 'update',
  text: 'Update ready',
  tone: 'ink',
  marked: false,
  dot: false,
  action: { kind: 'open-update' },
};

const doneReport = (pair: PairState | undefined): MeasuredReport | null =>
  pair?.kind === 'done' ? pair.run.report : null;

const localCount = (report: MeasuredReport): number => report.series.filter(answeredLocally).length;

const callTotal = (report: MeasuredReport): number =>
  report.cloud.calls.triage + report.cloud.calls.shadow + report.cloud.calls.cue;

function stationTicket(series: readonly SeriesPoint[]): number | null {
  const index = series.findIndex(
    (point) => point.triageBound !== null && point.triageBound >= LAB_POLICY.tau,
  );
  return index === -1 ? null : index + 1;
}

const factsOf = (report: MeasuredReport): RunFacts => ({
  local: localCount(report),
  total: report.series.length,
  station: stationTicket(report.series),
  triage: { agree: report.groups.triage.agree, n: report.groups.triage.n },
});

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

// The figure's text (§10.2): in arrival order the lead's sentence once it finishes, then each
// baseline's once it does, Prefer on device before Always cloud; on a run view, the run against
// Ratchet in arrival order once both have finished.
function summaryOf(view: LabView, views: readonly ArmView[]): string | null {
  const lead = views[0];
  const report = lead === undefined ? null : doneReport(lead.pair);
  if (lead === undefined || report === null) return null;
  const needed = neededText(LAB_POLICY.tau);
  if (view !== 'stream') {
    const reference = doneReport(views[1]?.pair);
    return reference === null
      ? null
      : runSummary(view, factsOf(report), factsOf(reference), needed);
  }
  const last = report.series.at(-1);
  if (last === undefined) return null;
  const window = Math.min(last.index + 1, 50);
  const opening = summarySentence({
    name: lead.curve.name,
    local: localCount(report),
    total: report.series.length,
    needed,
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

// Each shown arm's fingerprint against the published evaluation's (D-06): how many match and which
// differ. An arm the digests don't list is not counted.
function compareDigests(
  digests: EvalDigests | null,
  views: readonly ArmView[],
): { matched: number; differs: string[] } {
  if (digests === null) return { matched: 0, differs: [] };
  let matched = 0;
  const differs: string[] = [];
  for (const item of views) {
    if (item.pair.kind !== 'done') continue;
    const published = digests.pairs.find(
      (entry) => entry.policy === item.arm.policy && entry.run === item.arm.run,
    );
    if (published === undefined) continue;
    if (published.events === item.pair.run.digest) matched += 1;
    else differs.push(item.name);
  }
  return { matched, differs };
}

// The rows a finished arm prints, by id; R7 holds its skeleton until Always cloud's replay is known,
// and R9 until the held-out pair is. A held-out pair that failed says so in R9 (E25).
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
              pre: failedCopy(frozen.failure).first,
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

// E25 in a sheet (§16): what failed, that the other policies are unaffected, and "Replay again" for
// an internal error (a missing recording would miss again).
function Failure({ failure, onReplay }: { failure: 'miss' | 'error'; onReplay(): void }) {
  const copy = failedCopy(failure);
  return (
    <div class="notice notice-caution" role="status">
      <p>
        <strong class="notice-first">{copy.first}</strong> {copy.rest}
      </p>
      {copy.action !== null && (
        <button type="button" class="button button-secondary" onClick={onReplay}>
          {copy.action}
        </button>
      )}
    </div>
  );
}

export function Lab() {
  const surface = surfaceHint(location.search);
  const layout = useLayout();
  const [attempt, setAttempt] = useState(0);
  const [{ view, all }, setChoice] = useState(() => viewFromSearch(location.search));
  const [replay, setReplay] = useState(0);
  const [pack, setUnavailable] = usePack(attempt);
  const { pairs, stamps } = useReplays(pack, view, all, replay, setUnavailable);
  const online = useOnline();
  const [emphasis, setEmphasis] = useState<string | null>(null);
  // A waiting update: the strip says so, and its notice opens from there (§7.2, §11 L3).
  const [updateOpened, setUpdateOpened] = useState(false);
  const update = updateNotice(
    {
      updateReady: swUpdate.updateReady.value,
      updateOpened,
      updateFailed: swUpdate.failed.value,
    },
    false,
  );
  const stripItems = [
    ...(online ? [] : [OFFLINE_ITEM]),
    ...(swUpdate.updateReady.value ? [UPDATE_ITEM] : []),
  ];
  // Reconnecting after the replay data couldn't be reached fetches it once more, by itself.
  const wasUnreachable = pack.phase === 'unavailable' && pack.kind === 'unreachable';
  const [seenOffline, setSeenOffline] = useState(false);
  useEffect(() => {
    if (!online) setSeenOffline(true);
    else if (seenOffline && wasUnreachable) {
      setSeenOffline(false);
      setAttempt((count) => count + 1);
    }
  }, [online, seenOffline, wasUnreachable]);
  // The URL keeps step with the run and the other five (§7.1).
  const choose = (next: { view: LabView; all: boolean }) => {
    setChoice(next);
    setEmphasis(null);
    history.replaceState(
      history.state,
      '',
      `${location.pathname}${searchFor(location.search, next.view, next.all)}${location.hash}`,
    );
  };
  const arms = viewArms(view, all);
  const list = viewPairs(view, all);
  const views = armViews(view, arms, pairs);
  const main = views.filter((item) => item.arm.role !== 'other');
  const others = views.filter((item) => item.arm.role === 'other');
  const ready = pack.phase === 'ready';
  const running =
    pack.phase === 'loading' ||
    (ready &&
      list.some((pair) => {
        const at = pairs[pairKey(pair)];
        return at === undefined || at.kind === 'waiting' || at.kind === 'running';
      }));
  const digests = pack.phase === 'ready' ? pack.digests : null;
  const { matched, differs } = compareDigests(digests, views);
  const failed = views.filter((item) => item.pair.kind === 'failed').map((item) => item.name);
  const runningPair = list.find((pair) => pairs[pairKey(pair)]?.kind === 'running');
  const runningState = runningPair === undefined ? undefined : pairs[pairKey(runningPair)];
  const status =
    pack.phase === 'unavailable'
      ? null
      : pack.phase === 'loading' || runningPair === undefined
        ? running
          ? STATUS_LOADING
          : doneStatus({ failed, differs, matched })
        : replayingStatus(
            runningPair.run === 'frozen'
              ? replayingHeldOut(POLICY_LABELS[runningPair.policy])
              : POLICY_LABELS[runningPair.policy],
            runningState?.kind === 'running' ? runningState.settled + 1 : 1,
            runningState?.kind === 'running' ? runningState.total : 0,
          );
  const done = ready && !running;
  const allMatch = done && differs.length === 0 && matched > 0 && failed.length === 0;
  const summary = summaryOf(view, main);
  const baseline = doneReport(pairs[pairKey(BASELINE)]);
  const anyReport = views.map((item) => doneReport(item.pair)).find((report) => report !== null);
  const priceDate = priceDateOf(anyReport?.cloud.pricedAt ?? null);
  const span = stamps === null ? null : spanOf(stamps.start?.at ?? null, stamps.end?.at ?? null);
  const callValues =
    baseline === null
      ? {}
      : {
          base: String(callTotal(baseline)),
          r: String(callTotal(baseline) - baseline.series.length),
          s: String(LAB_POLICY.cloudDeadlineMs / 1000),
          ...(priceDate === null ? {} : { priceDate }),
        };
  // Said once each time a view finishes, also when it is served from the cache (§17).
  const leadReport = doneReport(views[0]?.pair);
  const said = useRef('');
  useEffect(() => {
    if (!done || leadReport === null) return;
    const key = `${attempt}|${view}|${all}|${replay}`;
    if (said.current === key) return;
    said.current = key;
    announce(
      doneAnnouncement(localCount(leadReport), leadReport.series.length, allMatch ? matched : 0),
    );
  }, [done, leadReport, attempt, view, all, replay, allMatch, matched]);
  const workspaceHref = navLinks('lab', surface)[0]?.href ?? '/app';
  const onReplay = () => setReplay((count) => count + 1);
  const reference = doneReport(pairs[pairKey({ policy: 'ratchet', run: 'stream' })]);
  const sheet = (item: ArmView, compact: boolean) => (
    <ArmSheet
      key={item.key}
      policy={item.arm.policy}
      run={item.arm.run}
      pairKey={item.key}
      name={item.name}
      style={item.curve.style}
      compact={compact}
      level={compact ? 3 : 2}
      progress={
        item.pair.kind === 'done'
          ? { state: 'done', run: orderLabel(view, item.arm.role) }
          : item.pair.kind === 'running'
            ? { state: 'replaying', ticket: item.pair.settled + 1, total: item.pair.total }
            : { state: 'waiting' }
      }
      heads={rowHeads(item.arm.policy, view)}
      rows={rowsOf(view, item, pairs)}
      failure={
        item.pair.kind === 'failed' ? (
          <Failure failure={item.pair.failure} onReplay={onReplay} />
        ) : undefined
      }
      multiple={
        compact ? (
          <SmallMultiple
            name={item.name}
            series={item.curve.series}
            reference={reference?.series ?? []}
            shift={hasShift(view)}
            total={300}
            done={item.curve.done && reference !== null}
          />
        ) : undefined
      }
      digest={item.pair.kind === 'done' ? item.pair.run.digest : undefined}
      values={callValues}
      onEmphasis={setEmphasis}
    />
  );
  const tableRows = views.flatMap((item) => {
    const report = doneReport(item.pair);
    if (report === null || item.row === null) return [];
    const cells = tableCells({
      policy: item.arm.policy,
      view,
      report,
      row: item.row,
      compared: baseline !== null,
      priceDate: priceDateOf(report.cloud.pricedAt),
    });
    const frozen = pairs[pairKey({ policy: item.arm.policy, run: 'frozen' })];
    return [
      {
        key: item.key,
        name: item.name,
        ...cells,
        heldOut: item.arm.heldOut && frozen?.kind === 'done' ? heldOutCells(item.row) : null,
      },
    ];
  });
  const notice = differsNotice(differs);
  return (
    <>
      {/* The lab never probes Nano or attaches the runtime, so the strip has no on-device item. */}
      <StatusStrip
        items={stripItems}
        page="lab"
        surface={surface}
        onOpenUpdate={() => setUpdateOpened(true)}
      />
      <main class="lab" aria-busy={running}>
        <header class="lab-head">
          <h1 class="lab-title">{LAB_TITLE}</h1>
          <p class="lab-description">{LAB_DESCRIPTION}</p>
          {pack.phase !== 'unavailable' && (
            <p class="lab-playing">
              {stamps === null ? (
                PLAYING_LOADING
              ) : (
                <>
                  <strong>{PLAYING_LEAD}</strong>
                  {playingRest(stamps)}
                  <TermHelp term="Recorded replay" values={span === null ? {} : { span }} />
                </>
              )}
            </p>
          )}
          {status !== null && (
            <p class="lab-status">
              <span class="lab-status-text">{status}</span>
              {allMatch && <TermHelp term="Matches the published evaluation" />}
            </p>
          )}
        </header>
        {pack.phase === 'unavailable' ? (
          <StateCard
            kind={pack.kind}
            online={online}
            workspaceHref={workspaceHref}
            onRetry={() => setAttempt((count) => count + 1)}
          />
        ) : (
          <>
            <LabControls
              view={view}
              all={all}
              running={running}
              onView={(next) => choose({ view: next, all })}
              onAll={(next) => choose({ view, all: next })}
              onReplay={onReplay}
            />
            {update !== null && (
              <NoticeStack
                notices={[update]}
                onAction={(notice) => {
                  if (notice.action === 'update') void swUpdate.reload();
                }}
              />
            )}
            {done && differs.length > 0 && (
              <div class="notice notice-caution lab-notice" role="status">
                <p>
                  <strong class="notice-first">{notice.first}</strong> {notice.rest}
                </p>
                <button
                  type="button"
                  class="button button-secondary"
                  onClick={() => location.reload()}
                >
                  {notice.action}
                </button>
              </div>
            )}
            <LearningCurve
              arms={main.map((item) => item.curve)}
              view={view}
              runLabel={viewLabel(view)}
              total={300}
              needed={LAB_POLICY.tau}
              summary={summary}
              emphasis={emphasis}
              onEmphasis={setEmphasis}
            />
            <div class={`arm-sheets is-${main.length}`}>
              {main.map((item) => sheet(item, false))}
            </div>
            {others.length > 0 && (
              <section class="lab-others" aria-labelledby="lab-others-title">
                <h2 id="lab-others-title" class="card-title">
                  {OTHERS_HEADING}
                </h2>
                <p class="lab-others-legend">{MULTIPLES_LEGEND}</p>
                <div class="arm-sheets is-compact">{others.map((item) => sheet(item, true))}</div>
                <OthersTable
                  arms={others.map((item) => ({
                    key: item.key,
                    name: item.name,
                    series: item.curve.series,
                    asksNano: item.curve.style !== 'cloud',
                  }))}
                />
              </section>
            )}
            {layout === 'tab' && (
              <OutcomeTables
                rows={tableRows}
                runLabel={viewLabel(view)}
                heldOut={view === 'stream'}
              />
            )}
          </>
        )}
        {ready && stamps !== null && (
          <MethodCard
            stamps={stamps}
            pricedAt={anyReport?.cloud.pricedAt ?? null}
            preferShown={arms.some((arm) => arm.policy === 'firebase-default')}
            checked={checkedText(allMatch ? matched : 0)}
            baseline={
              baseline === null
                ? null
                : {
                    calls: callTotal(baseline),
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
