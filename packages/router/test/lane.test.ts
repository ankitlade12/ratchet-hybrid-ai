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

// Plan 03-10: the draft class (plan 03-12's device drafts) sits between the two Phase 2 classes.
test('waiting classes are granted foreground, then draft, then background, FIFO within each', async () => {
  const lane = createDeviceLane();
  const order: string[] = [];
  const run = async (name: string, cls: 'foreground' | 'draft' | 'background') => {
    const release = await lane.acquire(cls);
    if (release === null) throw new Error(`${name} was refused with no zombie`);
    order.push(name);
    release();
  };
  await Promise.all([
    run('b1', 'background'),
    run('d1', 'draft'),
    run('f1', 'foreground'),
    run('d2', 'draft'),
    run('b2', 'background'),
    run('f2', 'foreground'),
  ]);
  expect(order).toEqual(['f1', 'f2', 'd1', 'd2', 'b1', 'b2']);
  expect(lane.busy()).toBe(false);
});

test('behind a holder, a draft waiter goes before an earlier background one and after a later foreground one', async () => {
  const lane = createDeviceLane();
  const release = await lane.acquire('background');
  if (release === null) throw new Error('an idle lane refused a request');
  const order: string[] = [];
  const queue = (name: string, cls: 'foreground' | 'draft' | 'background') =>
    lane.acquire(cls).then((done) => {
      order.push(done === null ? `${name}:refused` : name);
      done?.();
    });
  const waiting = [queue('b1', 'background')];
  await Promise.resolve();
  waiting.push(queue('d1', 'draft'));
  await Promise.resolve();
  waiting.push(queue('f1', 'foreground'));
  await Promise.resolve();
  release();
  await Promise.all(waiting);
  expect(order).toEqual(['f1', 'd1', 'b1']);
});

// The decision 03-12 builds on: a zombie's settle has no bound, so a device draft waiting behind
// one is refused (null) at once, as a foreground ticket is, and takes the cloud draft fallback or
// says it is unavailable. Background requests keep waiting for the true settlement.
test('a call turning zombie refuses the draft requests queued behind it too; background ones still wait', async () => {
  const lane = createDeviceLane();
  const release = await lane.acquire('foreground');
  if (release === null) throw new Error('an idle lane refused a request');
  const call = Promise.withResolvers<void>();
  const settled = call.promise.then(release, release);
  let draft: (() => void) | null | 'waiting' = 'waiting';
  const drafted = lane.acquire('draft').then((done) => {
    draft = done;
    done?.();
  });
  let idle = false;
  const background = lane.acquire('background').then((done) => {
    idle = true;
    done?.();
  });
  await Promise.resolve();
  lane.markZombie(call.promise);
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  expect(draft).toBeNull();
  expect(idle).toBe(false);
  call.resolve();
  await settled;
  await Promise.all([drafted, background]);
  expect(idle).toBe(true);
  expect(lane.busy()).toBe(false);
});
