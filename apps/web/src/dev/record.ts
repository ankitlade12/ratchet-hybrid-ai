import {
  cleanTicket,
  createLabRun,
  createRealClock,
  LAB_POLICY,
  type LabTicket,
  type ModelAdapter,
  type PolicyName,
  parseRecords,
  type RecordingRecord,
  sha256Hex,
  type TicketEvent,
  ticketText,
} from '@ratchet/router';
import { GoogleAIBackend, getAI } from 'firebase/ai';
import { createLiveModelAdapter } from '../adapters/live-model.ts';
import { getFirebase } from '../platform/firebase.ts';
import { loadLiveCheckTickets, runDeadlineCheck, runOverlapCheck } from './live-checks.ts';
import { recordCloud } from './record-cloud.ts';
import { createRecordingTee } from './recording-tee.ts';
import {
  cloudRequestsFor,
  failureStop,
  LAB_SEED,
  lockVersions,
  nextRun,
  type ProgressState,
  type PromptsLock,
  RUN_ORDER,
  type RunName,
  runSpec,
  SHUFFLE_SEED,
  shuffleIds,
  smokeIds,
  stuckStop,
} from './run-plan.ts';

export type DatasetTicket = LabTicket & { cleanedHash: string };
export type Progress = {
  run: RunName;
  policy: PolicyName;
  ticketIds: string[];
  done: number;
  total: number;
  complete: boolean;
  stopped: string | null;
  startedAt: string;
  updatedAt: string;
  chrome: string;
  versionKeys: ReturnType<typeof lockVersions>['versionKeys'];
  promptVersion: string;
  seed: number;
  spendUsd: number;
  shuffleSeed: number;
  starts: { at: string; done: number }[];
};
export type RecordStore = {
  read(run: string, file: string, format?: 'json' | 'jsonl'): Promise<string>;
  put(run: string, file: string, value: unknown): Promise<void>;
  append(run: string, file: string, value: unknown): Promise<void>;
};
export function devStore(fetcher: typeof fetch = fetch): RecordStore {
  async function write(method: 'put' | 'append', run: string, file: string, value: unknown) {
    const response = await fetcher(`/dev-api/${method}?${new URLSearchParams({ run, file })}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(value),
    });
    if (!response.ok) throw new Error(`dev-api ${method} ${run}/${file}: HTTP ${response.status}`);
  }
  return {
    async read(run, file, format = 'jsonl') {
      const response = await fetcher(`/dev-api/read?${new URLSearchParams({ run, file, format })}`);
      if (!response.ok) throw new Error(`dev-api read ${run}/${file}: HTTP ${response.status}`);
      return response.text();
    },
    put: (run, file, value) => write('put', run, file, value),
    append: (run, file, value) => write('append', run, file, value),
  };
}

export function requestedRuns(search: URLSearchParams): {
  runs: RunName[];
  night: boolean;
  limit: number | null;
} {
  const names = search.has('runs') ? (search.get('runs') ?? '').split(',') : [...RUN_ORDER];
  if (
    names.some((name) => ![...RUN_ORDER, 'smoke', 'smoke-cloud'].includes(name)) ||
    new Set(names).size !== names.length
  ) {
    throw new Error('runs must be a comma-separated list of distinct recording run names');
  }
  const limit = search.has('limit') ? Number(search.get('limit')) : null;
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1))
    throw new Error('limit must be a positive integer');
  return { runs: names as RunName[], night: !search.has('runs'), limit };
}

function parseProgress(text: string, run: RunName): Progress | undefined {
  if (!text) return undefined;
  let value: Progress;
  try {
    value = JSON.parse(text) as Progress;
  } catch {
    throw new Error(`Invalid progress JSON for ${run}`);
  }
  if (
    value?.run !== run ||
    !Array.isArray(value.ticketIds) ||
    !value.ticketIds.every((id) => typeof id === 'string') ||
    !Number.isSafeInteger(value.done) ||
    value.done < 0 ||
    !Number.isSafeInteger(value.total) ||
    value.done > value.total ||
    value.total !== value.ticketIds.length ||
    typeof value.policy !== 'string' ||
    typeof value.chrome !== 'string' ||
    typeof value.promptVersion !== 'string' ||
    typeof value.startedAt !== 'string' ||
    typeof value.updatedAt !== 'string' ||
    !Number.isSafeInteger(value.seed) ||
    !Number.isSafeInteger(value.shuffleSeed) ||
    !['triage', 'urgency', 'draft'].every(
      (group) => typeof value.versionKeys?.[group as keyof Progress['versionKeys']] === 'string',
    ) ||
    typeof value.complete !== 'boolean' ||
    (value.stopped !== null && typeof value.stopped !== 'string') ||
    !Array.isArray(value.starts) ||
    !value.starts.every(
      (start) => typeof start.at === 'string' && Number.isSafeInteger(start.done),
    ) ||
    !Number.isFinite(value.spendUsd) ||
    value.spendUsd < 0
  )
    throw new Error(`Invalid progress for ${run}`);
  return value;
}

export async function verifyDataset(tickets: DatasetTicket[]): Promise<void> {
  const ids = new Set<string>();
  for (const ticket of tickets) {
    if (
      !ticket ||
      typeof ticket.id !== 'string' ||
      typeof ticket.subject !== 'string' ||
      typeof ticket.body !== 'string' ||
      !ticket.gold ||
      ids.has(ticket.id)
    )
      throw new Error('Dataset contains an invalid or duplicate ticket');
    ids.add(ticket.id);
    if (
      (await sha256Hex(cleanTicket(ticketText(ticket.subject, ticket.body)))) !== ticket.cleanedHash
    ) {
      throw new Error(`cleanedHash mismatch for ${ticket.id}`);
    }
  }
}

export async function recordSession(options: {
  stream: DatasetTicket[];
  frozen: DatasetTicket[];
  lock: PromptsLock | null;
  env: { teacherModelId: string; chromeMajor: string; browserBrand: string };
  runs: RunName[];
  night: boolean;
  limit: number | null;
  store: RecordStore;
  live: () => ModelAdapter;
  status: (message: string) => void;
  visibility: () => string;
}): Promise<void> {
  const { store, runs, stream, frozen } = options;
  await verifyDataset([...stream, ...frozen]);
  if (!options.lock && runs.some((name) => name !== 'smoke' && name !== 'smoke-cloud'))
    throw new Error('prompts-lock is missing; freeze prompts before recording real runs');
  const versions = lockVersions(options.lock, options.env);
  const policy = {
    ...LAB_POLICY,
    promptVersion: versions.promptVersion,
    cloudModelId: options.env.teacherModelId,
  };
  const progress: Partial<Record<RunName, Progress>> = {};
  const states: Partial<Record<RunName, ProgressState>> = {};
  const loaded = new Set<RunName>();
  async function loadProgress(name: RunName): Promise<Progress | undefined> {
    if (loaded.has(name)) return progress[name];
    if (states[name]?.stopped) throw new Error(`Unusable progress for ${name}`);
    let failureMarker = false;
    try {
      failureMarker = Boolean(await store.read(name, 'progress-failure', 'json'));
      if (failureMarker)
        throw new Error(
          'Persisted progress failure; restore original metadata or use an empty namespace',
        );
      const saved = parseProgress(await store.read(name, 'progress', 'json'), name);
      if (!saved && (await store.read(name, 'records')).trim())
        throw new Error(
          'Existing recordings without progress; restore original metadata or use an empty namespace',
        );
      if (saved) {
        progress[name] = saved;
        states[name] = saved;
      }
      loaded.add(name);
      return saved;
    } catch (error) {
      const failed = { complete: false, stopped: failureStop(error) };
      states[name] = failed;
      // Preserve the original progress bytes, and never label unproven records with new versions.
      if (!failureMarker) await store.put(name, 'progress-failure', failed).catch(() => {});
      throw error;
    }
  }
  let current: Progress | undefined;
  let heartbeatFailure: unknown;
  let sessionAbort = new AbortController();
  let cloudStopped = false;
  let live: ModelAdapter | undefined;
  const getLive = () => (live ??= options.live());
  // Serializing writes here also orders the fetch requests from four concurrent workers.
  let writes: Promise<void> = Promise.resolve();
  function save(value: Progress): Promise<void> {
    value.updatedAt = new Date().toISOString();
    const snapshot = structuredClone(value);
    const work = writes.then(() => store.put(value.run, 'progress', snapshot));
    writes = work.catch(() => {});
    return work;
  }
  async function heartbeat() {
    if (!current) return;
    await store.put('night', 'heartbeat', {
      at: new Date().toISOString(),
      run: current.run,
      done: current.done,
      visibilityState: options.visibility(),
    });
  }
  const timer = setInterval(() => {
    const target = current;
    const controller = sessionAbort;
    void heartbeat().catch((error) => {
      if (current !== target) return;
      heartbeatFailure = error;
      controller.abort(error);
    });
  }, 60000);
  function checkHeartbeat() {
    if (heartbeatFailure !== undefined) throw heartbeatFailure;
  }
  async function stop(p: Progress, reason: string) {
    p.stopped = reason;
    if (runSpec(p.run).cloud === 'live') cloudStopped = true;
    await save(p);
  }
  function ordered(name: RunName): DatasetTicket[] {
    const order = runSpec(name).order;
    let tickets =
      order === 'all'
        ? [...stream, ...frozen]
        : order === 'frozen'
          ? frozen
          : order === 'shuffled'
            ? shuffleIds(stream, SHUFFLE_SEED)
            : order === 'smoke'
              ? smokeIds(stream).map(
                  (id) => stream.find((ticket) => ticket.id === id) as DatasetTicket,
                )
              : stream;
    if (options.limit !== null) tickets = tickets.slice(0, options.limit);
    return tickets;
  }
  async function bugs(name: RunName, events: TicketEvent[], rebuilding = false) {
    for (const event of events)
      if (event.type === 'error.bug') {
        await store.append(name, 'bugs', event);
        if (rebuilding) throw new Error('Frozen rebuild encountered error.bug');
      }
  }
  async function deviceRun(name: RunName, tickets: DatasetTicket[], p: Progress) {
    const own = parseRecords(await store.read(name, 'records'));
    const streamRecords =
      name === 'frozen'
        ? parseRecords(await store.read('stream', 'records'))
        : new Map<string, RecordingRecord>();
    const cloud =
      runSpec(name).cloud === 'recorded'
        ? parseRecords(await store.read('cloud', 'records'))
        : new Map<string, RecordingRecord>();
    const device = new Map([...streamRecords, ...own]);
    const byId = new Map([...stream, ...frozen].map((ticket) => [ticket.id, ticket]));
    let rebuilding = name === 'frozen';
    let completed = 0;
    let writeFailure: unknown;
    const onTicket = async (_id: string, events: TicketEvent[]) => {
      if (writeFailure !== undefined) throw writeFailure;
      checkHeartbeat();
      await bugs(name, events, rebuilding);
      if (rebuilding) return;
      p.done = Math.max(p.done, ++completed);
      await save(p);
      options.status(`${name}: ${p.done}/${p.total}`);
    };
    function make(policyName: PolicyName) {
      return createLabRun({
        tickets,
        records: { device, cloud },
        policy: policyName,
        seed: LAB_SEED,
        versionKeys: versions.versionKeys,
        onTicket,
        makeAdapter: (clock, recorded) => {
          const tee = createRecordingTee({
            live: getLive(),
            run: name,
            existing: { device, cloud },
            cloudMode: runSpec(name).cloud === 'recorded' ? 'recorded' : 'off',
            clock,
            cleanedHashOf: (id) => {
              const ticket = byId.get(id);
              if (!ticket) throw new Error('Unknown recording ticket');
              return ticket.cleanedHash;
            },
            append: async (record) => {
              try {
                await store.append(name, 'records', record);
              } catch (error) {
                writeFailure = error;
                throw error;
              }
            },
          });
          // Frozen reconstruction must never fill a missing stream key with a live call.
          return {
            kind: 'live',
            availability: () => tee.availability(),
            generate: (request, io) =>
              rebuilding && request.tier === 'device'
                ? recorded.generate(request, io)
                : tee.generate(request, io),
          };
        },
      });
    }
    const lab = make(runSpec(name).policy);
    if (name === 'frozen') {
      const prior = progress.stream;
      if (!prior?.complete || prior.stopped)
        throw new Error('Frozen run requires a completed stream bank');
      if (
        prior.seed !== LAB_SEED ||
        JSON.stringify(prior.versionKeys) !== JSON.stringify(versions.versionKeys)
      )
        throw new Error('Stream bank versions or seed changed');
      const rebuildTickets = prior.ticketIds.map((id) => {
        const ticket = byId.get(id);
        if (!ticket) throw new Error('Stream bank ticket is missing');
        return ticket;
      });
      await lab.run(rebuildTickets);
      rebuilding = false;
      await lab.run(tickets, { fixedBank: true });
      await make('firebase-default').run(tickets, { fixedBank: true });
    } else await lab.run();
  }
  try {
    for (let name = nextRun(states, runs); name !== null; name = nextRun(states, runs)) {
      const tickets = ordered(name);
      const now = new Date().toISOString();
      const ids = tickets.map((ticket) => ticket.id);
      // Frozen's recorded order includes both the few-shot and zero-shot passes.
      const ticketIds = name === 'frozen' ? [...ids, ...ids] : ids;
      let canSaveProgress = false;
      let p: Progress = {
        run: name,
        policy: runSpec(name).policy,
        ticketIds,
        done: 0,
        total: ticketIds.length,
        complete: false,
        stopped: null,
        startedAt: now,
        updatedAt: now,
        chrome: `${options.env.browserBrand} ${options.env.chromeMajor}`,
        ...versions,
        seed: LAB_SEED,
        spendUsd: 0,
        shuffleSeed: SHUFFLE_SEED,
        starts: [],
      };
      current = undefined;
      heartbeatFailure = undefined;
      sessionAbort = new AbortController();
      try {
        const saved = await loadProgress(name);
        if (saved) p = saved;
        progress[name] = p;
        states[name] = p;
        current = p;
        if (p.complete || p.stopped) continue;
        canSaveProgress = true;
        if (
          JSON.stringify(p.ticketIds) !== JSON.stringify(ticketIds) ||
          JSON.stringify(p.versionKeys) !== JSON.stringify(versions.versionKeys) ||
          p.policy !== runSpec(name).policy ||
          p.seed !== LAB_SEED ||
          p.shuffleSeed !== SHUFFLE_SEED ||
          p.total !== ticketIds.length
        )
          throw new Error('Resume metadata changed (order, policy, seed or versions)');
        const cloudMode = runSpec(name).cloud;
        if (cloudMode === 'live') {
          await loadProgress('cloud');
          await loadProgress('smoke-cloud');
          cloudStopped ||= Boolean(states.cloud?.stopped || states['smoke-cloud']?.stopped);
        }
        if (cloudMode === 'recorded') {
          await loadProgress('cloud');
          if (states.cloud?.stopped) continue;
        }
        const dependency = name === 'frozen' ? 'stream' : cloudMode === 'recorded' ? 'cloud' : null;
        if (dependency) {
          const prior = await loadProgress(dependency);
          if (!prior?.complete || prior.stopped)
            throw new Error(`${name} requires completed ${dependency} progress`);
          if (
            prior.seed !== LAB_SEED ||
            JSON.stringify(prior.versionKeys) !== JSON.stringify(versions.versionKeys)
          )
            throw new Error(`${dependency} versions or seed changed`);
        }
        const stuck = stuckStop(p.starts, p.done, p.total);
        if (stuck) {
          await stop(p, stuck);
          continue;
        }
        if (runSpec(name).cloud === 'live' && cloudStopped) {
          await stop(p, 'cloud stopped earlier in this session');
          continue;
        }
        p.starts.push({ at: now, done: p.done });
        await save(p);
        options.status(`${name}: ${p.done}/${p.total}`);
        await heartbeat();
        if (runSpec(name).cloud === 'live') {
          const prepared = await Promise.all(
            tickets.map(async (ticket) => ({
              ...ticket,
              requests: await cloudRequestsFor(ticket, policy, sha256Hex),
            })),
          );
          const existing = parseRecords(await store.read(name, 'records'));
          let completed = 0;
          await recordCloud({
            run: name,
            tickets: prepared,
            existing,
            live: getLive(),
            clock: createRealClock(),
            signal: sessionAbort.signal,
            spendUsd: p.spendUsd,
            append: (record) => store.append(name, 'records', record),
            onSpend: async (spend) => {
              p.spendUsd = spend;
              await save(p);
            },
            onTicket: async (_id, spend) => {
              checkHeartbeat();
              p.done = Math.max(p.done, ++completed);
              p.spendUsd = spend;
              await save(p);
              options.status(`${name}: ${p.done}/${p.total}`);
            },
            stop: (reason) => stop(p, reason),
          });
        } else await deviceRun(name, tickets, p);
        if (!p.stopped) {
          p.complete = true;
          p.done = p.total;
          await save(p);
        }
      } catch (error) {
        const reason = failureStop(error);
        p.complete = false;
        p.stopped = reason;
        states[name] = p;
        if (runSpec(name).cloud === 'live') cloudStopped = true;
        options.status(`${name} stopped: ${reason}`);
        // Keep the stopped state in memory even when the dev writer is unavailable.
        if (canSaveProgress) await save(p).catch(() => {});
        await store.append(name, 'bugs', { at: new Date().toISOString(), reason }).catch(() => {});
      }
    }
    if (options.night) {
      await store.put('night', 'done', {
        at: new Date().toISOString(),
        complete: runs.filter((name) => states[name]?.complete),
        stopped: runs
          .filter((name) => states[name]?.stopped)
          .map((run) => ({ run, reason: states[run]?.stopped })),
        blocked: runs.filter(
          (name) =>
            !states[name]?.complete &&
            !states[name]?.stopped &&
            runSpec(name).cloud === 'recorded' &&
            states.cloud?.stopped,
        ),
      });
    }
    const completed = runs.filter((name) => states[name]?.complete).length;
    options.status(
      `Session finished: ${completed}/${runs.length} runs complete. Stopped and blocked runs remain recorded in progress.`,
    );
  } finally {
    clearInterval(timer);
  }
}

export async function withRecorderLock(
  locks: Pick<LockManager, 'request'>,
  store: RecordStore,
  href: string,
  run: () => Promise<void>,
): Promise<boolean> {
  return locks.request('ratchet:recorder', { ifAvailable: true }, async (lock) => {
    if (!lock) {
      await store.put('night', 'recorder-busy', { at: new Date().toISOString(), href });
      return false;
    }
    await run();
    return true;
  });
}

async function startPage() {
  const output = document.getElementById('status');
  const status = (message: string) => {
    if (output) output.textContent = message;
  };
  const search = new URLSearchParams(location.search);
  const check = search.get('check');
  if (check !== null) {
    const store = devStore();
    status('Running live check…');
    try {
      if (check !== 'overlap' && check !== 'deadline') throw new Error('Unknown live check');
      const options = {
        tickets: await loadLiveCheckTickets(),
        live: createLiveModelAdapter({
          ai: getAI(getFirebase().app, { backend: new GoogleAIBackend() }),
        }),
        write: (name: string, result: unknown) => store.put('checks', name, result),
      };
      const result =
        check === 'overlap' ? await runOverlapCheck(options) : await runDeadlineCheck(options);
      status(`${check}: ${result.pass ? 'pass' : 'fail'} (${result.failures.length} failures)`);
    } catch (error) {
      // Redacted like every recording stop. Only the two known names ever name a result file.
      const reason = `Live check could not start: ${failureStop(error)}`;
      if (check === 'overlap' || check === 'deadline')
        await store
          .put('checks', check, {
            at: new Date().toISOString(),
            pass: false,
            failures: [reason],
            events: [],
          })
          .catch(() => {});
      status(reason);
    }
    return;
  }
  if (search.get('autorun') !== '1') return;
  status('Checking recorder lock and dataset…');
  try {
    const selection = requestedRuns(new URLSearchParams(location.search));
    if (!navigator.locks) throw new Error('Web Locks unavailable; use Chrome on localhost');
    const store = devStore();
    const acquired = await withRecorderLock(
      navigator.locks,
      store,
      `${location.origin}${location.pathname}`,
      async () => {
        async function dataset(url: string) {
          const response = await fetch(url);
          if (!response.ok) throw new Error(`Dataset unavailable: HTTP ${response.status}`);
          const data = (await response.json()) as { tickets?: DatasetTicket[] };
          if (!Array.isArray(data.tickets)) throw new Error('Invalid dataset file');
          return data.tickets;
        }
        const stream = await dataset('/datasets/ratchet-tickets-300.json');
        const frozen = await dataset('/datasets/frozen-30.json');
        const response = await fetch('/dev-api/fixture?name=prompts-lock');
        if (!response.ok && response.status !== 404)
          throw new Error(`prompts-lock unavailable: HTTP ${response.status}`);
        const lock = response.status === 404 ? null : ((await response.json()) as PromptsLock);
        const data = (
          navigator as Navigator & {
            userAgentData?: { brands: { brand: string; version: string }[] };
          }
        ).userAgentData;
        const chrome =
          data?.brands.find((item) => item.brand === 'Google Chrome') ??
          data?.brands.find((item) => /Chrom/.test(item.brand));
        if (!chrome)
          throw new Error('Chrome version metadata unavailable; use Chrome on localhost');
        await recordSession({
          stream,
          frozen,
          lock,
          ...selection,
          store,
          env: {
            teacherModelId: LAB_POLICY.cloudModelId,
            chromeMajor: chrome.version,
            browserBrand: chrome.brand,
          },
          live: () =>
            createLiveModelAdapter({
              ai: getAI(getFirebase().app, { backend: new GoogleAIBackend() }),
            }),
          status,
          visibility: () => document.visibilityState,
        });
      },
    );
    if (!acquired)
      status('Recorder busy. Another tab holds the recording lock; this tab recorded nothing.');
  } catch (error) {
    status(`Recording could not start: ${failureStop(error)}`);
  }
}
if (typeof document !== 'undefined' && document.getElementById('record-page')) void startPage();
