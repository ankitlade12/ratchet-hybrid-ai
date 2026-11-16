import {
  EXTENSION_ID,
  HOSTED_MATCH_PATTERN,
  MAX_HANDOFF_TEXT,
  MAX_OPEN_OUTCOMES,
  type OpenOutcome,
} from '@ratchet/bridge';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_ID, MENU_ID, onCommand, onMenuClick, registerShell } from './background.ts';
import type {
  ChromeLike,
  MenuClickInfo,
  SessionItems,
  SessionKey,
  TabLike,
} from './chrome-like.ts';

// Chrome settles its API promises in a later task, and so does this stand-in.
function later<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), 0));
}

// storage.session hands out copies of only the keys asked for.
function pick(items: Partial<SessionItems>, keys: SessionKey | SessionKey[]) {
  const picked: Partial<SessionItems> = {};
  for (const key of [keys].flat()) {
    if (items[key] !== undefined) Object.assign(picked, { [key]: structuredClone(items[key]) });
  }
  return picked;
}

type Config = {
  open?: () => Promise<void>;
  hostPermission?: boolean;
  selection?: () => Promise<{ result?: unknown }[]>;
  onOpened?: boolean;
  failFirstWrite?: boolean;
};

// A stand-in for the chrome APIs the worker calls. It records the calls whose order matters, keeps
// storage.session and the context menu in memory, and holds the listeners registerShell adds so a
// test can fire them. Like the real chrome in an extension, it has a runtime.id.
function fakeChrome(config: Config = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  const session: Partial<SessionItems> = {};
  const writes: Partial<SessionItems>[] = [];
  const menuItems: unknown[] = [];
  const behaviors: unknown[] = [];
  const installed: (() => unknown)[] = [];
  const clicked: ((info: MenuClickInfo, tab?: TabLike) => unknown)[] = [];
  const commands: ((command: string, tab?: TabLike) => unknown)[] = [];
  const opened: (() => unknown)[] = [];
  let failWrite = config.failFirstWrite ?? false;
  const record = (name: string, ...args: unknown[]) => calls.push({ name, args });

  const api: ChromeLike = {
    runtime: { id: EXTENSION_ID, onInstalled: { addListener: (l) => installed.push(l) } },
    sidePanel: {
      open(options) {
        record('sidePanel.open', options);
        return config.open ? config.open() : later(undefined);
      },
      setPanelBehavior(behavior) {
        behaviors.push(behavior);
        return later(undefined);
      },
      onOpened: config.onOpened === false ? undefined : { addListener: (l) => opened.push(l) },
    },
    contextMenus: {
      async removeAll() {
        record('contextMenus.removeAll');
        await later(undefined);
        menuItems.length = 0;
      },
      create(properties) {
        record('contextMenus.create', properties);
        menuItems.push(properties);
      },
      onClicked: { addListener: (l) => clicked.push(l) },
    },
    commands: {
      getAll: () => later([]),
      onCommand: { addListener: (l) => commands.push(l) },
    },
    scripting: {
      executeScript(injection) {
        record('scripting.executeScript', injection.target);
        return config.selection ? config.selection() : later([{ result: 'a\nb' }]);
      },
    },
    storage: {
      session: {
        async get(keys) {
          await later(undefined);
          return pick(session, keys);
        },
        async set(items) {
          record('storage.session.set', Object.keys(items));
          await later(undefined);
          if (failWrite) {
            failWrite = false;
            throw new Error('storage.session quota exceeded');
          }
          writes.push(structuredClone(items));
          Object.assign(session, structuredClone(items));
        },
        async remove() {
          await later(undefined);
        },
        onChanged: { addListener: () => undefined },
      },
    },
    permissions: {
      contains(permissions) {
        record('permissions.contains', permissions);
        return later(config.hostPermission ?? true);
      },
    },
  };

  return {
    api,
    calls,
    session,
    writes,
    menuItems,
    behaviors,
    install: () => Promise.all(installed.map((listener) => listener())),
    click: (info: MenuClickInfo, tab?: TabLike) =>
      Promise.all(clicked.map((listener) => listener(info, tab))),
    command: (name: string, tab?: TabLike) =>
      Promise.all(commands.map((listener) => listener(name, tab))),
    panelOpened: () => Promise.all(opened.map((listener) => listener())),
    listenerCounts: () => ({
      installed: installed.length,
      clicked: clicked.length,
      commands: commands.length,
      opened: opened.length,
    }),
  };
}

