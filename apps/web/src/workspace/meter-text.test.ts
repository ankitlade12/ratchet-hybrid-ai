// The practice meter's words (UI-SPEC W10, WORK-10, D-22): on every cloud answer it says how Nano's
// practice on this device stands, from the live trust snapshot, and after a review how this ticket
// counted. Every number comes from trust.ts at run time.
import { lowerBound, type TrustSnapshot } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import { type MeterInput, meterLines } from './meter-text.ts';
import {
  answered,
  cloudAnswered,
  cloudCall,
  deviceRun,
  gate,
  ledger,
  NANO,
  PRACTICING,
  received,
  retrieved,
  routed,
  START,
  type Step,
  sent,
  snapshot,
  TRUSTED,
  trustAt,
  viewOf,
} from './test-views.ts';

const POLICY = { tau: 0.9, window: 200 };

function meter(snap: TrustSnapshot | null, input: Partial<MeterInput> = {}) {
  return meterLines({
    view: cloudAnswered(),
    snapshot: snap,
    policy: POLICY,
    availability: 'available',
    ...input,
  });
}

const finalized: Step = { type: 'finalized', reason: 'confirmed', label: NANO };

function triageUpdated(agree: boolean): Step {
  return {
    type: 'trust.updated',
    group: 'triage',
    bound: lowerBound(agree ? 14 : 13, agree ? 0 : 1),
    n: 14,
    agree,
    versionKey: 'k',
    demoted: [],
  };
}

// The cloud answered while Nano's own call never finished (the 20 s watchdog).
function nanoCouldNotRun(extra: Step[] = []) {
  return viewOf([
    trustAt(PRACTICING),
    received(),
    retrieved(),
    gate(1, ['trust_low']),
    routed('cloud', ['trust_low']),
    ledger(sent('triage', START + 600)),
    ...cloudCall('triage'),
    answered('in_cloud', true, 'cloud'),
    { type: 'device.started', promptHash: 'h-device', examples: 3 },
    {
      type: 'device.unavailable',
      reason: 'nano_unavailable',
      detail: 'watchdog',
      error: null,
    },
    ...extra,
  ]);
}

