// The lab's result cache (05-UI-SPEC §10.1, §11 L2): a replayed pair's result is kept for the page's
// life, keyed policy|run, so a cached pair renders at once and only the rest replay; "Replay again"
// bypasses it; and a replay a newer one superseded never resolves into the view.
import { describe, expect, it } from 'vitest';
import { createLabCache } from './lab-cache.ts';

type Result = { id: number };

function counter() {
  let starts = 0;
  return {
    start: async (): Promise<Result> => ({ id: ++starts }),
    get starts() {
      return starts;
    },
  };
}

// A replay that settles when the test says so, with the signal it was started with.
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  let signal: AbortSignal | null = null;
  const start = (given: AbortSignal) => {
    signal = given;
    return new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    });
  };
  return {
    start,
    resolve: (value: T) => resolve(value),
    reject: (error: unknown) => reject(error),
    signal: () => signal,
  };
}

describe('the lab’s result cache', () => {
  it('returns the same result object for a cached pair, without replaying it', async () => {
    const cache = createLabCache<Result>();
    const replays = counter();
    const first = await cache.run('ratchet', 'stream', replays.start);
    const again = await cache.run('ratchet', 'stream', replays.start);
    expect(again).toBe(first);
    expect(replays.starts).toBe(1);
    expect(cache.get('ratchet', 'stream')).toBe(first);
  });

  it('keeps each policy and run apart', async () => {
    const cache = createLabCache<Result>();
    const replays = counter();
    const stream = await cache.run('ratchet', 'stream', replays.start);
    const shuffled = await cache.run('ratchet', 'shuffled', replays.start);
    const cloud = await cache.run('always-cloud', 'stream', replays.start);
    expect(new Set([stream, shuffled, cloud]).size).toBe(3);
    expect(cache.get('ratchet', 'shuffled')).toBe(shuffled);
    expect(cache.get('always-cloud', 'frozen')).toBeUndefined();
  });

  it('replays again when asked to bypass the cache, and keeps the new result', async () => {
    const cache = createLabCache<Result>();
    const replays = counter();
    const first = await cache.run('ratchet', 'stream', replays.start);
    const fresh = await cache.run('ratchet', 'stream', replays.start, { bypass: true });
    expect(replays.starts).toBe(2);
    expect(fresh).not.toBe(first);
    expect(cache.get('ratchet', 'stream')).toBe(fresh);
  });

  it('drops a replay started under an older generation: it never resolves into the view', async () => {
    const cache = createLabCache<string>();
    const replay = deferred<string>();
    const pending = cache.run('ratchet', 'stream', replay.start);
    const before = cache.generation;
    cache.supersede();
    expect(cache.generation).toBe(before + 1);
    replay.resolve('late');
    expect(await pending).toBeNull();
    expect(cache.get('ratchet', 'stream')).toBeUndefined();
  });

  it('stops a superseded replay through the signal it was started with', async () => {
    const cache = createLabCache<string>();
    const replay = deferred<string>();
    const pending = cache.run('ratchet', 'stream', replay.start);
    expect(replay.signal()?.aborted).toBe(false);
    cache.supersede();
    expect(replay.signal()?.aborted).toBe(true);
    replay.reject(new DOMException('The replay was stopped.', 'AbortError'));
    expect(await pending).toBeNull();
  });

  it('serves a replay started after a supersede as current', async () => {
    const cache = createLabCache<string>();
    cache.supersede();
    expect(await cache.run('ratchet', 'stream', async () => 'current')).toBe('current');
    expect(cache.get('ratchet', 'stream')).toBe('current');
  });

  it('caches no failure, and passes a current replay’s failure through', async () => {
    const cache = createLabCache<string>();
    await expect(
      cache.run('ratchet', 'stream', async () => {
        throw new Error('miss');
      }),
    ).rejects.toThrow('miss');
    expect(cache.get('ratchet', 'stream')).toBeUndefined();
    expect(await cache.run('ratchet', 'stream', async () => 'second try')).toBe('second try');
  });
});
