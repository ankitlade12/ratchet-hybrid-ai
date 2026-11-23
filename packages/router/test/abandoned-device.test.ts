import { expect, test } from 'vitest';
import { durableRig } from './durable-rig.ts';

// Code review WR-02: under the durable queue (the web app, where ratchet:nano is shared across
// pages), a device triage the watchdog gave up on is told so: its signal aborts, so a call still
// waiting for the lock in the adapter stops waiting and never runs Nano later for a ticket nobody
// waits on, and this page's lane frees as soon as the call settles. Phase 2's sync path passes no
// signal: there an abandoned call keeps the lane until it truly settles (cloud.test, T-02-36).
test('a device triage abandoned at the watchdog is aborted, and the lane frees when it settles', async () => {
  const r = durableRig({ deviceMs: 120_000 });
  const a = r.router();
  await r.triage(a, { text: 'Please refund my order' });
  expect(r.events.find((event) => event.type === 'device.unavailable')).toMatchObject({
    detail: 'watchdog',
  });
  // The cloud answered once the device gave up.
  expect(r.events.find((event) => event.type === 'answer')).toMatchObject({ source: 'in_cloud' });
  await r.clock.runUntil(a.laneIdle());
  expect(r.clock.now()).toBeLessThan(120_000);
  expect(a.health().deviceZombie).toBe(false);
});