describe('the practice meter (W10)', () => {
  test('is titled for what Nano did on this device', () => {
    expect(meter(PRACTICING).title).toBe('Nano’s practice on this device');
  });

  test('practicing: 13 of 13 reads 84% and about 8 more matches to go', () => {
    const lines = meter(snapshot(13, 0));
    expect(lines.lines).toEqual([
      'matched 13 of 13 · trust 84% of the 90% needed · about 8 more matches to go',
    ]);
    expect(lines.whisker).toMatchObject({ a: 13, d: 0, low: 84 });
  });

  test('12 of 13 reads 74% and about 24 more matches to go', () => {
    expect(meter(snapshot(12, 1)).lines).toEqual([
      'matched 12 of 13 · trust 74% of the 90% needed · about 24 more matches to go',
    ]);
  });

  test('one match to go is singular', () => {
    expect(meter(snapshot(20, 0)).lines).toEqual([
      'matched 20 of 20 · trust 89% of the 90% needed · about 1 more match to go',
    ]);
  });

  test('no matches yet follows the zero rule', () => {
    expect(meter(snapshot(0, 5)).lines).toEqual([
      'observed 0 matches in 5 · trust 1% of the 90% needed · about 85 more matches to go',
    ]);
  });

  test('more than 500 matches to go reads 500+', () => {
    expect(meter(snapshot(0, 60)).lines).toEqual([
      'observed 0 matches in 60 · trust 0% of the 90% needed · about 500+ more matches to go',
    ]);
  });

  test('a fresh device: no practice yet, 21 matches in a row, and the reset whisker', () => {
    const lines = meter(snapshot(0, 0));
    expect(lines.lines).toEqual([
      'No practice yet on this device (n=0). 21 matches in a row let Nano answer on its own.',
    ]);
    expect(lines.whisker).toMatchObject({ n: 0, low: 10, high: 90, point: 0.5 });
  });

  test('after a reset it names what changed', () => {
    expect(meter(snapshot(0, 0), { resetCause: 'Chrome updated to 158' }).lines).toEqual([
      'Practice restarted after Chrome updated to 158 (n=0). 21 matches in a row let Nano answer on its own.',
    ]);
  });

  test('trusted enough, but this ticket went to the cloud for another reason', () => {
    const escalated = viewOf([
      trustAt(TRUSTED),
      received(),
      retrieved(),
      gate(1),
      routed('local'),
      ...deviceRun(NANO, ['vote_disagreed']),
      routed('cloud', ['vote_disagreed']),
      ledger(sent('triage', START + 900)),
      ...cloudCall('triage'),
      answered('in_cloud', true, 'cloud'),
    ]);
    expect(meter(snapshot(177, 3), { view: escalated }).lines).toEqual([
      'matched 177 of 180 · trusted 96% (n=180) · trusted enough, but this ticket went to the cloud because similar past tickets disagreed with Nano',
    ]);
  });

  test('counts read with en-US separators', () => {
    expect(meter(snapshot(1174, 30)).lines).toEqual([
      'matched 1,174 of 1,204 · trusted 96% (n=1,204) · trusted enough, but this ticket went to the cloud because Nano is still practicing',
    ]);
  });

  test('a trust needed with a decimal reads 92.5%', () => {
    expect(meter(snapshot(13, 0), { policy: { tau: 0.925, window: 200 } }).lines).toEqual([
      'matched 13 of 13 · trust 84% of the 92.5% needed · about 16 more matches to go',
    ]);
  });

  test('the answer’s category in the cloud for now comes first, and marks the point', () => {
    const lines = meter(snapshot(13, 0, ['damaged_item']));
    expect(lines.lines).toEqual([
      'Damaged item is in the cloud until Nano matches 10 in a row.',
      'matched 13 of 13 · trust 84% of the 90% needed · about 8 more matches to go',
    ]);
    expect(lines.demoted).toBe(true);
    expect(meter(snapshot(13, 0)).demoted).toBe(false);
  });

  test('paused by policy, Nano still practices', () => {
    const paused = cloudAnswered({ gate1: ['kill_switch', 'trust_low'] });
    expect(meter(snapshot(13, 0), { view: paused }).lines).toEqual([
      'On-device answers are paused by policy. Nano still practices: matched 13 of 13.',
    ]);
  });

  test('Nano couldn’t run on this ticket, which never counts against trust', () => {
    expect(meter(snapshot(13, 0), { view: nanoCouldNotRun() }).lines).toEqual([
      'Nano couldn’t practice on this ticket (it didn’t answer within 20 s). It doesn’t count against trust.',
      'matched 13 of 13 · trust 84% of the 90% needed · about 8 more matches to go',
    ]);
  });

  test('downloadable: no practice yet, and the way to set it up', () => {
    const lines = meter(snapshot(0, 0), { availability: 'downloadable' });
    expect(lines.lines).toEqual([
      'Nano isn’t downloaded on this device, so it can’t practice yet.',
    ]);
    expect(lines.action).toEqual({
      label: 'Set up on-device AI',
      href: '/app/settings#on-device-ai',
    });
    expect(lines.whisker).toBeNull();
  });

  test('downloading, with its progress', () => {
    expect(meter(snapshot(0, 0), { availability: 'downloading', download: 0.42 }).lines).toEqual([
      'Nano is downloading (42%), so it can’t practice yet.',
    ]);
  });

  // The percent the strip and the on-device card print (downloadPercent): never 100% before the
  // download is done, and 0.29 is 29%; once every byte is in, Chrome unpacks the model (§17.4, O6;
  // code review B WR-12).
  test('the percent never reads 100% while downloading, and the last step says it is unpacking', () => {
    expect(meter(snapshot(0, 0), { availability: 'downloading', download: 0.29 }).lines).toEqual([
      'Nano is downloading (29%), so it can’t practice yet.',
    ]);
    expect(meter(snapshot(0, 0), { availability: 'downloading', download: 0.999 }).lines).toEqual([
      'Nano is downloading (99%), so it can’t practice yet.',
    ]);
    expect(meter(snapshot(0, 0), { availability: 'downloading', download: 1 }).lines).toEqual([
      'Nano is being unpacked, so it can’t practice yet.',
    ]);
  });

  // The panel's links keep its ?surface=panel hint (§7; code review B WR-13).
  test('in the side panel, the way to set it up keeps the panel’s hint', () => {
    expect(
      meter(snapshot(0, 0), { availability: 'downloadable', surface: 'panel' }).action,
    ).toEqual({ label: 'Set up on-device AI', href: '/app/settings?surface=panel#on-device-ai' });
  });

  test('a browser without Nano says so, with no whisker and no progress', () => {
    const lines = meter(snapshot(0, 0), { availability: 'unavailable' });
    expect(lines.lines).toEqual([
      'Nano isn’t available in this browser, so it can’t practice here. The cloud answers every ticket.',
    ]);
    expect(lines.whisker).toBeNull();
    expect(lines.action).toBeNull();
  });

  test('without a runtime, a ticket Nano was missing for reads as a browser without Nano', () => {
    const missing = viewOf([
      trustAt(snapshot(0, 0)),
      received(),
      retrieved([], null),
      gate(1, ['nano_missing', 'bank_too_small', 'trust_low']),
      routed('cloud', ['nano_missing', 'bank_too_small', 'trust_low']),
      { type: 'device.unavailable', reason: 'nano_missing', detail: 'missing', error: null },
      ledger(sent('triage', START + 600)),
      ...cloudCall('triage'),
      answered('in_cloud', true, 'cloud'),
    ]);
    expect(meter(snapshot(0, 0), { view: missing, availability: null }).lines).toEqual([
      'Nano isn’t available in this browser, so it can’t practice here. The cloud answers every ticket.',
    ]);
  });

  test('while the snapshot loads it shows nothing', () => {
    const lines = meter(null);
    expect(lines.lines).toEqual([]);
    expect(lines.whisker).toBeNull();
  });
});

