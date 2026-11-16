import type { ChromeLike, MenuClickInfo, TabLike } from './chrome-like.ts';
import { readSelection } from './selection.ts';

// RED stub: the contract's names and types, with spike 002's background.js behavior in the bodies.

export type ShellApi = ChromeLike;

export const MENU_ID = 'ratchet-triage';
export const COMMAND_ID = 'triage-selection';

export function registerShell(api: ChromeLike): void {
  api.runtime.onInstalled.addListener(() => {
    api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    api.contextMenus.create({ id: MENU_ID, title: 'Triage with Ratchet', contexts: ['selection'] });
  });
  api.contextMenus.onClicked.addListener((info, tab) => onMenuClick(api, info, tab));
  api.commands.onCommand.addListener((command, tab) => onCommand(api, command, tab));
}

// The spike's ordering bug: the storage write is awaited before sidePanel.open().
async function handOff(api: ChromeLike, text: string, windowId: number): Promise<void> {
  await api.storage.session.set({
    handoff: { id: 'spike', text, at: Date.now(), via: 'selectionText' },
  });
  await api.sidePanel.open({ windowId });
}

export function onMenuClick(
  api: ChromeLike,
  info: MenuClickInfo,
  tab?: TabLike,
): Promise<void> | undefined {
  if (info.menuItemId !== MENU_ID || tab?.windowId === undefined) return;
  return handOff(api, info.selectionText || '', tab.windowId);
}

export function onCommand(
  api: ChromeLike,
  command: string,
  tab?: TabLike,
): Promise<void> | undefined {
  if (command !== COMMAND_ID || !tab?.id || tab.windowId === undefined) return;
  // The spike opened first here but never handled the outcome.
  api.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
  return readSelection(api, tab.id, 0).then(({ text }) =>
    api.storage.session.set({
      handoff: { id: 'spike', text, at: Date.now(), via: 'executeScript' },
    }),
  );
}

// Register only inside the extension. Node (the tests) has no chrome global, and an ordinary
// page's chrome object has no runtime.id.
if (globalThis.chrome?.runtime?.id) registerShell(chrome);
