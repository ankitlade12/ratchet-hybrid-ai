import { expect, test } from 'vitest';
import { createDeviceLane, TRIAGE_WATCHDOG_MS } from '../src/runtime/lane.ts';

test('foreground precedes background queued in the same turn, with FIFO within each class', async () => {
  const lane = createDeviceLane();
  const order: string[] = [];
  const run = async (name: string, cls: 'foreground' | 'background') => {
    const release = await lane.acquire(cls);
    if (release === null) throw new Error(`${name} was refused with no zombie`);
    order.push(name);
    expect(lane.busy()).toBe(true);
    release();
    release(); // An old holder cannot release its successor.
  };
  await Promise.all([
    run('b1', 'background'),
    run('f1', 'foreground'),
    run('f2', 'foreground'),
    run('b2', 'background'),
    run('f3', 'foreground'),
  ]);
  expect(order).toEqual(['f1', 'f2', 'f3', 'b1', 'b2']);
  expect(lane.busy()).toBe(false);
  expect(TRIAGE_WATCHDOG_MS).toBe(20000);
});

test.each(['resolve', 'reject'] as const)(
  'zombie holds the lane until underlying call %ss',
  async (settlement) => {
    const lane = createDeviceLane();
    const release = await lane.acquire('foreground');
    if (release === null) throw new Error('an idle lane refused a request');
    const call = Promise.withResolvers<void>();
    const settled = call.promise.then(release, release);
    lane.markZombie(call.promise);
    let next = false;
    const waiter = lane.acquire('foreground').then((done) => {
      next = true;
      done?.();
    });
    await Promise.resolve();
    expect(lane.zombie()).toBe(true);
    expect(lane.busy()).toBe(true);
    expect(next).toBe(false);
    if (settlement === 'resolve') call.resolve();
    else call.reject(new Error('late rejection'));
    await settled;
    await waiter;
    expect(next).toBe(true);
    expect(lane.zombie()).toBe(false);
    expect(lane.busy()).toBe(false);
  },
);

test('a call turning zombie refuses the foreground requests queued behind it, while background ones wait for its settle', async () => {
  const lane = createDeviceLane();
  const release = await lane.acquire('foreground');
  if (release === null) throw new Error('an idle lane refused a request');
  const call = Promise.withResolvers<void>();
  const settled = call.promise.then(release, release);
  const queued = lane.acquire('foreground');
  let idle = false;
  const background = lane.acquire('background').then((done) => {
    idle = true;
    done?.();
  });
  await Promise.resolve();
  lane.markZombie(call.promise);
  // The queued ticket is told at once, so it never waits on a call with no bound on its settle.
  expect(await queued).toBeNull();
  expect(lane.zombie()).toBe(true);
  expect(lane.busy()).toBe(true);
  // laneIdle() relies on a background request waiting for the true settlement.
  expect(idle).toBe(false);
  call.resolve();
  await settled;
  await background;
  expect(idle).toBe(true);
  expect(lane.zombie()).toBe(false);
  expect(lane.busy()).toBe(false);
});
