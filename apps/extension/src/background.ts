import {
  HOSTED_MATCH_PATTERN,
  MAX_HANDOFF_TEXT,
  MAX_OPEN_OUTCOMES,
  type OpenOutcome,
} from '@ratchet/bridge';
import type { ChromeLike, MenuClickInfo, TabLike } from './chrome-like.ts';
import { lineCount, readSelection, type SelectedText } from './selection.ts';

// The extension's service worker. The toolbar button, the context-menu item and the keyboard
// shortcut open the side panel, and the two gestures also hand the page's selection to it.

// Plan 01-09's name for the same narrow chrome type.
export type ShellApi = ChromeLike;

export const MENU_ID = 'ratchet-triage';
// The command's name in manifest.json.
export const COMMAND_ID = 'triage-selection';
// The longest error name the bridge accepts in an open record.
const MAX_ERROR_LENGTH = 64;

export function registerShell(api: ChromeLike): void {
  api.runtime.onInstalled.addListener(async () => {
    // The toolbar button opens the side panel.
    api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    // Reload fires onInstalled again, and an existing id cannot be created twice (C-08).
    await api.contextMenus.removeAll();
    api.contextMenus.create({ id: MENU_ID, title: 'Triage with Ratchet', contexts: ['selection'] });
  });
  api.contextMenus.onClicked.addListener((info, tab) => onMenuClick(api, info, tab));
  api.commands.onCommand.addListener((command, tab) => onCommand(api, command, tab));
  // Chrome 141 and later. D-15 check 8 compares this count with the panel's page loads.
  api.sidePanel.onOpened?.addListener(() => countPanelOpen(api));
}

export function onMenuClick(
  api: ChromeLike,
  info: MenuClickInfo,
  tab?: TabLike,
): Promise<void> | undefined {
  const target = gestureTab(tab);
  if (info.menuItemId !== MENU_ID || target === null) return;
  // First and synchronous: an await before open() may lose the user gesture it needs (C-01, S12).
  const openError = errorOf(api.sidePanel.open({ windowId: target.windowId }));
  return handOff(api, 'menu', openError, () =>
    readSelection(api, target.tabId, info.frameId, info.selectionText),
  );
}

export function onCommand(
  api: ChromeLike,
  command: string,
  tab?: TabLike,
): Promise<void> | undefined {
  const target = gestureTab(tab);
  if (command !== COMMAND_ID || target === null) return;
  // First and synchronous, as on the menu path.
  const openError = errorOf(api.sidePanel.open({ windowId: target.windowId }));
  // A shortcut has no clicked frame and no selectionText: read the top frame, with no fallback.
  return handOff(api, 'command', openError, () => readSelection(api, target.tabId, 0));
}

// The gesture's tab and window, or null when Chrome left either out.
function gestureTab(tab?: TabLike): { tabId: number; windowId: number } | null {
  const tabId = tab?.id;
  const windowId = tab?.windowId;
  return tabId === undefined || windowId === undefined ? null : { tabId, windowId };
}

// null when open() resolves, or the error's name. It never rejects, so a lost gesture is recorded
// instead of left unhandled (C-11).
function errorOf(opening: Promise<void>): Promise<string | null> {
  return opening.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.name : 'Error').slice(0, MAX_ERROR_LENGTH),
  );
}

// Everything after the gesture. The handoff and its open record go in one storage.session.set,
// so the panel never sees a handoff without its record. The record carries no text (C-11), and
// it outlives the handoff, so each gesture's read path and line count survive a closed panel.
async function handOff(
  api: ChromeLike,
  trigger: OpenOutcome['trigger'],
  openError: Promise<string | null>,
  read: () => Promise<SelectedText>,
): Promise<void> {
  const at = Date.now();
  // The run the gesture belongs to: Run A has the host permission and Run B does not (D-15).
  const hostPermission = await api.permissions.contains({ origins: [HOSTED_MATCH_PATTERN] });
  const { text, via } = await read();
  const error = await openError;
  const handoff = { id: crypto.randomUUID(), text: text.slice(0, MAX_HANDOFF_TEXT), at, via };
  const record: OpenOutcome = {
    trigger,
    ok: error === null,
    error,
    at,
    hostPermission,
    via,
    lines: lineCount(handoff.text),
  };
  await inOrder(async () => {
    const { day0Opens = [] } = await api.storage.session.get('day0Opens');
    const opens = [...day0Opens, record].slice(-MAX_OPEN_OUTCOMES);
    await api.storage.session.set({ handoff, day0Opens: opens });
  });
}

function countPanelOpen(api: ChromeLike): Promise<void> {
  return inOrder(async () => {
    const { day0OnOpened = 0 } = await api.storage.session.get('day0OnOpened');
    await api.storage.session.set({ day0OnOpened: day0OnOpened + 1 });
  });
}

// storage.session has no transactions, so its read-then-write updates run one at a time. Two
// quick gestures would otherwise both read the old log, and one record would be lost. A failed
// update rejects for its caller only; the next one still runs.
let updates: Promise<void> = Promise.resolve();
function inOrder(update: () => Promise<void>): Promise<void> {
  const run = updates.then(update);
  updates = run.catch(() => undefined);
  return run;
}

// Register only inside the extension. Node (the tests) has no chrome global, and an ordinary
// page's chrome object has no runtime.id.
if (globalThis.chrome?.runtime?.id) registerShell(chrome);
