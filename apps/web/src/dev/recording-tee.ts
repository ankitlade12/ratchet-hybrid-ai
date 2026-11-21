import {
  CATEGORY_KEYS,
  type CapturedError,
  createRecordedAdapter,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type RecordingRecord,
  recordingKey,
  type VirtualClock,
} from '@ratchet/router';

export const HARNESS_CAP_MS = 180000;
type IO = Parameters<ModelAdapter['generate']>[1];

// Capture below the router: its watchdog runs only when this durable record is replayed.
// The real adapter keeps the Nano lock until its underlying SDK call actually settles.
export async function captureRecording(options: {
  live: ModelAdapter;
  request: ModelRequest;
  run: string;
  cleanedHash: string;
  capMs: number;
  io?: IO;
}): Promise<RecordingRecord> {
  const { live, request, run, cleanedHash, capMs } = options;
  const key = await recordingKey(request);
  const start = performance.now();
  const record: RecordingRecord = {
    v: 1,
    key,
    run,
    task: request.task,
    tier: request.tier,
    modelId: request.modelId,
    schemaVersion: request.schemaVersion,
    promptHash: request.promptHash,
    cleanedHash,
    text: '',
    chunks: [],
    firstChunkMs: null,
    categoryMs: null,
    doneMs: 0,
    inferenceSource: null,
    finishReason: null,
    usage: null,
    error: null,
    at: new Date().toISOString(),
  };
  const controller = new AbortController();
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: (reason: unknown) => void = () => {};
  const abort = () => {
    controller.abort(options.io?.signal?.reason);
    rejectAbort(controller.signal.reason);
  };
  const interrupted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  void interrupted.catch(() => {});
  options.io?.signal?.addEventListener('abort', abort, { once: true });
  if (options.io?.signal?.aborted) abort();
  try {
    if (controller.signal.aborted) throw controller.signal.reason;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new ModelCallError({
          tier: request.tier,
          name: request.tier === 'device' ? 'HarnessCap' : 'TimeoutError',
          message: 'Recording deadline exceeded',
        });
        controller.abort(error);
        reject(error);
      }, capMs);
    });
    const result = await Promise.race([
      interrupted,
      deadline,
      live.generate(request, {
        ...options.io,
        signal: controller.signal,
        onText(delta) {
          if (!active) return;
          const atMs = performance.now() - start;
          record.chunks.push({ delta, atMs });
          record.text += delta;
          if (delta) record.firstChunkMs ??= atMs;
          const category = /"category"\s*:\s*"([a-z_]+)"/.exec(record.text)?.[1];
          if (category && (CATEGORY_KEYS as readonly string[]).includes(category))
            record.categoryMs ??= atMs;
        },
      }),
    ]);
    record.text = result.text;
    record.inferenceSource = result.source;
    record.finishReason = result.finishReason;
    record.usage = result.usage;
  } catch (error) {
    const captured =
      error instanceof ModelCallError ? error.captured : captureFailure(error, request.tier);
    record.error = {
      ...captured,
      name: redactError(captured.name),
      message: redactError(captured.message),
      ...(captured.code === undefined ? {} : { code: redactError(captured.code) }),
    };
  } finally {
    active = false;
    clearTimeout(timer);
    options.io?.signal?.removeEventListener('abort', abort);
    record.doneMs = performance.now() - start;
  }
  return record;
}

export function captureFailure(error: unknown, tier: CapturedError['tier']): CapturedError {
  return {
    tier,
    name: error instanceof Error ? error.name : 'Error',
    message: redactError(error instanceof Error ? error.message : String(error)),
  };
}

export function redactError(text: string): string {
  return text
    .replace(/((?:key|api_key|apikey)=)[^&#\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/AIza[\w-]+/g, '[REDACTED]')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[REDACTED]')
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '[REDACTED]');
}

export function createRecordingTee(options: {
  live: ModelAdapter;
  run: string;
  existing: { device: Map<string, RecordingRecord>; cloud: Map<string, RecordingRecord> };
  cloudMode: 'off' | 'recorded';
  append: (record: RecordingRecord) => Promise<void>;
  clock: VirtualClock;
  cleanedHashOf: (ticketId: string) => string;
}): ModelAdapter {
  const recorded = createRecordedAdapter({ ...options.existing, clock: options.clock });
  const pending = new Map<string, Promise<void>>();
  return {
    kind: 'live',
    availability: async () => 'available',
    async generate(request, io) {
      if (request.tier === 'cloud') {
        if (options.cloudMode === 'off')
          throw new ModelCallError({
            tier: 'cloud',
            name: 'CloudOff',
            message: 'cloud off for this run',
          });
        return recorded.generate(request, io);
      }
      const fill = (async () => {
        const key = await recordingKey(request);
        if (options.existing.device.has(key)) return;
        let work = pending.get(key);
        if (!work) {
          work = (async () => {
            const record = await captureRecording({
              live: options.live,
              request,
              run: options.run,
              cleanedHash: options.cleanedHashOf(request.ticketId),
              capMs: HARNESS_CAP_MS,
            });
            await options.append(record);
            options.existing.device.set(key, record);
          })();
          pending.set(key, work);
        }
        await work;
      })();
      options.clock.hold(fill);
      await fill;
      return recorded.generate(request, io);
    },
  };
}