// Vitest runs on Node, whose process reports a rejection nothing handled. The extension's types
// leave Node out, so this names only the event the test listens to.
type RejectionListener = (reason: unknown) => void;
const nodeProcess = (
  globalThis as typeof globalThis & {
    process: {
      on(event: 'unhandledRejection', listener: RejectionListener): void;
      off(event: 'unhandledRejection', listener: RejectionListener): void;
    };
  }
).process;

const TAB = { id: 7, windowId: 1 };
const MENU_INFO = { menuItemId: MENU_ID, frameId: 3, selectionText: 'a b' };
const NOW = 1_700_000_000_000;

const gestures = [
  { trigger: 'menu', fire: (api: ChromeLike) => onMenuClick(api, MENU_INFO, TAB) },
  { trigger: 'command', fire: (api: ChromeLike) => onCommand(api, COMMAND_ID, TAB) },
] as const;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(gestures)('the $trigger gesture', ({ trigger, fire }) => {
  it('opens the side panel first, synchronously, before any other call', async () => {
    const fake = fakeChrome();
    const done = fire(fake.api);
    // Checked before any microtask runs: an await before open() may lose the user gesture.
    expect(fake.calls[0]).toEqual({ name: 'sidePanel.open', args: [{ windowId: 1 }] });

    await done;
    expect(fake.calls.map(({ name }) => name)).toEqual([
      'sidePanel.open',
      'permissions.contains',
      'scripting.executeScript',
      'storage.session.set',
    ]);
  });

  it('writes the handoff and its open record, without text, in one storage.session.set', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const fake = fakeChrome();
    await fire(fake.api);

    expect(fake.writes).toHaveLength(1);
    const [write] = fake.writes;
    expect(Object.keys(write ?? {}).sort()).toEqual(['day0Opens', 'handoff']);
    expect(write?.handoff).toStrictEqual({
      id: expect.any(String),
      text: 'a\nb',
      at: NOW,
      via: 'executeScript',
    });
    expect(write?.handoff?.id).not.toBe('');
    expect(write?.day0Opens).toStrictEqual([
      {
        trigger,
        ok: true,
        error: null,
        at: NOW,
        hostPermission: true,
        via: 'executeScript',
        lines: 2,
      },
    ]);
  });

  it.each([true, false])(
    'records the host permission at the gesture as the run tag: %s',
    async (hostPermission) => {
      const fake = fakeChrome({ hostPermission });
      await fire(fake.api);
      expect(fake.calls).toContainEqual({
        name: 'permissions.contains',
        args: [{ origins: [HOSTED_MATCH_PATTERN] }],
      });
      expect(fake.session.day0Opens).toEqual([expect.objectContaining({ hostPermission })]);
    },
  );

  it.each([
    {
      what: 'a lost user gesture',
      error: new Error('sidePanel.open() may only be called in response to a user gesture.'),
      recorded: 'Error',
    },
    {
      what: 'an error with a long name',
      error: Object.assign(new Error('x'), { name: 'E'.repeat(80) }),
      recorded: 'E'.repeat(64),
    },
  ])(
    'records ok false and the error name when open rejects on $what, leaving no unhandled rejection',
    async ({ error, recorded }) => {
      const unhandled: unknown[] = [];
      const listener = (reason: unknown) => {
        unhandled.push(reason);
      };
      nodeProcess.on('unhandledRejection', listener);
      try {
        const fake = fakeChrome({ open: () => Promise.reject(error) });
        await expect(fire(fake.api)).resolves.toBeUndefined();
        await later(undefined);
        expect(unhandled).toEqual([]);
        expect(fake.session.day0Opens).toEqual([
          expect.objectContaining({ trigger, ok: false, error: recorded }),
        ]);
        // The handoff still goes out: the panel may already be open.
        expect(fake.session.handoff).toEqual(expect.objectContaining({ text: 'a\nb' }));
      } finally {
        nodeProcess.off('unhandledRejection', listener);
      }
    },
  );

  it('stores the first 20 000 characters of a longer selection and counts the lines it stored', async () => {
    const text = 'line\n'.repeat(5_000);
    const fake = fakeChrome({ selection: () => later([{ result: text }]) });
    await fire(fake.api);
    expect(fake.session.handoff?.text).toBe(text.slice(0, MAX_HANDOFF_TEXT));
    expect(fake.session.handoff?.text).toHaveLength(20_000);
    expect(fake.session.day0Opens?.[0]?.lines).toBe(4_001);
  });

  it('appends its record to the open log and keeps only the last 20', async () => {
    const fake = fakeChrome();
    const earlier: OpenOutcome = {
      trigger: 'menu',
      ok: true,
      error: null,
      at: 0,
      hostPermission: true,
      via: 'executeScript',
      lines: 1,
    };
    fake.session.day0Opens = Array.from({ length: MAX_OPEN_OUTCOMES }, (_, at) => ({
      ...earlier,
      at,
    }));
    await fire(fake.api);
    const opens = fake.session.day0Opens ?? [];
    expect(opens).toHaveLength(MAX_OPEN_OUTCOMES);
    expect(opens[0]?.at).toBe(1);
    expect(opens.at(-1)).toEqual(expect.objectContaining({ trigger, lines: 2 }));
  });

  it('two gestures in quick succession both reach the open log, each with its own handoff id', async () => {
    const fake = fakeChrome();
    await Promise.all([fire(fake.api), fire(fake.api)]);
    expect(fake.session.day0Opens).toHaveLength(2);
    const [first, second] = fake.writes.map(({ handoff }) => handoff?.id);
    expect(first).not.toBe(second);
  });

  it('a failed storage write does not keep later gestures from being recorded', async () => {
    const fake = fakeChrome({ failFirstWrite: true });
    await expect(fire(fake.api)).rejects.toThrow('quota');
    await fire(fake.api);
    expect(fake.session.day0Opens).toHaveLength(1);
  });
});

