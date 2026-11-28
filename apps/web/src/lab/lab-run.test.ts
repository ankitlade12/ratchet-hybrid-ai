/// <reference types="node" />
// The browser's replay of one pair, run in Node over a pack this test builds itself into a temp
// folder (never the git-ignored apps/web/lab-pack/, so a clean checkout passes), served by a fetch
// that answers /lab-pack/ from that folder the way Hosting or vite preview would.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createChannelTurn,
  eventDigest,
  isPackManifest,
  type PackManifest,
  type PolicyName,
  planPair,
  type RunName,
  replayPair,
  type SeriesPoint,
  sha256HexBytes,
} from '@ratchet/router';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RECORDINGS, openRecordings } from '../../../../packages/router/scripts/replay.ts';
import { buildLabPack } from '../../../../scripts/lab-pack.ts';
import { type Frame, failureOf, ReplayFailure, runPair } from './lab-run.ts';
import { createPackReader, type FetchFn, PackFailure } from './pack-loader.ts';

let dir = '';
let manifest: PackManifest;

// Answers /lab-pack/<name> from the temp folder, and anything else with the app shell, as Hosting's
// single-page rewrite does.
const served: FetchFn = async (url) => {
  const name = url.replace('/lab-pack/', '');
  try {
    return new Response(readFileSync(join(dir, name)), {
      headers: { 'content-type': 'application/json' },
    });
  } catch {
    return new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
  }
};

const reader = () => createPackReader(manifest, served);
// Frames that fire at once, for a test that counts progress without caring when.
const immediate: Frame = (callback) => {
  queueMicrotask(callback);
  return () => {};
};
// Frames 10 ms apart, as a browser's are about 16 ms: several tickets settle in each.
const everyTenMs: Frame = (callback) => {
  const id = setTimeout(callback, 10);
  return () => clearTimeout(id);
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ratchet-lab-run-'));
  manifest = await buildLabPack({ out: dir });
  expect(isPackManifest(manifest)).toBe(true);
}, 60_000);

// The digest the replay CLI's own code gives for a pair, on a MessageChannel turn closed after.
async function nodeDigest(policy: PolicyName, run: RunName): Promise<string> {
  const plan = planPair(await openRecordings(DEFAULT_RECORDINGS), policy, run, { kind: 'all' });
  const channel = createChannelTurn();
  try {
    return await eventDigest((await replayPair(plan, { macrotask: channel.turn })).events);
  } finally {
    channel.close();
  }
}

