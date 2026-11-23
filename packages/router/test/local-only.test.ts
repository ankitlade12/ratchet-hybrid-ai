import { describe, expect, test } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import type { JobSpec } from '../src/ports.ts';
import type { Router } from '../src/runtime/router.ts';
import { CUE_TEXT, durableRig } from './durable-rig.ts';

// Plan 03-13 (WORK-07, D-23, T-03-40): Local only turned on mid-ticket. From then on the ticket is
// local only in every router instance that shares the stores: no permit is minted for it, no work
// is queued for it, a job queued before is cancelled without a word, and a draft or a Regenerate
// that would need the cloud is unavailable. What was sent before stays in the ledger.
const PLAIN = 'Refund please for my coat';

function after(events: readonly TicketEvent[], from: number, ticketId = 'T'): TicketEvent[] {
  return events.slice(from).filter((event) => event.ticketId === ticketId);
}

describe('Router.makeLocalOnly (D-23)', () => {
  test('a job queued before is cancelled at run, emitting nothing and sending nothing', async () => {
    const r = durableRig({ shadow: true, draw: () => 0 });
    const a = r.router();
    await r.triage(a, { text: PLAIN });
    const [shadow] = r.jobs.rows();
    expect(shadow?.kind).toBe('shadow');
    if (shadow === undefined) throw new Error('expected the queued double-check');
    await r.clock.runUntil(a.makeLocalOnly('T', r.sink));
    const from = r.events.length;
    expect(await r.run(a, shadow)).toEqual({ kind: 'cancelled' });
    expect(after(r.events, from)).toEqual([]);
    expect(r.cloudSends()).toEqual([]);
    expect(r.permits).toEqual([]);
    expect(await r.tickets.sends('T')).toEqual([]);
    // The same job delivered to another instance is cancelled there too.
    expect(await r.run(r.router(), { ...shadow })).toEqual({ kind: 'cancelled' });
    expect(after(r.events, from)).toEqual([]);
  });

  test('a cloud-answered ticket keeps its earlier send, refuses Regenerate, and drafts only on the device', async () => {
    const r = durableRig({ trustGate: true });
    const a = r.router();
    await r.triage(a, { text: PLAIN });
    const sent = await r.tickets.sends('T');
    expect(sent.map((entry) => entry.kind)).toEqual(['triage']);
    const permits = r.permits.length;
    await r.clock.runUntil(a.makeLocalOnly('T', r.sink));
    expect((await r.tickets.loadState('T'))?.input.localOnly).toBe(true);

    let from = r.events.length;
    await r.clock.runUntil(a.draft('T', { reason: 'regenerate' }, r.sink));
    expect(after(r.events, from)).toEqual([
      expect.objectContaining({ type: 'draft.unavailable', reason: 'local_only', error: null }),
    ]);
    // Nano gone: the draft that would have run in the cloud is unavailable on this device.
    r.settings.availability = 'unavailable';
    from = r.events.length;
    await r.clock.runUntil(a.draft('T', { reason: 'auto' }, r.sink));
    expect(after(r.events, from).map((event) => event.type)).toEqual(['draft.unavailable']);
    expect(after(r.events, from)[0]).toMatchObject({ reason: 'local_only' });
    expect(r.permits).toHaveLength(permits);
    expect(r.cloudSends().map((request) => request.task)).toEqual(['triage']);
    expect(await r.tickets.sends('T')).toEqual(sent);
  });

  test('a ticket this instance never triaged comes back from its snapshot, and another instance sees the flag', async () => {
    const r = durableRig({ trustGate: true });
    const a = r.router();
    await r.triage(a, { ticketId: 'T', text: PLAIN });
    await r.triage(a, { ticketId: 'U', text: PLAIN });
    const sends = r.cloudSends('T').length + r.cloudSends('U').length;
    // B never held either ticket: it rehydrates each and saves the sticky flag.
    const b = r.router();
    await r.clock.runUntil(b.makeLocalOnly('T', r.sink));
    await r.clock.runUntil(b.makeLocalOnly('U', r.sink));
    expect((await r.tickets.loadState('T'))?.input.localOnly).toBe(true);
    expect((await r.tickets.loadState('U'))?.input.localOnly).toBe(true);
    // A still holds its own state from before Local only: a re-triage there stays local only...
    const from = r.events.length;
    await r.triage(a, { ticketId: 'T', text: PLAIN, localOnly: false });
    expect(after(r.events, from, 'T').find((event) => event.type === 'received')).toMatchObject({
      localOnly: true,
    });
    // ...and a Regenerate there is refused, reading the flag from the saved snapshot.
    await r.clock.runUntil(a.draft('U', { reason: 'regenerate' }, r.sink));
    expect(after(r.events, from, 'U')).toEqual([
      expect.objectContaining({ type: 'draft.unavailable', reason: 'local_only' }),
    ]);
    expect(r.cloudSends('T').length + r.cloudSends('U').length).toBe(sends);
    expect(r.jobs.rows()).toEqual([]);
  });

  test('a pending urgency check can’t run now, so the urgency stays high, unverified (fail-safe)', async () => {
    const r = durableRig();
    const a = r.router();
    await r.triage(a, { text: CUE_TEXT });
    expect(r.jobs.rows().map((job) => job.kind)).toEqual(['cue']);
    const from = r.events.length;
    await r.clock.runUntil(a.makeLocalOnly('T', r.sink));
    expect(after(r.events, from)).toEqual([
      expect.objectContaining({ type: 'urgency.state', state: 'high_unverified' }),
    ]);
    const [cue] = r.jobs.rows();
    if (cue === undefined) throw new Error('expected the queued cue check');
    expect(await r.run(a, cue)).toEqual({ kind: 'cancelled' });
    expect(r.cloudSends()).toEqual([]);
  });

  test('Local only that lands while a cloud draft writes its ledger entry stops the request', async () => {
    const r = durableRig({ trustGate: true });
    const a = r.router();
    await r.triage(a, { text: PLAIN });
    const b = r.router();
    const append = r.tickets.appendSend.bind(r.tickets);
    r.tickets.appendSend = async (entry) => {
      await append(entry);
      if (entry.kind === 'draft') await b.makeLocalOnly('T', r.sink);
    };
    const from = r.events.length;
    await r.clock.runUntil(a.draft('T', { reason: 'regenerate' }, r.sink));
    expect(r.cloudSends().map((request) => request.task)).toEqual(['triage']);
    expect(after(r.events, from).at(-1)).toMatchObject({
      type: 'draft.unavailable',
      reason: 'local_only',
    });
    // The entry written ahead stays: the ledger reads it as sent, or cancelled at the last moment.
    expect((await r.tickets.sends('T')).map((entry) => entry.kind)).toEqual(['triage', 'draft']);
  });

  test('turning it on twice changes nothing more, and a ticket with no state is left alone', async () => {
    const r = durableRig();
    const a = r.router();
    await r.clock.runUntil(a.makeLocalOnly('missing', r.sink));
    await r.triage(a, { text: PLAIN });
    await r.clock.runUntil(a.makeLocalOnly('T', r.sink));
    const from = r.events.length;
    await r.clock.runUntil(a.makeLocalOnly('T', r.sink));
    expect(after(r.events, from)).toEqual([]);
    expect((await r.tickets.loadState('T'))?.input.localOnly).toBe(true);
  });
});

