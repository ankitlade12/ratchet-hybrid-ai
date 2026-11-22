import { signal } from '@preact/signals';

// The browser's connectivity (D-15, WORK-08): a signal for the UI, kept current by the window's
// online and offline events, and isOnline() for code that reads connectivity when work runs.
export const online = signal(globalThis.navigator?.onLine ?? true);

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    online.value = true;
  });
  window.addEventListener('offline', () => {
    online.value = false;
  });
}

// Read at the moment work runs (D-15): the router takes it at triage, never from when the work was
// queued.
export function isOnline(): boolean {
  return globalThis.navigator?.onLine ?? online.value;
}
