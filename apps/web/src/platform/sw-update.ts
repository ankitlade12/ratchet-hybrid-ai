// Service-worker updates (APP-01, D-25, UI-SPEC E6): a new version waits until the agent asks for
// it. useServiceWorkerUpdates() runs once in main.tsx's App and feeds the plugin's needRefresh into
// swUpdate.updateReady; the strip shows "Update ready" and its notice offers "Reload Ratchet".
// Nothing reloads a page without that click:
// - the plugin's own reload on a controller change is replaced by onNeedReload, which reloads only
//   the page whose "Reload Ratchet" asked for the new version; another tab or panel whose service
//   worker changed under it keeps its ticket and its "Update ready" (edge APP-01 concurrency);
// - a click after the new version already took over just reloads;
// - a page no service worker controls (after a hard reload) reloads once the new worker is active,
//   since the takeover never reaches it (sw-takeover.ts);
// - a new version that hasn't taken over 10 s after the click says the update didn't load.
// No Firebase or router import: this module is in the entry chunk.

import { useRegisterSW } from 'virtual:pwa-register/preact';
import { type ReadonlySignal, signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { reloadUncontrolled } from './sw-takeover.ts';

export const UPDATE_TAKEOVER_MS = 10_000;

const updateReady = signal(false);
const failed = signal(false);
// The plugin's update function: tells the waiting service worker to take over.
let skipWaiting: (() => Promise<void>) | null = null;
// This page's "Reload Ratchet" asked for the new version.
let requested = false;
// The new version already controls this page: another page applied it.
let takenOver = false;
let giveUp: ReturnType<typeof setTimeout> | undefined;

function reloadPage(): void {
  clearTimeout(giveUp);
  location.reload();
}

export const swUpdate: {
  updateReady: ReadonlySignal<boolean>;
  failed: ReadonlySignal<boolean>;
  reload(): Promise<void>;
} = {
  updateReady,
  failed,
  // The only path to the new version: called from a click on "Reload Ratchet".
  async reload() {
    failed.value = false;
    requested = true;
    if (takenOver || skipWaiting === null) {
      reloadPage();
      return;
    }
    // A page no service worker controls never hears the takeover (sw-takeover.ts).
    const container = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    if ((await reloadUncontrolled(container, reloadPage)) === 'reloaded') return;
    try {
      await skipWaiting();
    } catch {
      requested = false;
      failed.value = true;
      return;
    }
    clearTimeout(giveUp);
    giveUp = setTimeout(() => {
      requested = false;
      failed.value = true;
    }, UPDATE_TAKEOVER_MS);
  },
};

export function useServiceWorkerUpdates(): void {
  // With injectRegister: null nothing else registers the service worker.
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onNeedReload() {
      takenOver = true;
      if (requested) reloadPage();
    },
  });
  skipWaiting = () => updateServiceWorker(true);
  useEffect(() => {
    updateReady.value = needRefresh;
  }, [needRefresh]);
}
