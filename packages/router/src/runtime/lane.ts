export const TRIAGE_WATCHDOG_MS = 20000;

export function createDeviceLane() {
  type Waiter = (release: () => void) => void;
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
    acquire(cls: 'foreground' | 'background'): Promise<() => void> {
      return new Promise((resolve) => {
        (cls === 'foreground' ? foreground : background).push(resolve);
        // Batch requests made in the same turn before choosing the next holder.
        queueMicrotask(grant);
      });
    },
    busy: () => held || foreground.length > 0 || background.length > 0,
    zombie: () => abandoned !== null,
    markZombie(call: Promise<unknown>): void {
      abandoned = call;
      const clear = () => {
        if (abandoned === call) abandoned = null;
      };
      void call.then(clear, clear);
    },
  };
}
