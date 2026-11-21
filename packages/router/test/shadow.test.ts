import { expect, test, vi } from 'vitest';
import { createLabRun, mulberry32 } from '../src/lab/lab-root.ts';
import { checkRig, label } from './check-rig.ts';

test('samples strictly below p, never local-only, and draws once per accepted local answer', async () => {
  for (const [draw, count] of [
    [0.2, 0],
    [0.1999, 1],
  ] as const) {
    const next = vi.fn(() => draw);
    const r = checkRig({ shadow: true, draw: next });
    await r.triage();
    expect(r.jobs.take()).toHaveLength(count);
    expect(next).toHaveBeenCalledTimes(1);
    await r.triage({ ticketId: 'private', localOnly: true });
    expect(r.jobs.take()).toHaveLength(0);
    expect(next).toHaveBeenCalledTimes(1);
  }
});
test('seeded 1000 accepted local answers sample within three standard deviations', async () => {
  const rng = mulberry32(42);
  const r = checkRig({ shadow: true, draw: () => rng.next() });
  for (let i = 0; i < 1000; i++) await r.triage({ ticketId: String(i) });
  const count = r.jobs.take().length;
  expect(count).toBeGreaterThanOrEqual(162);
  expect(count).toBeLessThanOrEqual(238);
});
test.each(['', '{}', '{', JSON.stringify({ ...label, category: 'invalid' })])(
  'invalid shadow output fails without counting: %s',
  async (cloudText) => {
    const r = checkRig({ shadow: true, cloudText });
    await r.triage();
    await r.drain();
    expect(r.events.filter((e) => e.type === 'check.failed')).toHaveLength(1);
    expect(
      r.events.filter((e) => e.type === 'check.done' || e.type === 'trust.updated'),
    ).toHaveLength(0);
  },
);
test.each([
  [{ ...label, category: 'shipping_delay' }, 'changed'],
  [{ ...label, urgency: 'high' }, 'changed'],
  [{ ...label, product: '  COAT ' }, 'same'],
  [{ ...label, product: 'boots' }, 'changed'],
] as const)('shadow compares category, urgency and normalized fields', async (answer, result) => {
  const r = checkRig({
    shadow: true,
    device: { ...label, product: 'coat' },
    cloudText: JSON.stringify(answer),
  });
  await r.triage({ text: 'Refund coat' });
  await r.drain();
  expect(r.events.find((e) => e.type === 'check.done')).toMatchObject({ kind: 'shadow', result });
  expect(r.events.filter((e) => e.type === 'trust.updated')).toHaveLength(0);
});
test('429 sheds new shadow samples but preserves cue jobs and fails safe', async () => {
  const r = checkRig({
    shadow: true,
    error: { tier: 'cloud', name: 'Error', status: 429, code: 'fetch-error', message: 'quota' },
  });
  await r.triage();
  await r.drain();
  const shown = await r.triage({ ticketId: 'cue', text: 'Refund before my wedding' });
  expect(r.jobs.take().map((j) => j.kind)).toEqual(['cue']);
  expect(shown.urgencyState).toBe('high_unverified');
});
test('lab drains cue then shadow before agent decision and supplies checked urgency', async () => {
  let inspected = false;
  await createLabRun({
    tickets: [{ id: 'lab', subject: 'Refund before wedding', body: '', gold: label }],
    config: {
      name: 'test',
      retrieval: false,
      gates: { trust: false, vote: false, validity: true },
      shadow: true,
      answerer: 'model',
      route: 'device-first',
    },
    agent: {
      decide(_ticket, shown, events) {
        expect(events.filter((e) => e.type === 'check.done').map((e) => e.kind)).toEqual([
          'cue',
          'shadow',
        ]);
        expect(shown.answer?.urgency).toBe('high');
        expect(shown.urgencyState).toBe('raised_after_check');
        inspected = true;
        return null;
      },
    },
    records: { device: new Map(), cloud: new Map() },
    seed: 7,
    versionKeys: { triage: 'v1', urgency: 'v1', draft: 'v1' },
    makeAdapter: () => ({
      kind: 'recorded',
      availability: async () => 'available',
      async generate(req) {
        return {
          text: req.task === 'urgency_check' ? '{"urgency":"high"}' : JSON.stringify(label),
          source: req.tier === 'device' ? 'on_device' : 'in_cloud',
          latencyMs: 1,
          firstTextMs: 1,
          finishReason: 'STOP',
          usage: null,
        };
      },
    }),
  }).run();
  expect(inspected).toBe(true);
});

test('field F1 exactly 0.8 is same; a lost additional field is changed', async () => {
  const device = { ...label, product: 'coat', customer_name: 'Maya', amount: '$20' };
  for (const [cloud, expected] of [
    [{ ...device, amount: '' }, 'same'],
    [{ ...device, amount: '', customer_name: '' }, 'changed'],
  ] as const) {
    const r = checkRig({ shadow: true, device, cloudText: JSON.stringify(cloud) });
    await r.triage({ text: 'Refund coat Maya $20' });
    await r.drain();
    expect(r.events.find((e) => e.type === 'check.done')).toMatchObject({ result: expected });
  }
});

test('429 shedding ends at the exact 30 second boundary', async () => {
  const r = checkRig({
    shadow: true,
    error: { tier: 'cloud', name: 'Error', code: 'fetch-error', status: 429, message: 'quota' },
  });
  await r.triage();
  await r.drain();
  await r.clock.runUntil(r.clock.sleep(29999));
  await r.triage({ ticketId: 'before' });
  expect(r.jobs.take()).toHaveLength(0);
  await r.clock.runUntil(r.clock.sleep(1));
  await r.triage({ ticketId: 'at' });
  expect(r.jobs.take().map((j) => j.kind)).toEqual(['shadow']);
});
