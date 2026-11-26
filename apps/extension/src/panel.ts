import { HOSTED_MATCH_PATTERN, post } from '@ratchet/bridge';
import type { ChromeLike } from './chrome-like.ts';
import {
  createCollectFacts,
  createPanelController,
  createReadyWatch,
  READY_TIMEOUT_MS,
} from './panel-controller.ts';

// The side panel page. It frames the hosted app, hands the app the pending selection once the app
// reports ready, and gives it the shell facts the Day-0 check matrix needs (D-13, D-15). With no
// ready after 45 s it says the app didn't load and offers "Try again" (D-34, E36).
const api: ChromeLike = chrome;

// Measured once, when this page loads, and never again: a page kept open across a Site access
// change still reports the run it was loaded in, Run A with the host permission or Run B without.
const panelLoadedAt = Date.now();
const hostPermission = api.permissions.contains({ origins: [HOSTED_MATCH_PATTERN] });

const frame = document.querySelector<HTMLIFrameElement>('iframe#app');
const note = document.getElementById('note');
const frameWindow = frame?.contentWindow;

// The failure note's two sentences and its one button, built as text nodes (UI-SPEC §15). The note
// is an alert, so filling it just before it shows is what has a screen reader say it, once.
function showNote(into: HTMLElement, tryAgain: () => void): void {
  const first = document.createElement('p');
  first.className = 'note-first';
  first.textContent = 'Ratchet didn’t load.';
  const rest = document.createElement('p');
  rest.className = 'note-rest';
  rest.textContent = 'Check your connection, then try again.';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Try again';
  button.addEventListener('click', tryAgain);
  into.replaceChildren(first, rest, button);
  into.hidden = false;
}

if (frame && note && frameWindow) {
  const watch = createReadyWatch({
    timeoutMs: READY_TIMEOUT_MS,
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    show: () => showNote(note, () => watch.retry()),
    hide: () => {
      note.hidden = true;
    },
    reloadFrame: () => {
      // The same address again, so the app loads from the start, and focus follows it in (§17).
      // biome-ignore lint/correctness/noSelfAssign: assigning src starts a new navigation even to the same address, which is the reload
      frame.src = frame.src;
      frame.focus();
    },
  });
  const controller = createPanelController({
    frameWindow,
    post,
    storage: api.storage.session,
    collectFacts: createCollectFacts(api, { panelLoadedAt, hostPermission }),
    onReady: () => {
      document.documentElement.dataset.app = 'ready';
      // A late ready clears the note, so it never claims the app failed.
      watch.ready();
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