// Code review CR-01: the side panel and a tab both run jobs, and either can claim the other's. An
// instance running a job still holds the ticket as it was when the job started, and the job ends by
// saving that state. A save from it must neither turn Local only off nor move the ticket back a
// revision, or every later privacy check (and the next claim) reads the stale snapshot.
describe('a save from an instance that held the ticket from before (CR-01)', () => {
  // The panel claims the job and its cloud call goes out; the call is in flight when this returns.
  async function inFlight(r: ReturnType<typeof durableRig>, panel: Router, job: JobSpec) {
    const running = panel.runJob(job, r.sink);
    await r.clock.runUntil(r.clock.sleep(1));
    return { running };
  }

  test('Local only turned on while another instance’s job is in its cloud call stays on after that job saves, and nothing later reaches the cloud', async () => {
    const r = durableRig({ shadow: true, draw: () => 0, cloudMs: 1_700 });
    const tab = r.router();
    await r.triage(tab, { text: CUE_TEXT });
    const cue = r.jobs.rows().find((job) => job.kind === 'cue');
    const shadow = r.jobs.rows().find((job) => job.kind === 'shadow');
    if (cue === undefined || shadow === undefined) throw new Error('expected both checks queued');
    const panel = r.router();
    const { running } = await inFlight(r, panel, cue);
    expect(r.cloudSends().map((request) => request.task)).toEqual(['urgency_check']);
    // The agent turns Local only on in the tab during that call.
    await r.clock.runUntil(tab.makeLocalOnly('T', r.sink));
    const cut = {
      requests: r.requests.length,
      permits: r.permits.length,
      sends: (await r.tickets.sends('T')).length,
    };
    expect(await r.clock.runUntil(running)).toEqual({ kind: 'done' });
    expect((await r.tickets.loadState('T'))?.input.localOnly).toBe(true);
    // The other queued check is cancelled wherever it runs, and says nothing.
    const from = r.events.length;
    expect(await r.run(r.router(), shadow)).toEqual({ kind: 'cancelled' });
    expect(after(r.events, from)).toEqual([]);
    // The panel's hint drops the tab's state, so its Retry draft comes back from the snapshot; the
    // panel itself still holds the ticket as it was before.
    tab.evict('T');
    r.settings.availability = 'unavailable';
    await r.clock.runUntil(tab.draft('T', { reason: 'retry' }, r.sink));
    await r.clock.runUntil(panel.draft('T', { reason: 'regenerate' }, r.sink));
    expect(r.requests.slice(cut.requests).filter((request) => request.tier === 'cloud')).toEqual(
      [],
    );
    expect(r.permits).toHaveLength(cut.permits);
    expect(await r.tickets.sends('T')).toHaveLength(cut.sends);
  });

  test('a save of an older revision never replaces the newer one, so the newer revision’s check still runs', async () => {
    const r = durableRig({ cloudMs: 1_700 });
    const tab = r.router();
    await r.triage(tab, { text: CUE_TEXT });
    const [first] = r.jobs.rows();
    if (first === undefined) throw new Error('expected the urgency check queued');
    const { running } = await inFlight(r, r.router(), first);
    // The agent triages the ticket again in the tab during that call: revision 2, with its check.
    await r.triage(tab, { text: CUE_TEXT });
    const [second] = r.jobs.rows();
    expect(second).toMatchObject({ kind: 'cue', revision: 2 });
    if (second === undefined) throw new Error('expected revision 2’s check');
    expect(await r.clock.runUntil(running)).toEqual({ kind: 'done' });
    expect((await r.tickets.loadState('T'))?.revision).toBe(2);
    // Revision 2's check runs wherever it is claimed, from the snapshot revision 2 saved.
    const sent = r.cloudSends().length;
    expect(await r.run(r.router(), second)).toEqual({ kind: 'done' });
    expect(r.cloudSends()).toHaveLength(sent + 1);
  });
});
