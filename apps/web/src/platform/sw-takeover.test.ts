import { describe, expect, test, vi } from 'vitest';
import { reloadUncontrolled, type WorkerContainer } from './sw-takeover.ts';

// A page no service worker controls (a hard reload, say) never hears the new worker take over
// (seen live on 2026-11-24: "Update ready", then "The update didn't load" after Reload Ratchet), so
// it reloads itself once the waiting worker is active (APP-01, D-25).
function worker(state: ServiceWorkerState) {
  const target = new EventTarget() as EventTarget & { state: ServiceWorkerState };
  target.state = state;
  return {
    worker: target as unknown as ServiceWorker,
    become(next: ServiceWorkerState) {
      target.state = next;
      target.dispatchEvent(new Event('statechange'));
    },
  };
}

function container(controlled: boolean, waiting: ServiceWorker | null): WorkerContainer {
  return {
    controller: controlled ? ({} as ServiceWorker) : null,
    getRegistration: async () => ({ waiting }) as ServiceWorkerRegistration,
  };
}

describe('reloadUncontrolled (APP-01, D-25)', () => {
  test('a controlled page is left to the takeover, as before', async () => {
    const reload = vi.fn();
    expect(await reloadUncontrolled(container(true, worker('installed').worker), reload)).toBe(
      'controlled',
    );
    expect(await reloadUncontrolled(undefined, reload)).toBe('controlled');
    expect(reload).not.toHaveBeenCalled();
  });

  test('an uncontrolled page with nothing waiting reloads at once: another page applied the update', async () => {
    const reload = vi.fn();
    expect(await reloadUncontrolled(container(false, null), reload)).toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('an uncontrolled page reloads once the waiting worker is active, and only then', async () => {
    const reload = vi.fn();
    const next = worker('installed');
    expect(await reloadUncontrolled(container(false, next.worker), reload)).toBe('awaiting');
    next.become('activating');
    expect(reload).not.toHaveBeenCalled();
    next.become('activated');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
