// The page's shell (UI-SPEC W1, W2, §13), one per page and shared by its routes: the Workspace and
// Settings show one strip and one notice stack from one state, whichever route the page opened on.
// It exists before the runtime, so the strip shows from the first frame, and whichever route boots
// the runtime attaches it (attach runs once). Storage problems and a stuck App Check come from the
// live root, a waiting update from the service worker.
import { effect, signal } from '@preact/signals';
import { createRealClock } from '@ratchet/router';
import { online } from '../platform/connectivity.ts';
import { swUpdate } from '../platform/sw-update.ts';
import { onDeviceSeen, seenFrom } from './on-device-seen.ts';
import { bootFacts, createShellState } from './shell-state.ts';

export const pageShell = createShellState({
  online,
  clock: createRealClock(),
  storage: bootFacts.storage,
  appCheckStuck: bootFacts.appCheckStuck,
  appCheckRefused: bootFacts.appCheckRefused,
  updateReady: swUpdate.updateReady,
});

// The privacy page boots no runtime, so it can't learn the on-device state; it reads what this shell
// knows instead (04-UI-SPEC Amendment 7). Live: a change here reaches it while it is open.
effect(() => {
  onDeviceSeen.value = seenFrom(pageShell.onDevice.value);
});

// The agent opened the update notice from the strip's "Update ready" (E6).
export const updateOpened = signal(false);