describe('the per-ticket outcome line (W10)', () => {
  test('Nano matched the final answer', () => {
    const view = cloudAnswered({ extra: [finalized, triageUpdated(true)] });
    expect(meter(PRACTICING, { view }).outcome).toBe(
      'This ticket: Nano matched your final answer.',
    );
  });

  test('Nano didn’t match the final answer', () => {
    const view = cloudAnswered({ extra: [finalized, triageUpdated(false)] });
    expect(meter(PRACTICING, { view }).outcome).toBe(
      'This ticket: Nano didn’t match your final answer.',
    );
  });

  test('a reviewed ticket whose similar past tickets didn’t agree didn’t count', () => {
    const view = cloudAnswered({ gate2: ['vote_disagreed'], extra: [finalized] });
    expect(meter(PRACTICING, { view }).outcome).toBe(
      'This ticket didn’t count toward trust: the similar past tickets didn’t agree on a category.',
    );
  });

  test('a reviewed ticket Nano couldn’t run on didn’t count', () => {
    expect(meter(PRACTICING, { view: nanoCouldNotRun([finalized]) }).outcome).toBe(
      'This ticket didn’t count toward trust: Nano couldn’t run.',
    );
  });

  test('a reviewed ticket whose Nano answer was incomplete didn’t count', () => {
    const view = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1, ['trust_low']),
      routed('cloud', ['trust_low']),
      ledger(sent('triage', START + 600)),
      ...cloudCall('triage'),
      answered('in_cloud', true, 'cloud'),
      { type: 'device.started', promptHash: 'h-device', examples: 3 },
      { type: 'device.done', latencyMs: 6000, firstTextMs: 900, categoryMs: null },
      gate(3, ['invalid_output']),
      finalized,
    ]);
    expect(meter(PRACTICING, { view }).outcome).toBe(
      'This ticket didn’t count toward trust: Nano’s answer was incomplete.',
    );
  });

  test('a Copy within 5 s of the answer doesn’t count yet', () => {
    const view = cloudAnswered({ extra: [{ kind: 'copy', at: START + 2_000, counted: false }] });
    expect(meter(PRACTICING, { view }).outcome).toBe(
      'This ticket doesn’t count yet: it was copied within 5 s of the answer.',
    );
  });

  test('a ticket not reviewed yet, or one waiting for its update, has no line', () => {
    expect(meter(PRACTICING).outcome).toBeNull();
    expect(meter(PRACTICING, { view: cloudAnswered({ extra: [finalized] }) }).outcome).toBeNull();
  });

  test('a browser without Nano shows no outcome line', () => {
    const view = cloudAnswered({ extra: [finalized] });
    expect(meter(PRACTICING, { view, availability: 'unavailable' }).outcome).toBeNull();
  });
});

// Ratchet's sample inbox (D-26, UI-SPEC §13.5, §19.5): the meter counts its outcomes after the match
// count, and the title's "?" explains seeded trust.
describe('seeded trust in the meter (§13.5)', () => {
  test('“{s} of them seeded” follows the match count, and the help is Seeded trust', () => {
    const seeded = meter(snapshot(160, 7), { seeded: 167 });
    expect(seeded.lines).toEqual([
      'matched 160 of 167 · 167 of them seeded · trusted 93% (n=167) · trusted enough, but this ticket went to the cloud because Nano is still practicing',
    ]);
    expect(seeded.help).toBe('Seeded trust');
  });

  test('one seeded outcome reads “1 of them seeded”, and practicing trust says it too', () => {
    expect(meter(snapshot(13, 0), { seeded: 1 }).lines).toEqual([
      'matched 13 of 13 · 1 of them seeded · trust 84% of the 90% needed · about 8 more matches to go',
    ]);
  });

  test('with none seeded the meter is as built, with the Trust help', () => {
    const plain = meter(snapshot(160, 7), { seeded: 0 });
    expect(plain.lines.join(' ')).not.toContain('seeded');
    expect(plain.help).toBe('Trust');
    expect(meter(snapshot(160, 7)).help).toBe('Trust');
  });
});