describe('reading the selection', () => {
  it("the menu path reads the clicked frame and falls back to the menu's selectionText", async () => {
    const fake = fakeChrome({ selection: () => later([{ result: null }]) });
    await onMenuClick(fake.api, MENU_INFO, TAB);
    expect(fake.calls).toContainEqual({
      name: 'scripting.executeScript',
      args: [{ tabId: 7, frameIds: [3] }],
    });
    expect(fake.session.handoff).toEqual(
      expect.objectContaining({ text: 'a b', via: 'selectionText' }),
    );
    expect(fake.session.day0Opens).toEqual([
      expect.objectContaining({ via: 'selectionText', lines: 1 }),
    ]);
  });

  it('the shortcut path reads the top frame and has no fallback text', async () => {
    const fake = fakeChrome({
      selection: () => Promise.reject(new Error('Cannot access contents of the page')),
    });
    await onCommand(fake.api, COMMAND_ID, TAB);
    expect(fake.calls).toContainEqual({
      name: 'scripting.executeScript',
      args: [{ tabId: 7, frameIds: [0] }],
    });
    expect(fake.session.handoff).toEqual(
      expect.objectContaining({ text: '', via: 'selectionText' }),
    );
    expect(fake.session.day0Opens).toEqual([
      expect.objectContaining({ via: 'selectionText', lines: 0 }),
    ]);
  });
});

