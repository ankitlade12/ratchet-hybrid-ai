// The lab's shared core (plan 05-01, D-06 to D-08): the macrotask turn the browser replays on, the
// pairing the CLI and the lab share, and the replay pack's contract. The replay cases run the rig's
// synthetic recordings, which hold the same shapes as the overnight night.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RECORDINGS, openRecordings } from '../scripts/replay.ts';
import {
  AGENT_THINK_MS,
  applyOutcome,
  createChannelTurn,
  createLabRun,
  createMemoryTrustStore,
  createVirtualClock,
  DIGESTS_FORMAT,
  emptyTrustState,
  eventDigest,
  isPackManifest,
  isPackName,
  LAB_POLICY,
  type LabState,
  PACK_FORMAT,
  PACK_VERSION,
  type PolicyName,
  parseDigests,
  planPair,
  type Recordings,
  type RunName,
  replayPair,
  reportFor,
  type SeriesPoint,
  seriesOf,
  sha256HexBytes,
  type TicketEvent,
  timeoutTurn,
  trustSnapshot,
  verifyPackEntry,
} from '../src/index.ts';
import { writeRigRecordings } from './recordings-rig.ts';

// Every kind of pair the rig records: the headline policy on its three orders, the cloud-only and
// vote policies, the zero-shot pair, the inattentive agent and a fixed-bank frozen pass.
const PAIRS: readonly [PolicyName, RunName][] = [
  ['ratchet', 'stream'],
  ['ratchet', 'shuffled'],
  ['ratchet', 'stream-repeat'],
  ['always-cloud', 'stream'],
  ['vote-only', 'stream'],
  ['firebase-default', 'zeroshot'],
  ['inattentive', 'inattentive'],
  ['ratchet', 'frozen'],
];

describe('the macrotask turn', () => {
  let recordings: Recordings;
  beforeAll(async () => {
    const base = mkdtempSync(join(tmpdir(), 'ratchet-lab-core-'));
    await writeRigRecordings(base);
    recordings = await openRecordings(base);
  }, 60_000);

  it.each(PAIRS)(
    'replays %s on %s to one digest under setTimeout(0) and a MessageChannel, with no deadlock',
    async (policy, run) => {
      const plan = planPair(recordings, policy, run, { kind: 'all' });
      const timeout = await replayPair(plan);
      const channel = createChannelTurn();
      let queued: Awaited<ReturnType<typeof replayPair>>;
      try {
        queued = await replayPair(plan, { macrotask: channel.turn });
      } finally {
        channel.close();
      }
      expect(timeout.misses).toEqual([]);
      expect(queued.misses).toEqual([]);
      expect(timeout.events.length).toBeGreaterThan(0);
      expect(await eventDigest(queued.events)).toBe(await eventDigest(timeout.events));
    },
    30_000,
  );

  it('reports each settled ticket once, in order, whichever turn drives the replay', async () => {
    const plan = planPair(recordings, 'ratchet', 'stream', { kind: 'all' });
    const seen: string[] = [];
    const channel = createChannelTurn();
    try {
      await replayPair(plan, { macrotask: channel.turn, onTicket: (id) => seen.push(id) });
    } finally {
      channel.close();
    }
    expect(seen).toEqual(plan.passes[0]?.tickets.map((ticket) => ticket.id));
  }, 30_000);

  it('takes every virtual step on the turn it was given, and on setTimeout(0) by default', async () => {
    let turns = 0;
    const clock = createVirtualClock(0, {
      macrotask: () => {
        turns += 1;
        return timeoutTurn();
      },
    });
    await clock.runUntil(clock.sleep(5));
    expect(turns).toBeGreaterThan(0);
    expect(clock.now()).toBe(5);
    const plain = createVirtualClock();
    await plain.runUntil(plain.sleep(7));
    expect(plain.now()).toBe(7);
  });
});

