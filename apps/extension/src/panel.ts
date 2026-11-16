import { HOSTED_MATCH_PATTERN, post } from '@ratchet/bridge';
import type { ChromeLike } from './chrome-like.ts';
import { createCollectFacts, createPanelController } from './panel-controller.ts';

// The side panel page. It frames the hosted app, hands the app the pending selection once the app
// reports ready, and gives it the shell facts the Day-0 check matrix needs (D-13, D-15).
const READY_TIMEOUT_MS = 45_000;
const api: ChromeLike = chrome;

// Measured once, when this page loads, and never again: a page kept open across a Site access
// change still reports the run it was loaded in, Run A with the host permission or Run B without.
const panelLoadedAt = Date.now();
const hostPermission = api.permissions.contains({ origins: [HOSTED_MATCH_PATTERN] });

const frame = document.querySelector<HTMLIFrameElement>('iframe#app');
const note = document.getElementById('note');
const frameWindow = frame?.contentWindow;

if (frameWindow) {
  const controller = createPanelController({
    frameWindow,
    post,
    storage: api.storage.session,
    collectFacts: createCollectFacts(api, { panelLoadedAt, hostPermission }),
    onReady: () => {
      document.documentElement.dataset.app = 'ready';
      // A late ready clears the note, so it never claims the app failed.
      if (note !== null) note.hidden = true;
    },
  });
  // Attached before anything is awaited, so an early ready is never missed.
  window.addEventListener('message', (event) => void controller.onMessage(event));
  api.storage.session.onChanged.addListener((changes) => void controller.onStorageChanged(changes));
}

// Each panel open should be a fresh page load. D-15 check 8 compares this count of page loads
// with the worker's day0OnOpened.
async function countPageLoad(): Promise<void> {
  const { day0PanelLoads = 0 } = await api.storage.session.get('day0PanelLoads');
  await api.storage.session.set({ day0PanelLoads: day0PanelLoads + 1 });
}
void countPageLoad();

setTimeout(() => {
  if (document.documentElement.dataset.app === 'ready' || note === null) return;
  note.textContent = 'The hosted app did not report ready';
  note.hidden = false;
}, READY_TIMEOUT_MS);
