export const TRIAGE_WATCHDOG_MS = 20000;

// The lane's classes, granted in this order when several wait: a ticket's triage, then plan 03-12's
// device drafts (D-42: a new ticket's triage goes ahead of a queued draft), then background work
// (the warm-up, a retried trust sample, laneIdle()). FIFO within each class.
export type LaneClass = 'foreground' | 'draft' | 'background';

export function createDeviceLane() {
  // A grant is the holder's release; a refused foreground or draft request gets null instead.
  type Waiter = (release: (() => void) | null) => void;
  const foreground: Waiter[] = [];
  const draft: Waiter[] = [];
  const background: Waiter[] = [];
  const queues: Record<LaneClass, Waiter[]> = { foreground, draft, background };
  let held = false;
  let abandoned: Promise<unknown> | null = null;
  function grant(): void {
    if (held) return;
    const waiter = foreground.shift() ?? draft.shift() ?? background.shift();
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
    // Resolves with the holder's release once granted, or null for a foreground or draft request
    // that was waiting when the call ahead of it turned zombie (markZombie).
    acquire(cls: LaneClass): Promise<(() => void) | null> {
      return new Promise((resolve) => {
        queues[cls].push(resolve);
        // Batch requests made in the same turn before choosing the next holder.
        queueMicrotask(grant);
      });
    },
    busy: () => held || foreground.length > 0 || draft.length > 0 || background.length > 0,
    zombie: () => abandoned !== null,
    // The abandoned call keeps the lane until it truly settles, and nothing bounds when that is. So
    // the foreground requests already waiting are refused now and take the zombie path, as a ticket
    // arriving after the zombie does at Gate 1. Waiting drafts are refused the same way (plan
    // 03-10's rule for 03-12): a draft behind a zombie would wait on that unbounded settle, while
    // refused it takes the cloud draft fallback, or says on-device AI is unavailable when the
    // ticket can't use the cloud. Background requests keep waiting: laneIdle() and the warm-up must
    // see the true settlement. A request made later still queues; the router never makes one,
    // because Gate 1 and the device run check zombie() first.
    markZombie(call: Promise<unknown>): void {
      abandoned = call;
      for (const waiter of [...foreground.splice(0), ...draft.splice(0)]) waiter(null);
      const clear = () => {
        if (abandoned === call) abandoned = null;
      };
      void call.then(clear, clear);
    },
  };
}
