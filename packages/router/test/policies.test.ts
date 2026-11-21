import { expect, test } from 'vitest';
import { ModelCallError, type RouterConfig } from '../src/ports.ts';
import { label } from './check-rig.ts';
import { policyRig } from './policy-rig.ts';

const ungated: RouterConfig = { name: 'baseline', retrieval: false, gates: { trust: false, vote: false, validity: false }, shadow: false, answerer: 'model', route: 'device-first' };
test('cloud-only never calls the device', async () => {
  const r = policyRig({ ...ungated, route: 'cloud-only' });
  expect((await r.triage()).source).toBe('in_cloud');
  expect(r.requests.map((x) => x.tier)).toEqual(['cloud']);
});
test('prefer-device shows an ungated zero-shot answer and never queues a cue', async () => {
  const r = policyRig({ ...ungated, route: 'prefer-device' });
  expect((await r.triage({ text: 'Refund before wedding' })).source).toBe('on_device');
  expect(r.jobs.take()).toEqual([]);
  expect(r.requests[0]?.prompt).not.toContain('<example>');
});
test('prefer-device errors show no answer and never fall back to cloud', async () => {
  const r = policyRig({ ...ungated, route: 'prefer-device' }, { generate: async () => { throw new ModelCallError({ tier: 'device', name: 'OperationError', message: 'failed' }); } });
  expect((await r.triage()).source).toBe('none');
  expect(r.requests.map((x) => x.tier)).toEqual(['device']);
});
test('prefer-device calls cloud only when Nano is unavailable', async () => {
  const r = policyRig({ ...ungated, route: 'prefer-device' }, { availability: 'unavailable' });
  expect((await r.triage()).source).toBe('in_cloud');
  expect(r.requests.map((x) => x.tier)).toEqual(['cloud']);
});
test('prefer-device sends an over-cap prompt and treats input-too-large as unavailable', async () => {
  const r = policyRig({ ...ungated, route: 'prefer-device' }, { generate: async () => { throw new ModelCallError({ tier: 'device', name: 'QuotaExceededError', message: 'input is too large' }); } });
  expect((await r.triage({ text: 'Refund '.repeat(10000) })).source).toBe('none');
  expect(r.requests.map((x) => x.tier)).toEqual(['device']);
  expect(r.events.some((e) => e.type === 'error.bug')).toBe(false);
  expect(r.events.some((e) => e.type === 'device.unavailable')).toBe(true);
});
test('bank without gates stays local even with a small bank and low trust', async () => {
  const examples = [0, 1, 2].map((i) => ({ ticketId: `E${i}`, inputText: 'Refund please', output: label, score: 3 - i }));
  const r = policyRig({ ...ungated, retrieval: true }, { examples });
  expect((await r.triage()).route).toBe('local');
  expect(r.requests.map((x) => x.tier)).toEqual(['device']);
  expect(r.requests[0]?.prompt.match(/<example>/g)).toHaveLength(3);
});
test('vote answers without Nano and takes urgency and sentiment from the highest-scoring majority example', async () => {
  const examples = [
    { ticketId: 'E0', inputText: 'Refund please', output: { ...label, urgency: 'high' as const, sentiment: 'negative' as const, product: 'coat' }, score: 4 },
    { ticketId: 'E1', inputText: 'Refund please', output: label, score: 3 },
    { ticketId: 'E2', inputText: 'Refund please', output: { ...label, category: 'shipping_delay' as const }, score: 2 },
  ];
  const r = policyRig({ ...ungated, retrieval: true, answerer: 'vote' }, { examples, availability: 'unavailable' });
  expect(await r.triage()).toMatchObject({ source: 'vote', route: 'local', answer: { ...label, urgency: 'high', sentiment: 'negative' } });
  expect(r.requests).toEqual([]);
});
test('vote without a majority escalates without a device call', async () => {
  const r = policyRig({ ...ungated, retrieval: true, answerer: 'vote' });
  expect((await r.triage()).source).toBe('in_cloud');
  expect(r.requests.map((x) => x.tier)).toEqual(['cloud']);
});