// The lab draws a curve as tickets settle (UI-SPEC §22 item 3), so every prefix of a replay, cut at a
// ticket boundary, must draw the points the final report holds.
describe('the series of a prefix', () => {
  let recordings: Recordings;
  beforeAll(async () => {
    const base = mkdtempSync(join(tmpdir(), 'ratchet-lab-prefix-'));
    await writeRigRecordings(base);
    recordings = await openRecordings(base);
  }, 60_000);

  it.each(PAIRS.filter(([, run]) => run !== 'frozen'))(
    'equals the final series point for point at every ticket boundary of %s on %s',
    async (policy, run) => {
      const plan = planPair(recordings, policy, run, { kind: 'all' });
      const received: TicketEvent[] = [];
      const prefixes: SeriesPoint[][] = [];
      const result = await replayPair(plan, {
        onTicket: (_id, events) => {
          received.push(...events);
          prefixes.push(seriesOf(received));
        },
      });
      const final = reportFor(plan, result).series;
      expect(prefixes).toHaveLength(final.length);
      prefixes.forEach((prefix, index) => {
        expect(prefix, `after ticket ${index + 1}`).toEqual(final.slice(0, index + 1));
      });
    },
    30_000,
  );
});

// The lab's final-state accessor and live inputs (plan 05-01, research Q7): what a replay finished with,
// and the means to start a run from it, with every default left as it was.
describe('the lab’s state and inputs', () => {
  let recordings: Recordings;
  beforeAll(async () => {
    recordings = await openRecordings(DEFAULT_RECORDINGS);
  }, 60_000);

  const ratchetOnTheStream = () => {
    const plan = planPair(recordings, 'ratchet', 'stream', { kind: 'all' });
    const options = {
      tickets: plan.passes[0]?.tickets ?? [],
      policy: 'ratchet' as const,
      records: plan.records,
      seed: plan.progress.seed,
      versionKeys: plan.progress.versionKeys,
    };
    return { plan, options };
  };

  it('holds the bank and the trust a replay finished with: 300 examples, 6 excluded, triage trust 160 of 167', async () => {
    const { options, plan } = ratchetOnTheStream();
    const channel = createChannelTurn();
    let state: LabState;
    try {
      const lab = createLabRun({ ...options, macrotask: channel.turn });
      await lab.run();
      state = await lab.state();
    } finally {
      channel.close();
    }
    expect(state.examples).toHaveLength(300);
    expect(state.examples.filter((entry) => entry.excluded)).toHaveLength(6);
    const triage = state.trust.find((entry) => entry.group === 'triage');
    expect(triage?.versionKey).toBe(plan.progress.versionKeys.triage);
    expect(triage?.state.ring).toHaveLength(167);
    expect(triage?.state.ring.filter((outcome) => outcome.agree)).toHaveLength(160);
  }, 60_000);

  it('starts a run from the state it is given, and gives back the state it was given', async () => {
    const { options } = ratchetOnTheStream();
    const channel = createChannelTurn();
    let finished: LabState;
    try {
      const lab = createLabRun({ ...options, macrotask: channel.turn });
      await lab.run();
      finished = await lab.state();
    } finally {
      channel.close();
    }
    const seeded = createLabRun({ ...options, tickets: [], initial: finished });
    expect(await seeded.state()).toEqual(finished);
    expect(await createLabRun({ ...options, tickets: [] }).state()).toEqual({
      examples: [],
      trust: [],
    });
  }, 60_000);

  it('loads trust into the memory store so its snapshot reads as the run that learned it', async () => {
    const store = createMemoryTrustStore({ window: LAB_POLICY.window });
    let state = emptyTrustState();
    for (let index = 0; index < 40; index += 1)
      state = applyOutcome(state, {
        agree: true,
        category: 'shipping_delay',
        ticketId: `T${index}`,
        at: index,
      });
    store.load('triage', 'key', state);
    expect(await store.snapshot('triage', 'key')).toEqual(trustSnapshot(state, LAB_POLICY.window));
    expect(store.entries()).toEqual([{ group: 'triage', versionKey: 'key', state }]);
    // The store keeps its own copy: changing the state it was given changes nothing in it.
    state.ring.length = 0;
    expect((await store.snapshot('triage', 'key')).n).toBeGreaterThan(0);
  });

  it('replays every default exactly as before: a clock of its own, the default think time, no initial state', async () => {
    const rig = await mkdtempWithRig();
    const plan = planPair(rig, 'ratchet', 'stream', { kind: 'all' });
    const plain = await replayPair(plan);
    const options = {
      tickets: plan.passes[0]?.tickets ?? [],
      policy: 'ratchet' as const,
      records: plan.records,
      seed: plan.progress.seed,
      versionKeys: plan.progress.versionKeys,
    };
    const given = await createLabRun({
      ...options,
      clock: createVirtualClock(0),
      thinkMs: AGENT_THINK_MS,
    }).run();
    expect(await eventDigest(given)).toBe(await eventDigest(plain.events));
  }, 60_000);

  it('moves the simulated agent’s decision with the think time it is given', async () => {
    const rig = await mkdtempWithRig();
    const plan = planPair(rig, 'ratchet', 'stream', { kind: 'all' });
    const finalizedAt = async (thinkMs: number | undefined) => {
      const events = await createLabRun({
        tickets: (plan.passes[0]?.tickets ?? []).slice(0, 1),
        policy: 'ratchet',
        records: plan.records,
        seed: plan.progress.seed,
        versionKeys: plan.progress.versionKeys,
        thinkMs,
      }).run();
      return events.find((event) => event.type === 'finalized')?.at ?? Number.NaN;
    };
    const slow = await finalizedAt(undefined);
    const quick = await finalizedAt(0);
    expect(slow - quick).toBe(AGENT_THINK_MS);
  }, 60_000);
});

