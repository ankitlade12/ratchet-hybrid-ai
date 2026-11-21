import {
  type Clock,
  type ModelAdapter,
  type ModelRequest,
  permitCloud,
  type RecordingRecord,
  recordingKey,
} from '@ratchet/router';
import { captureRecording } from './recording-tee.ts';
import { cloudBucket, cloudRetryDelay } from './run-plan.ts';

export function recordCost(record: RecordingRecord): number {
  const usage = record.usage;
  return usage
    ? (usage.promptTokens * 0.75 + (usage.outputTokens + usage.thoughtTokens) * 3.75) / 1e6
    : 0;
}

// Every worker shares the stop controller, rate bucket and spend projection. A failure aborts
// the others before it leaves this function, so a later device run cannot overlap cloud work.
export async function recordCloud(options: {
  run: string;
  tickets: { id: string; cleanedHash: string; requests: ModelRequest[] }[];
  existing: Map<string, RecordingRecord>;
  live: ModelAdapter;
  clock: Clock;
  signal: AbortSignal;
  spendUsd: number;
  append(record: RecordingRecord): Promise<void>;
  onTicket(id: string, spendUsd: number): Promise<void>;
  onSpend(spendUsd: number): Promise<void>;
  stop(reason: string): Promise<void>;
}): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal.reason);
  options.signal.addEventListener('abort', abort, { once: true });
  if (options.signal.aborted) abort();
  const signal = controller.signal;
  const bucket = cloudBucket(options.clock.now, options.clock.sleep);
  let cursor = 0;
  let consecutive = 0;
  let spend = Math.max(
    options.spendUsd,
    [...options.existing.values()].reduce((sum, record) => sum + recordCost(record), 0),
  );
  let costSamples = [...options.existing.values()].filter((record) => record.usage !== null).length;
  const total = options.tickets.reduce((sum, ticket) => sum + ticket.requests.length, 0);
  let completedRequests = options.existing.size;
  let failure: unknown;

  async function stop(reason: string) {
    if (signal.aborted) return;
    controller.abort(new Error(reason));
    await options.stop(reason);
  }
  function projected() {
    return spend + (costSamples ? spend / costSamples : 0) * Math.max(0, total - completedRequests);
  }
  async function fill(request: ModelRequest, cleanedHash: string): Promise<void> {
    const key = await recordingKey(request);
    if (options.existing.has(key)) return;
    const permit = permitCloud(
      { ticketId: request.ticketId, localOnly: false },
      request.task === 'triage' ? 'triage' : 'cue',
    );
    if (!permit) throw new Error('Cloud permit unavailable');
    for (let attempt = 1; !signal.aborted; attempt++) {
      await bucket(signal);
      if (projected() > 10) {
        await stop(`projected ${projected().toFixed(2)} USD`);
        return;
      }
      if (signal.aborted) return;
      const record = await captureRecording({
        live: options.live,
        request,
        run: options.run,
        cleanedHash,
        capMs: 60000,
        io: { permit, signal },
      });
      if (signal.aborted) return;
      spend += recordCost(record);
      if (record.usage) costSamples++;
      const status = record.error?.status;
      consecutive = status === 401 || status === 402 || status === 403 ? consecutive + 1 : 0;
      const authStop = consecutive >= 3 ? `${status} x3` : null;
      // Persist charged usage before waiting for a retry or proceeding to another ticket.
      await options.onSpend(spend);
      if (signal.aborted) return;
      if (authStop) {
        await options.append(record);
        options.existing.set(key, record);
        await stop(authStop);
        return;
      }
      if (projected() > 10) {
        await options.append(record);
        options.existing.set(key, record);
        await stop(`projected ${projected().toFixed(2)} USD`);
        return;
      }
      const delay = record.error ? cloudRetryDelay(record.error, attempt) : null;
      if (delay !== null) {
        await options.clock.sleep(delay, signal);
        continue;
      }
      await options.append(record);
      options.existing.set(key, record);
      completedRequests++;
      return;
    }
  }
  async function worker() {
    try {
      while (!signal.aborted) {
        const ticket = options.tickets[cursor++];
        if (!ticket) return;
        for (const request of ticket.requests) {
          if (signal.aborted) return;
          await fill(request, ticket.cleanedHash);
        }
        if (!signal.aborted) await options.onTicket(ticket.id, spend);
      }
    } catch (error) {
      if (!signal.aborted) {
        failure = error;
        controller.abort(error);
      }
      // An on-stop write can fail after this controller was aborted. Preserve that failure too.
      else if (failure === undefined && error !== signal.reason) failure = error;
    }
  }
  try {
    await Promise.all(Array.from({ length: 4 }, worker));
  } finally {
    options.signal.removeEventListener('abort', abort);
  }
  if (failure !== undefined) throw failure;
  if (options.signal.aborted) throw options.signal.reason;
}
