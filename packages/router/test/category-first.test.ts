import { describe, expect, test } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import type { ModelAdapter } from '../src/ports.ts';
import { POLICIES } from '../src/runtime/policies.ts';
import { label } from './check-rig.ts';
import { policyRig } from './policy-rig.ts';

// WORK-01: "The category chip appears first, while urgency, fields and sentiment stream in." The
// chips follow the router's *.field events, so the category's event must come first even when a
// model streams its JSON keys out of schema order. Here both tiers send urgency and sentiment before
// the category, one piece at a time.
const PIECES = [
  `{"urgency":"${label.urgency}",`,
  `"sentiment":"${label.sentiment}",`,
  `"category":"${label.category}",`,
  '"order_id":"","product":"","customer_name":"","amount":""}',
];

type Seen = { key: string; piecesSoFar: number };

async function triageOutOfOrder(warm: boolean) {
  // How many pieces each tier has streamed so far, read when a field event is emitted.
  const delivered = { device: 0, cloud: 0 };
  const generate: ModelAdapter['generate'] = async (request, io) => {
    if (request.task !== 'triage') throw new Error(`unexpected ${request.task} request`);
    for (const piece of PIECES) {
      delivered[request.tier] += 1;
      io.onText?.(piece, 0);
      await Promise.resolve();
    }
    return {
      text: PIECES.join(''),
      source: request.tier === 'device' ? 'on_device' : 'in_cloud',
      latencyMs: 1,
      firstTextMs: 1,
      finishReason: 'STOP',
      usage: null,
    };
  };
  const r = policyRig(POLICIES.ratchet.config, { warm, generate });
  await r.prepare();
  const seen: Record<'device' | 'cloud', Seen[]> = { device: [], cloud: [] };
  const events: TicketEvent[] = [];
  const result = await r.clock.runUntil(
    r.router.triage(
      { ticketId: 'T', text: 'Refund please', localOnly: false, online: true },
      (event) => {
        events.push(event);
        if (event.type === 'device.field')
          seen.device.push({ key: event.key, piecesSoFar: delivered.device });
        if (event.type === 'cloud.field')
          seen.cloud.push({ key: event.key, piecesSoFar: delivered.cloud });
      },
    ),
  );
  return { result, events, seen };
}

describe('the category streams first, whatever order the model writes its keys in (WORK-01)', () => {
  test('on a local route, Nano’s urgency and sentiment wait for its category, which comes first', async () => {
    const { result, seen } = await triageOutOfOrder(true);
    expect(result).toMatchObject({ route: 'local', source: 'on_device' });
    expect(seen.device.map((s) => s.key)).toEqual(['category', 'urgency', 'sentiment']);
    // Nothing is shown while only urgency and sentiment have arrived: the first field event
    // comes with the third piece, the one that completes the category.
    expect(seen.device.every((s) => s.piecesSoFar >= 3)).toBe(true);
  });

  test('on a cloud route, the cloud’s chips also start with the category', async () => {
    const { result, seen } = await triageOutOfOrder(false);
    expect(result).toMatchObject({ route: 'cloud', source: 'in_cloud' });
    expect(seen.cloud.map((s) => s.key)).toEqual(['category', 'urgency', 'sentiment']);
    expect(seen.cloud.every((s) => s.piecesSoFar >= 3)).toBe(true);
    // Nano's practice run streams the same way, so its fields start with the category too.
    expect(seen.device.map((s) => s.key)).toEqual(['category', 'urgency', 'sentiment']);
  });
});