describe('the handlers', () => {
  it.each<{ what: string; fire: (api: ChromeLike) => unknown }>([
    {
      what: 'another menu item',
      fire: (api) => onMenuClick(api, { ...MENU_INFO, menuItemId: 'other' }, TAB),
    },
    { what: 'another command', fire: (api) => onCommand(api, '_execute_action', TAB) },
    { what: 'a menu click without a tab', fire: (api) => onMenuClick(api, MENU_INFO) },
    {
      what: 'a menu click on a tab without an id',
      fire: (api) => onMenuClick(api, MENU_INFO, { windowId: 1 }),
    },
    {
      what: 'a command on a tab without a window id',
      fire: (api) => onCommand(api, COMMAND_ID, { id: 7 }),
    },
  ])('ignore $what, making no call at all', async ({ fire }) => {
    const fake = fakeChrome();
    await fire(fake.api);
    await later(undefined);
    expect(fake.calls).toEqual([]);
    expect(fake.writes).toEqual([]);
  });
});

describe('registerShell', () => {
  it('registers one listener each for install, menu clicks, commands and panel opens, and runs nothing yet', () => {
    const fake = fakeChrome();
    registerShell(fake.api);
    expect(fake.listenerCounts()).toEqual({ installed: 1, clicked: 1, commands: 1, opened: 1 });
    expect(fake.calls).toEqual([]);
    expect(fake.behaviors).toEqual([]);
  });

  it('on install, the toolbar button opens the panel and the triage menu item exists', async () => {
    const fake = fakeChrome();
    registerShell(fake.api);
    await fake.install();
    expect(fake.behaviors).toEqual([{ openPanelOnActionClick: true }]);
    expect(fake.menuItems).toEqual([
      { id: MENU_ID, title: 'Triage with Ratchet', contexts: ['selection'] },
    ]);
  });

  it('a Reload, which fires install again, never duplicates the menu item', async () => {
    const fake = fakeChrome();
    registerShell(fake.api);
    await fake.install();
    await fake.install();
    expect(fake.menuItems).toEqual([
      { id: MENU_ID, title: 'Triage with Ratchet', contexts: ['selection'] },
    ]);
    expect(fake.calls.map(({ name }) => name)).toEqual([
      'contextMenus.removeAll',
      'contextMenus.create',
      'contextMenus.removeAll',
      'contextMenus.create',
    ]);
  });

  it('routes menu clicks and commands to their handlers', async () => {
    const fake = fakeChrome();
    registerShell(fake.api);
    await fake.click(MENU_INFO, TAB);
    await fake.command(COMMAND_ID, TAB);
    expect(fake.session.day0Opens?.map(({ trigger }) => trigger)).toEqual(['menu', 'command']);
  });

  it('counts every panel open in day0OnOpened, two in quick succession included', async () => {
    const fake = fakeChrome();
    registerShell(fake.api);
    await fake.panelOpened();
    await Promise.all([fake.panelOpened(), fake.panelOpened()]);
    expect(fake.session.day0OnOpened).toBe(3);
  });

  it('without sidePanel.onOpened (before Chrome 141), registers the rest and does not throw', () => {
    const fake = fakeChrome({ onOpened: false });
    expect(() => registerShell(fake.api)).not.toThrow();
    expect(fake.listenerCounts()).toEqual({ installed: 1, clicked: 1, commands: 1, opened: 0 });
  });
});

// Evaluates background.ts afresh under the globals the test has set.
async function importBackground() {
  vi.resetModules();
  return import('./background.ts');
}

describe('the module', () => {
  it('importing it outside an extension does not throw and registers nothing', async () => {
    expect(globalThis).not.toHaveProperty('chrome');
    await expect(importBackground()).resolves.toHaveProperty('registerShell');

    // A chrome object without runtime.id, as on an ordinary web page, is no extension either.
    const fake = fakeChrome();
    vi.stubGlobal('chrome', {
      ...fake.api,
      runtime: { onInstalled: fake.api.runtime.onInstalled },
    });
    await importBackground();
    expect(fake.listenerCounts()).toEqual({ installed: 0, clicked: 0, commands: 0, opened: 0 });
  });

  it('importing it inside the extension registers the shell on chrome', async () => {
    const fake = fakeChrome();
    vi.stubGlobal('chrome', fake.api);
    await importBackground();
    expect(fake.listenerCounts()).toEqual({ installed: 1, clicked: 1, commands: 1, opened: 1 });
  });
});
