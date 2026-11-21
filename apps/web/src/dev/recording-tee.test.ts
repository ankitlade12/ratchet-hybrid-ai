import { createLabRun, type LabTicket, type ModelAdapter } from '@ratchet/router';
import { expect, it, vi } from 'vitest';

const ticket: LabTicket = { id: 'test', subject: 'Test', body: 'Synthetic fixture', gold: {
  category: 'billing', urgency: 'low', sentiment: 'neutral', order_id: '', amount: '', date: '', product: '',
} };
const live: ModelAdapter = { kind: 'live', availability: async () => 'available', generate: async () => ({
  text: JSON.stringify(ticket.gold), source: 'on_device', latencyMs: 0, firstTextMs: null, finishReason: 'STOP', usage: null,
}) };

it('awaits ticket progress after each frozen-bank triage without finalizing', async () => {
  const onTicket = vi.fn();
  const lab = createLabRun({ tickets: [ticket], records: { device: new Map(), cloud: new Map() },
    seed: 1, policy: 'firebase-default', versionKeys: { triage: 't', urgency: 'u', draft: 'd' },
    makeAdapter: () => live, onTicket,
  });
  await lab.run();
  expect(onTicket).toHaveBeenCalledOnce();
  const events = await lab.run([ticket], { fixedBank: true });
  expect(events.some(event => event.type === 'finalized')).toBe(false);
});