describe('runPair', () => {
  it('replays Ratchet on the stream to the digest the replay CLI gives, from the verified pack', async () => {
    const result = await runPair({ reader: reader(), policy: 'ratchet', run: 'stream' });
    const plan = planPair(await openRecordings(DEFAULT_RECORDINGS), 'ratchet', 'stream', {
      kind: 'all',
    });
    // The CLI's own digest is the unchanged clock's; a MessageChannel turn gives the same one
    // (packages/router/test/lab-core.test.ts), in a fraction of the time.
    const channel = createChannelTurn();
    let node: Awaited<ReturnType<typeof replayPair>>;
    try {
      node = await replayPair(plan, { macrotask: channel.turn });
    } finally {
      channel.close();
    }
    expect(result.digest).toBe(await eventDigest(node.events));
    expect(result.total).toBe(300);
    expect(result.report.series).toHaveLength(300);
    expect(result.report.meta).toMatchObject({ policy: 'ratchet', run: 'stream' });
    expect(result.stamps.start?.nanoVersion).toBe('2025.8.8.1141');
  }, 60_000);

  it('gives one digest each time the same pair replays on one page', async () => {
    const first = await runPair({ reader: reader(), policy: 'ratchet', run: 'stream' });
    const second = await runPair({ reader: reader(), policy: 'ratchet', run: 'stream' });
    expect(second.digest).toBe(first.digest);
    expect(second.report).toEqual(first.report);
  }, 60_000);

  it('gives two pairs replayed at the same time the digests they give alone', async () => {
    const pairs: [PolicyName, RunName][] = [
      ['ratchet', 'shuffled'],
      ['always-cloud', 'stream'],
    ];
    const alone: string[] = [];
    for (const [policy, run] of pairs)
      alone.push((await runPair({ reader: reader(), policy, run })).digest);
    const shared = reader();
    const together = await Promise.all(
      pairs.map(([policy, run]) => runPair({ reader: shared, policy, run })),
    );
    expect(together.map((result) => result.digest)).toEqual(alone);
    expect(new Set(alone).size).toBe(2);
  }, 120_000);

  it('reports progress per frame, never per ticket, and ends on the full count', async () => {
    const seen: [number, number][] = [];
    await runPair({
      reader: reader(),
      policy: 'ratchet',
      run: 'stream',
      onProgress: (settled, total) => seen.push([settled, total]),
      frame: everyTenMs,
    });
    expect(seen.at(-1)).toEqual([300, 300]);
    expect(seen.length).toBeLessThan(300);
    expect(seen.map(([settled]) => settled)).toEqual(
      [...seen.map(([settled]) => settled)].sort((a, b) => a - b),
    );
  }, 60_000);

  it('draws the series of the settled tickets per frame, each a prefix of the report’s, ending on all of it', async () => {
    const frames: SeriesPoint[][] = [];
    const result = await runPair({
      reader: reader(),
      policy: 'ratchet',
      run: 'stream',
      onFrame: (series) => frames.push(series),
      frame: everyTenMs,
    });
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.length).toBeLessThan(300);
    for (const frame of frames) expect(frame).toEqual(result.report.series.slice(0, frame.length));
    expect(frames.at(-1)).toEqual(result.report.series);
    const lengths = frames.map((frame) => frame.length);
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
  }, 60_000);

  it('draws no curve for a pair that has a fixed-bank pass', async () => {
    const frames: SeriesPoint[][] = [];
    const result = await runPair({
      reader: reader(),
      policy: 'ratchet',
      run: 'frozen',
      onFrame: (series) => frames.push(series),
      frame: immediate,
    });
    expect(frames).toEqual([]);
    expect(result.total).toBe(330);
  }, 60_000);

  it('stops at the next ticket when told to, and reports no failure for it', async () => {
    const controller = new AbortController();
    const failure = await runPair({
      reader: reader(),
      policy: 'ratchet',
      run: 'stream',
      signal: controller.signal,
      onProgress: (settled) => {
        if (settled >= 1) controller.abort();
      },
      frame: immediate,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DOMException);
    expect(failureOf(failure)).toBeNull();
  }, 60_000);

  it('refuses a file that is not the one published, and names it', async () => {
    const tampered: FetchFn = async (url) =>
      url.endsWith('run-stream-progress.json')
        ? new Response('{"changed":true}', { headers: { 'content-type': 'application/json' } })
        : served(url);
    const failure = await runPair({
      reader: createPackReader(manifest, tampered),
      policy: 'ratchet',
      run: 'stream',
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PackFailure);
    expect(failure).toMatchObject({ state: 'mismatch', file: 'run-stream-progress.json' });
    expect(failureOf(failure)).toBe('mismatch');
  }, 60_000);

  // Every frozen pair replays its stream phase first, so it needs that run's progress even when
  // the policy asks Nano nothing (Always cloud, Similar tickets only).
  it.each([
    ['always-cloud', 'frozen'],
    ['vote-only', 'frozen'],
  ] as const)(
    'replays %s on %s to the digest the replay CLI gives',
    async (policy, run) => {
      const done = await runPair({ reader: reader(), policy, run, frame: immediate });
      expect(done.report.accuracy?.triage.n).toBe(30);
      expect(done.digest).toBe(await nodeDigest(policy, run));
    },
    60_000,
  );

  it('is a miss, never a substitute, when a recorded answer is gone', async () => {
    // A pack of its own whose stream records lose one line, with the manifest saying so.
    const lines = readFileSync(join(dir, 'run-stream-records.jsonl'), 'utf8').trimEnd().split('\n');
    const cut = new TextEncoder().encode(`${lines.filter((_, index) => index !== 5).join('\n')}\n`);
    const edited: PackManifest = {
      ...manifest,
      files: await Promise.all(
        manifest.files.map(async (entry) =>
          entry.name === 'run-stream-records.jsonl'
            ? { ...entry, bytes: cut.byteLength, sha256: await sha256HexBytes(cut) }
            : entry,
        ),
      ),
    };
    const bytesFetch: FetchFn = async (url) =>
      url.endsWith('run-stream-records.jsonl')
        ? new Response(cut, { headers: { 'content-type': 'application/json' } })
        : served(url);
    const failure = await runPair({
      reader: createPackReader(edited, bytesFetch),
      policy: 'ratchet',
      run: 'stream',
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ReplayFailure);
    expect(failureOf(failure)).toBe('miss');
  }, 60_000);
});
