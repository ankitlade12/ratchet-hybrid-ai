export const TRIAGE_WATCHDOG_MS = 20000;

export function createDeviceLane() {
  // A grant is the holder's release; a refused foreground request gets null instead.
  type Waiter = (release: (() => void) | null) => void;
  const foreground: Waiter[] = [];
  const background: Waiter[] = [];
  let held = false;
  let abandoned: Promise<unknown> | null = null;
  function grant(): void {
    if (held) return;
    const waiter = foreground.shift() ?? background.shift();
    if (waiter === undefined) return;
    held = true;
    let released = false;
    waiter(() => {
      if (released) return;
      released = true;
      held = false;
      queueMicrotask(grant);
    });
  }
  return {
    // Resolves with the holder's release once granted, or null for a foreground request that was
    // waiting when the call ahead of it turned zombie (markZombie).
    acquire(cls: 'foreground' | 'draft' | 'background'): Promise<(() => void) | null> {
      return new Promise((resolve) => {
        (cls === 'foreground' ? foreground : background).push(resolve);
        // Batch requests made in the same turn before choosing the next holder.
        queueMicrotask(grant);
      });
    },
    busy: () => held || foreground.length > 0 || background.length > 0,
    zombie: () => abandoned !== null,
    // The abandoned call keeps the lane until it truly settles, and nothing bounds when that is. So
    // the foreground requests already waiting are refused now and take the zombie path, as a ticket
    // arriving after the zombie does at Gate 1. Background requests keep waiting: laneIdle() must
    // see the true settlement. A request made later still queues; the router never makes one,
    // because Gate 1 and the device run check zombie() first.
    markZombie(call: Promise<unknown>): void {
      abandoned = call;
      for (const waiter of foreground.splice(0)) waiter(null);
      const clear = () => {
        if (abandoned === call) abandoned = null;
      };
      void call.then(clear, clear);
    },
  };
}