async function mkdtempWithRig(): Promise<Recordings> {
  const base = mkdtempSync(join(tmpdir(), 'ratchet-lab-state-'));
  await writeRigRecordings(base);
  return openRecordings(base);
}

describe('eventDigest', () => {
  type Trust = Extract<TicketEvent, { type: 'trust.updated' }>;
  const trust = (bound: number, extra: Partial<Trust> = {}): TicketEvent => ({
    v: 1,
    type: 'trust.updated',
    ticketId: 'R013',
    seq: 19,
    at: 158642,
    group: 'triage',
    agree: true,
    n: 2,
    bound,
    demoted: [],
    versionKey: 'k',
    ...extra,
  });

  it('is the same for the last digits two engines disagree on, as Node and Chrome do', async () => {
    // The trust bound of one ticket of Ratchet on the stream, as each engine computed it.
    expect(await eventDigest([trust(0.46415888336127786)])).toBe(
      await eventDigest([trust(0.464158883361278)]),
    );
    expect(await eventDigest([trust(0.8302736210134383)])).toBe(
      await eventDigest([trust(0.8302736210134396)]),
    );
  });

  it('still tells apart any real difference in a number, a field or the order of events', async () => {
    const base = await eventDigest([trust(0.4641588833)]);
    expect(await eventDigest([trust(0.4641588834)])).not.toBe(base);
    expect(await eventDigest([trust(0.4641588833, { n: 3 })])).not.toBe(base);
    expect(await eventDigest([trust(0.5), trust(0.6)])).not.toBe(
      await eventDigest([trust(0.6), trust(0.5)]),
    );
  });

  it('keeps integers whole, whatever their size', async () => {
    const big = (at: number) => trust(0.5, { at });
    expect(await eventDigest([big(1234567890123)])).not.toBe(
      await eventDigest([big(1234567890124)]),
    );
  });
});

describe('createChannelTurn', () => {
  it('resolves each turn in the order it was asked for', async () => {
    const channel = createChannelTurn();
    try {
      const order: number[] = [];
      await Promise.all([1, 2, 3].map((n) => channel.turn().then(() => order.push(n))));
      expect(order).toEqual([1, 2, 3]);
    } finally {
      channel.close();
    }
  });
});

const HEX = 'a'.repeat(64);

