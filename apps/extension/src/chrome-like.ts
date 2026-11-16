import type { HandoffMessage, OpenOutcome } from '@ratchet/bridge';

// The chrome APIs the extension shell calls, narrowed to the members it uses. The real chrome
// global satisfies this type structurally, and tests pass a stand-in.

type ChromeEvent<Listener> = { addListener(listener: Listener): void };

// The tab a gesture came from. Chrome can leave out its id, for example for a devtools window.
export type TabLike = { id?: number; windowId?: number };

export type MenuClickInfo = {
  menuItemId: number | string;
  frameId?: number;
  selectionText?: string;
};

// What the shell keeps in storage.session, which lives in memory only. Only handoff holds ticket
// text, and only until the app acknowledges it (C-09). The rest is the Day-0 open log and the
// counters (D-15 checks 6 and 8).
export type SessionItems = {
  handoff: Omit<HandoffMessage, 'v' | 'type'>;
  day0Opens: OpenOutcome[];
  day0OnOpened: number;
  day0PanelLoads: number;
};

export type SessionKey = keyof SessionItems;

export type SessionChanges = {
  [Key in SessionKey]?: { newValue?: SessionItems[Key]; oldValue?: SessionItems[Key] };
};

export type ChromeLike = {
  runtime: { id: string; onInstalled: ChromeEvent<() => void> };
  sidePanel: {
    open(options: { windowId: number }): Promise<void>;
    setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>;
    // Chrome 141 and later.
    onOpened?: ChromeEvent<() => void>;
  };
  contextMenus: {
    removeAll(): Promise<void>;
    create(properties: { id: string; title: string; contexts: ['selection'] }): void;
    onClicked: ChromeEvent<(info: MenuClickInfo, tab?: TabLike) => void>;
  };
  commands: {
    getAll(): Promise<{ name?: string; shortcut?: string }[]>;
    onCommand: ChromeEvent<(command: string, tab?: TabLike) => void>;
  };
  scripting: {
    executeScript(injection: {
      target: { tabId: number; frameIds: number[] };
      func: () => string;
    }): Promise<{ result?: unknown }[]>;
  };
  storage: {
    session: {
      get(keys: SessionKey | SessionKey[]): Promise<Partial<SessionItems>>;
      set(items: Partial<SessionItems>): Promise<void>;
      remove(keys: SessionKey | SessionKey[]): Promise<void>;
      onChanged: ChromeEvent<(changes: SessionChanges) => void>;
    };
  };
  permissions: { contains(permissions: { origins: string[] }): Promise<boolean> };
};
