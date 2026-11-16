// The lab's model adapter (D-41, LAB-02). It answers each request with the recording filed under
// the request's D-41 key, replaying the recorded chunks at their recorded offsets in virtual time.
// A request with no recording is a RecordingMiss, never an answer from a nearest match: the router
// reports it as error.bug, so a replay that drifted from its recordings fails loudly (T-02-17).
import {
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type RecordingRecord,
  type Source,
  type Tier,
} from '../ports.ts';
import { recordingKey } from '../recording.ts';
import type { VirtualClock } from './virtual-clock.ts';

// The router matches this error by its name (runtime/router.ts), so the name never changes.
export class RecordingMiss extends Error {
  readonly key: string;
  readonly tier: Tier;
  readonly ticketId: string;

  constructor(key: string, tier: Tier, ticketId: string) {
    super(`no ${tier} recording for key ${key} (ticket ${ticketId})`);
    this.name = 'RecordingMiss';
    this.key = key;
    this.tier = tier;
    this.ticketId = ticketId;
  }
}

export type RecordedAdapterOptions = {
  device: ReadonlyMap<string, RecordingRecord>;
  cloud: ReadonlyMap<string, RecordingRecord>;
  clock: Pick<VirtualClock, 'now' | 'sleep' | 'hold'>;
};

// What a successful record without an inferenceSource reports: its own tier.
const TIER_SOURCE: Record<Tier, Source> = { device: 'on_device', cloud: 'in_cloud' };

export function createRecordedAdapter(options: RecordedAdapterOptions): ModelAdapter {
  const { clock } = options;
  // Keys are hashed one at a time, in call order. Each digest is real work, so concurrent calls
  // would otherwise start replaying in the order their digests happened to finish, and two chunks
  // due at the same virtual time would fire in that order instead of in call order.
  let hashing: Promise<unknown> = Promise.resolve();

  function keyOf(request: ModelRequest): Promise<string> {
    const key = hashing.then(() =>
      recordingKey({
        task: request.task,
        tier: request.tier,
        modelId: request.modelId,
        schemaVersion: request.schemaVersion,
        options: request.options,
        prompt: request.prompt,
      }),
    );
    hashing = key.catch(() => {});
    clock.hold(key);
    return key;
  }

  return {
    kind: 'recorded',
    async availability() {
      return 'available';
    },
    async generate(request, io) {
      const start = clock.now();
      // Like the live adapter, the cloud side refuses a call that carries no permit for this
      // ticket (Pattern 3), so a replay never answers a cloud request the live app would refuse.
      if (request.tier === 'cloud' && io.permit?.ticketId !== request.ticketId) {
        throw new TypeError(
          `recorded adapter: the cloud request for ${request.ticketId} carries no CloudPermit for that ticket`,
        );
      }
      const key = await keyOf(request);
      const record = (request.tier === 'device' ? options.device : options.cloud).get(key);
      if (record === undefined) throw new RecordingMiss(key, request.tier, request.ticketId);
      for (const chunk of record.chunks) {
        await clock.sleep(start + chunk.atMs - clock.now(), io.signal);
        io.onText?.(chunk.delta, chunk.atMs);
      }
      await clock.sleep(start + record.doneMs - clock.now(), io.signal);
      if (record.error !== null) throw new ModelCallError(record.error);
      return {
        text: record.text,
        source: record.inferenceSource ?? TIER_SOURCE[request.tier],
        latencyMs: record.doneMs,
        firstTextMs: record.firstChunkMs,
        finishReason: record.finishReason,
        usage: record.usage,
      };
    },
  };
}
