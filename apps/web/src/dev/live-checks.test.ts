import type { TicketEvent } from '@ratchet/router';
import { expect, test, vi } from 'vitest';
import { delayedAiFetch, overlapFailures } from './live-checks.ts';

test('overlap needs settled device calls and complete ordered cloud evidence', () => {
  const events: TicketEvent[] = [
    { v: 1, ticketId: 'A', seq: 0, at: 1, type: 'device.started', promptHash: 'a', examples: 0 },
    { v: 1, ticketId: 'A', seq: 1, at: 2, type: 'cloud.send', kind: 'triage', promptHash: 'a' },
    { v: 1, ticketId: 'A', seq: 2, at: 5, type: 'cloud.done', kind: 'triage', latencyMs: 3 },
    { v: 1, ticketId: 'B', seq: 0, at: 10, type: 'device.started', promptHash: 'b', examples: 0 },
    { v: 1, ticketId: 'B', seq: 1, at: 11, type: 'cloud.send', kind: 'triage', promptHash: 'b' },
    { v: 1, ticketId: 'B', seq: 2, at: 12, type: 'cloud.done', kind: 'triage', latencyMs: 1 },
  ];
  expect(
    overlapFailures(
      events,
      ['A', 'B'],
      new Map([
        ['A', 10],
        ['B', 15],
      ]),
    ),
  ).toEqual([]);
  expect(overlapFailures(events, ['A', 'B'], new Map([['A', 11]]))).toContain(
    'second device start preceded first settlement',
  );
  expect(overlapFailures(events.slice(0, -1), ['A', 'B'], new Map([['A', 10]]))).toContain(
    'cloud send/done order not proven',
  );
});

test('deadline delay honors abort before network and leaves non-AI traffic alone', async () => {
  const original = vi.fn<typeof fetch>(async () => new Response('ok'));
  const starts: number[] = [];
  const delayed = delayedAiFetch(original, starts);
  const controller = new AbortController();
  const request = delayed('https://firebasevertexai.googleapis.com/v1/test', {
    signal: controller.signal,
  });
  controller.abort(new DOMException('aborted', 'AbortError'));
  await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  expect(starts).toHaveLength(1);
  expect(original).not.toHaveBeenCalled();
  await delayed('https://localhost/dev-api/read');
  expect(original).toHaveBeenCalledTimes(1);
});
