import { expect, test } from 'vitest';
import { createMemoryExampleStore } from '../src/lab/memory-stores.ts';
import { durableRig, MEDIUM } from './durable-rig.ts';

// Plan 03-10 (D-13): once a ticket's text leaves the device after review, its snapshot keeps no
// text. The ticket can still be reviewed again (a correction from Changed after review, D-12): its
// label updates its example, whose text stays, and with no example left there is nothing to learn
// from, so none is added with empty text.
const TEXT = 'Please refund my order';
const CORRECTION = { ...MEDIUM, category: 'shipping_delay' as const };

async function purgedTicket(r: ReturnType<typeof durableRig>) {
  await r.triage(r.router(), { text: TEXT });
  await r.clock.runUntil(
    r
      .router()
      .finalize(
        'T',
        { label: MEDIUM, reason: 'confirmed', at: r.clock.now(), urgencyChanged: false },
        r.sink,
      ),
  );
  const snapshot = await r.tickets.loadState('T');
  if (snapshot === undefined) throw new Error('no snapshot');
  // What the ticket store's purge leaves in the snapshot.
  await r.tickets.saveState({ ...snapshot, input: { ...snapshot.input, text: '' }, cleaned: '' });
}

test('a correction after the purge updates the example’s label and keeps its text', async () => {
  const r = durableRig({ trustGate: true });
  await purgedTicket(r);
  expect((await r.examples.byTicketId('T'))?.inputText).toBe(TEXT);
  await r.clock.runUntil(
    r
      .router()
      .finalize(
        'T',
        { label: CORRECTION, reason: 'corrected', at: r.clock.now(), urgencyChanged: false },
        r.sink,
      ),
  );
  expect(await r.examples.byTicketId('T')).toMatchObject({
    inputText: TEXT,
    output: CORRECTION,
    source: 'agent',
  });
});

test('with no example left (the bank was cleared since), a purged ticket’s review adds none', async () => {
  const r = durableRig({ trustGate: true });
  await purgedTicket(r);
  const cleared = createMemoryExampleStore();
  const from = r.events.length;
  await r.clock.runUntil(
    r
      .router(cleared)
      .finalize(
        'T',
        { label: CORRECTION, reason: 'corrected', at: r.clock.now(), urgencyChanged: false },
        r.sink,
      ),
  );
  const after = r.events.slice(from).map((event) => event.type);
  expect(after).toContain('finalized');
  expect(after).not.toContain('bank.changed');
  expect(await cleared.all()).toEqual([]);
});
