import { describe, expect, test } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import type { ModelAdapter } from '../src/ports.ts';
import { POLICIES } from '../src/runtime/policies.ts';
import { label } from './check-rig.ts';
import { policyRig } from './policy-rig.ts';

// D-29 and DASH-04's adjacency edge, with no router change: the router takes one snapshot of the
// policy per ticket, so a kill switch that turns on while a ticket is being triaged never splits it.
// The ticket in progress keeps its snapshot and its route; the next ticket reads `kill_switch`.
// Plan 04-04's real-time Remote Config makes that switch arrive mid-ticket in seconds (D-30, D-33).

describe('a kill switch that turns on mid-ticket never splits the ticket (D-29, DASH-04)', () => {
  test('the first ticket keeps its local route and answer; the second routes to the cloud with kill_switch', async () => {
    // The switch Remote Config holds, and how often the router read the policy.
    const live = { killSwitch: false, reads: 0 };
    const generate: ModelAdapter['generate'] = async (request) => {
      // Remote Config turns the switch on while Nano is answering the first ticket.
      if (request.ticketId === 'T1' && request.tier === 'device') live.killSwitch = true;
      return {
        text: request.task === 'urgency_check' ? '{"urgency":"high"}' : JSON.stringify(label),
        source: request.tier === 'device' ? 'on_device' : 'in_cloud',
        latencyMs: 1,
        firstTextMs: 1,
        finishReason: 'STOP',
        usage: null,
      };
    };
    const r = policyRig(POLICIES.ratchet.config, {
      warm: true,
      generate,
      // The rig copies these fields into every snapshot it hands the router, so the getter is read
      // once per snapshot: what the switch holds at that moment.
      policy: {
        get killSwitch() {
          live.reads += 1;
          return live.killSwitch;
        },
      },
    });
    await r.prepare();
    const first = await r.triage({ ticketId: 'T1', text: 'Refund please' });
    expect(live.killSwitch).toBe(true);
    const second = await r.triage({ ticketId: 'T2', text: 'Refund please, the coat is torn' });

    const of = (ticketId: string, type: TicketEvent['type']) =>
      r.events.filter((event) => event.ticketId === ticketId && event.type === type);
    const routed = (ticketId: string) =>
      of(ticketId, 'routed').map((event) => (event.type === 'routed' ? event : null));

    // The ticket in progress keeps the snapshot it started with: local, no kill_switch anywhere.
    expect(first).toMatchObject({ route: 'local', source: 'on_device' });
    expect(routed('T1')).toEqual([expect.objectContaining({ route: 'local', reasons: [] })]);
    const firstReasons = r.events
      .filter((event) => event.ticketId === 'T1')
      .flatMap((event) => ('reasons' in event ? event.reasons : []));
    expect(firstReasons).not.toContain('kill_switch');

    // The next ticket reads the switch: the cloud answers it, and the reason says why.
    expect(second).toMatchObject({ route: 'cloud', source: 'in_cloud' });
    expect(routed('T2')).toEqual([
      expect.objectContaining({ route: 'cloud', reasons: ['kill_switch'] }),
    ]);
    // One snapshot per ticket (D-29): the router read the policy once for each.
    expect(live.reads).toBe(2);
    expect((await r.tickets.loadState('T1'))?.policy.killSwitch).toBe(false);
    expect((await r.tickets.loadState('T2'))?.policy.killSwitch).toBe(true);
  });
});