describe('the pack contract', () => {
  it('accepts a flat name of lowercase letters, digits and hyphens with a json or jsonl extension', () => {
    for (const name of [
      'manifest.json',
      'ratchet-tickets-300.json',
      'run-stream-repeat-records.jsonl',
      'seed.json',
    ])
      expect(isPackName(name), name).toBe(true);
  });

  it('refuses a dotted, hidden, slashed, uppercase or other-typed name', () => {
    for (const name of [
      '.hidden.json',
      'a.b.json',
      '../manifest.json',
      'lab-pack/manifest.json',
      'a\\b.json',
      'Manifest.json',
      'manifest.js',
      'manifest',
      '',
      'manifest.json\n',
    ])
      expect(isPackName(name), JSON.stringify(name)).toBe(false);
    expect(isPackName(null)).toBe(false);
  });

  const entry = { name: 'seed.json', bytes: 3, sha256: HEX };
  const manifest = {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    datasetHash: HEX,
    lockHash: HEX,
    files: [entry],
  };

  it('reads its own manifest shape and nothing else', () => {
    expect(isPackManifest(manifest)).toBe(true);
    expect(isPackManifest({ ...manifest, format: 'other' })).toBe(false);
    expect(isPackManifest({ ...manifest, version: 2 })).toBe(false);
    expect(isPackManifest({ ...manifest, datasetHash: 'abc' })).toBe(false);
    expect(isPackManifest({ ...manifest, files: [{ ...entry, name: '../seed.json' }] })).toBe(
      false,
    );
    expect(isPackManifest({ ...manifest, files: [{ ...entry, bytes: -1 }] })).toBe(false);
    expect(isPackManifest({ ...manifest, files: [entry, entry] })).toBe(false);
    expect(isPackManifest(null)).toBe(false);
    expect(isPackManifest('<!doctype html>')).toBe(false);
  });

  it('checks a file against its entry by size and SHA-256', async () => {
    const bytes = new TextEncoder().encode('abc');
    const good = { name: 'seed.json', bytes: 3, sha256: await sha256HexBytes(bytes) };
    expect(good.sha256).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await verifyPackEntry(good, bytes.buffer)).toBe(true);
    expect(await verifyPackEntry({ ...good, bytes: 4 }, bytes.buffer)).toBe(false);
    expect(await verifyPackEntry({ ...good, sha256: HEX }, bytes.buffer)).toBe(false);
  });
});

describe('the digests file', () => {
  const valid = {
    format: DIGESTS_FORMAT,
    version: 1,
    sourceCommit: { head: '1ef42dc2a7b962046aeb48c25ce3eaa77a32c342', dirty: false },
    pairs: [{ policy: 'ratchet', run: 'stream', events: HEX, report: HEX }],
    seed: { name: 'seed.json', sha256: HEX },
  };

  it('accepts the contract shape', () => {
    expect(parseDigests(JSON.stringify(valid))).toEqual(valid);
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['a JSON value that is not an object', '[]'],
    ['a wrong format', JSON.stringify({ ...valid, format: 'ratchet-lab-pack' })],
    ['a wrong version', JSON.stringify({ ...valid, version: 2 })],
    ['a missing source commit', JSON.stringify({ ...valid, sourceCommit: undefined })],
    [
      'a dirty flag that is not a boolean',
      JSON.stringify({ ...valid, sourceCommit: { head: 'x', dirty: 1 } }),
    ],
    [
      'a pair with no report digest',
      JSON.stringify({ ...valid, pairs: [{ policy: 'ratchet', run: 'stream', events: HEX }] }),
    ],
    [
      'a pair with an unknown policy',
      JSON.stringify({
        ...valid,
        pairs: [{ policy: 'nope', run: 'stream', events: HEX, report: HEX }],
      }),
    ],
    [
      'a pair with an unknown run',
      JSON.stringify({
        ...valid,
        pairs: [{ policy: 'ratchet', run: 'nope', events: HEX, report: HEX }],
      }),
    ],
    [
      'a digest that is not lowercase hex',
      JSON.stringify({
        ...valid,
        pairs: [{ policy: 'ratchet', run: 'stream', events: 'A'.repeat(64), report: HEX }],
      }),
    ],
    [
      'a short digest',
      JSON.stringify({
        ...valid,
        pairs: [{ policy: 'ratchet', run: 'stream', events: 'abc', report: HEX }],
      }),
    ],
    [
      'a seed of another name',
      JSON.stringify({ ...valid, seed: { name: 'other.json', sha256: HEX } }),
    ],
    [
      'a seed hash that is not hex',
      JSON.stringify({ ...valid, seed: { name: 'seed.json', sha256: 'zz' } }),
    ],
  ])('returns null for %s', (_what, text) => {
    expect(parseDigests(text)).toBeNull();
  });
});
