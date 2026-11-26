import {
  type BridgeMessage,
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  HOSTED_ORIGIN,
  type OpenOutcome,
  parse,
  type ShellFacts,
} from '@ratchet/bridge';
import { describe, expect, it } from 'vitest';
import { COMMAND_ID } from './background.ts';
import type { SessionChanges, SessionItems, SessionKey } from './chrome-like.ts';
import {
  createCollectFacts,
  createPanelController,
  createReadyWatch,
  READY_TIMEOUT_MS,
} from './panel-controller.ts';

const NOW = 1_700_000_000_000;
const HANDOFF: SessionItems['handoff'] = { id: 'h-1', text: 'a\nb', at: NOW, via: 'executeScript' };
const OPEN: OpenOutcome = {
  trigger: 'menu',
  ok: true,
  error: null,
  at: NOW,
  hostPermission: true,
  via: 'executeScript',
  lines: 2,
};
const FACTS: ShellFacts = {
  extensionId: EXTENSION_ID,
  hostPermission: true,
  panelLoadedAt: NOW,
  shortcut: '⇧⌘Y',
  opens: [OPEN],
  onOpenedCount: 1,
  panelLoads: 0,
};
const READY = { v: 1, type: 'ratchet/ready', protocols: [1] };
const ack = (id: string) => ({ v: 1, type: 'ratchet/ack', id });
const handoffMessage = (handoff: SessionItems['handoff']) => ({
  v: 1,
  type: 'ratchet/handoff',
  ...handoff,
});
// The setup's collectFacts counts its calls in panelLoads, so each post shows it is fresh.
const factsMessage = (call: number) => ({
  v: 1,
  type: 'ratchet/shell-facts',
  facts: { ...FACTS, panelLoads: call },
});

// The iframe's window. A post straight to it would skip the bridge, so it refuses.
function fakeFrame() {
  return {
    postMessage(): void {
      throw new Error('panel posts go through the bridge');
    },
  };
}

// storage.session in memory. Like Chrome, get hands out copies of only the keys asked for.
function fakeSession(initial: Partial<SessionItems> = {}) {
  const items: Partial<SessionItems> = structuredClone(initial);
  const removed: SessionKey[] = [];
  const storage = {
    async get(keys: SessionKey | SessionKey[]) {
      const picked: Partial<SessionItems> = {};
      for (const key of [keys].flat()) {
        if (items[key] !== undefined) Object.assign(picked, { [key]: structuredClone(items[key]) });
      }
      return picked;
    },
    async remove(keys: SessionKey | SessionKey[]) {
      for (const key of [keys].flat()) {
        items[key] = undefined;
        removed.push(key);
      }
    },
  };
  return { items, removed, storage };
}

function setup(stored: Partial<SessionItems> = {}) {
  const frameWindow = fakeFrame();
  const posts: { target: unknown; message: BridgeMessage; targetOrigin: string }[] = [];
  const session = fakeSession(stored);
  let factsCalls = 0;
  let readies = 0;
  const controller = createPanelController({
    frameWindow,
    post: (target, message, targetOrigin) => {
      posts.push({ target, message, targetOrigin });
    },
    storage: session.storage,
    collectFacts: async () => {
      factsCalls += 1;
      return { ...FACTS, panelLoads: factsCalls };
    },
    onReady: () => {
      readies += 1;
    },
  });
  // A message event as the panel page receives it, by default from its own iframe.
  const fromApp = (data: unknown, from: { origin?: string; source?: unknown } = {}) =>
    controller.onMessage({ origin: HOSTED_ORIGIN, source: frameWindow, data, ...from });
  return { controller, posts, session, frameWindow, fromApp, readies: () => readies };
}

// The messages the panel posted, after checking that every post went through the bridge to the
// iframe's own window and the hosted origin.
function sent({ posts, frameWindow }: ReturnType<typeof setup>): unknown[] {
  for (const { target, targetOrigin } of posts) {
    expect(target).toBe(frameWindow);
    expect(targetOrigin).toBe(HOSTED_ORIGIN);
  }
  return posts.map(({ message }) => message);
}

describe('createPanelController', () => {
  it('after a valid ready, posts the stored handoff and then the shell facts to the hosted app', async () => {
    const t = setup({ handoff: HANDOFF });
    await t.fromApp(READY);
    expect(sent(t)).toEqual([handoffMessage(HANDOFF), factsMessage(1)]);
    expect(t.readies()).toBe(1);
  });

  it('with no stored handoff, ready posts only the shell facts', async () => {
    const t = setup();
    await t.fromApp(READY);
    expect(sent(t)).toEqual([factsMessage(1)]);
  });

  it('an ack with the stored handoff id removes the selected text', async () => {
    const t = setup({ handoff: HANDOFF });
    await t.fromApp(READY);
    await t.fromApp(ack(HANDOFF.id));
    expect(t.session.removed).toEqual(['handoff']);
    expect(t.session.items.handoff).toBeUndefined();
  });

  it('an ack with another id removes nothing', async () => {
    const t = setup({ handoff: HANDOFF });
    await t.fromApp(READY);
    await t.fromApp(ack('h-0'));
    expect(t.session.removed).toEqual([]);
    expect(t.session.items.handoff).toEqual(HANDOFF);
  });

  it.each([
    { from: 'another origin', event: { origin: 'https://ratchet-hybrid-ai.firebaseapp.com' } },
    // The bridge allows this origin too, so only the panel's own check can refuse it.
    { from: "the extension's own origin", event: { origin: EXTENSION_ORIGIN } },
    { from: 'another window on the hosted origin', event: { source: fakeFrame() } },
    // EXT-03: only the exact hosted origin passes. A host that only starts with it, another port,
    // another scheme or a trailing slash is a different origin.
    { from: 'a look-alike host', event: { origin: `${HOSTED_ORIGIN}.evil.example` } },
    { from: 'the hosted origin on another port', event: { origin: `${HOSTED_ORIGIN}:8443` } },
    { from: 'the hosted origin over http', event: { origin: 'http://ratchet-hybrid-ai.web.app' } },
    { from: 'the hosted origin with a trailing slash', event: { origin: `${HOSTED_ORIGIN}/` } },
  ])('a ready or an ack from $from posts nothing and changes no storage', async ({ event }) => {
    const t = setup({ handoff: HANDOFF });
    await t.fromApp(READY, event);
    await t.fromApp(ack(HANDOFF.id), event);
    expect(t.posts).toEqual([]);
    expect(t.session.removed).toEqual([]);
    expect(t.readies()).toBe(0);

    // The panel is not ready either, so a new handoff still waits.
    await t.controller.onStorageChanged({ handoff: { newValue: HANDOFF } });
    expect(t.posts).toEqual([]);
  });

  // EXT-03: a message with no data, a value that is not an object, or a missing or wrong v or type
  // is ignored from the app's own frame too: nothing thrown, nothing posted, no storage touched, and
  // the pending handoff stays for the next valid ready.
  it.each<[string, unknown]>([
    ['no data at all', undefined],
    ['null', null],
    ['a string', 'ratchet/ready'],
    ['a number', 1],
    ['an array', [READY]],
    ['an empty object', {}],
    ['a ready with no v', { type: 'ratchet/ready', protocols: [1] }],
    ['a ready with a v that is text', { ...READY, v: '1' }],
    ['a ready of protocol version 2', { ...READY, v: 2 }],
    ['a message with no type', { v: 1, protocols: [1] }],
    ['a message whose type is not text', { ...READY, type: 7 }],
    ['an ack with a type in the wrong case', { ...ack(HANDOFF.id), type: 'Ratchet/Ack' }],
  ])('ignores %s, with no throw, no reply and no storage change', async (_case, data) => {
    const t = setup({ handoff: HANDOFF });
    await expect(t.fromApp(data)).resolves.toBeUndefined();
    expect(t.posts).toEqual([]);
    expect(t.session.removed).toEqual([]);
    expect(t.session.items.handoff).toEqual(HANDOFF);
    expect(t.readies()).toBe(0);
  });

  it('an ack with an id of 64 characters clears that handoff, and one of 65 clears nothing', async () => {
    const atLimit = { ...HANDOFF, id: 'i'.repeat(64) };
    const t = setup({ handoff: atLimit });
    await t.fromApp(READY);
    await t.fromApp(ack('i'.repeat(65)));
    expect(t.session.removed).toEqual([]);
    expect(t.session.items.handoff).toEqual(atLimit);
    await t.fromApp(ack(atLimit.id));
    expect(t.session.removed).toEqual(['handoff']);

    // An over-long id never matches anything the shell stored, even one stored under that id.
    const over = setup({ handoff: { ...HANDOFF, id: 'i'.repeat(65) } });
    await over.fromApp(READY);
    await over.fromApp(ack('i'.repeat(65)));
    expect(over.session.removed).toEqual([]);
  });

  it('a valid message of another type from the app changes nothing', async () => {
    const t = setup({ handoff: HANDOFF });
    await t.fromApp(handoffMessage(HANDOFF));
    await t.fromApp({ v: 1, type: 'ratchet/shell-facts', facts: FACTS });
    expect(t.posts).toEqual([]);
    expect(t.session.removed).toEqual([]);
    expect(t.readies()).toBe(0);
  });

  it('a handoff stored before ready waits for it; one stored after goes out at once, with fresh facts', async () => {
    const t = setup();
    t.session.items.handoff = HANDOFF;
    await t.controller.onStorageChanged({ handoff: { newValue: HANDOFF } });
    expect(t.posts).toEqual([]);

    await t.fromApp(READY);
    expect(sent(t)).toEqual([handoffMessage(HANDOFF), factsMessage(1)]);

    const next = { ...HANDOFF, id: 'h-2', text: 'c' };
    t.session.items.handoff = next;
    await t.controller.onStorageChanged({ handoff: { newValue: next, oldValue: HANDOFF } });
    expect(sent(t).slice(2)).toEqual([handoffMessage(next), factsMessage(2)]);
  });

  it.each<{ key: string; changes: SessionChanges }>([
    { key: 'day0Opens', changes: { day0Opens: { newValue: [OPEN] } } },
    { key: 'day0OnOpened', changes: { day0OnOpened: { newValue: 2, oldValue: 1 } } },
    { key: 'day0PanelLoads', changes: { day0PanelLoads: { newValue: 2, oldValue: 1 } } },
  ])(
    'a change to $key alone posts fresh shell facts and no handoff after ready, and nothing before',
    async ({ changes }) => {
      const t = setup({ handoff: HANDOFF });
      await t.controller.onStorageChanged(changes);
      expect(t.posts).toEqual([]);

      await t.fromApp(READY);
      await t.controller.onStorageChanged(changes);
      expect(sent(t).slice(2)).toEqual([factsMessage(2)]);
    },
  );

  it('the removal of an acknowledged handoff posts nothing', async () => {
    const t = setup({ handoff: HANDOFF });
    await t.fromApp(READY);
    await t.controller.onStorageChanged({ handoff: { oldValue: HANDOFF } });
    expect(sent(t)).toEqual([handoffMessage(HANDOFF), factsMessage(1)]);
  });
});

// The chrome APIs collectFacts reads, plus permissions.contains, so a test can change Site access
// while the page stays open and see that collectFacts never asks again.
function fakeFactsApi(
  config: {
    commands?: { name?: string; shortcut?: string }[];
    stored?: Partial<SessionItems>;
  } = {},
) {
  const session = fakeSession(config.stored);
  let hostPermission = true;
  let containsCalls = 0;
  const api = {
    runtime: { id: EXTENSION_ID },
    commands: { getAll: async () => config.commands ?? [] },
    storage: { session: session.storage },
    permissions: {
      async contains() {
        containsCalls += 1;
        return hostPermission;
      },
    },
  };
  return {
    api,
    revokeHostPermission: () => {
      hostPermission = false;
    },
    containsCalls: () => containsCalls,
  };
}

const opens = (count: number) => Array.from({ length: count }, (_, at) => ({ ...OPEN, at }));

describe('createCollectFacts', () => {
  it('returns the extension id, the load-time host permission and time, the shortcut, the last 20 opens and both counts', async () => {
    const { api } = fakeFactsApi({
      commands: [
        { name: '_execute_action', shortcut: 'Alt+R' },
        { name: COMMAND_ID, shortcut: '⇧⌘Y' },
      ],
      stored: { handoff: HANDOFF, day0Opens: opens(25), day0OnOpened: 3, day0PanelLoads: 2 },
    });
    const collect = createCollectFacts(api, {
      panelLoadedAt: NOW,
      hostPermission: Promise.resolve(true),
    });
    const facts = await collect();
    // Exact: the facts carry no ticket text.
    expect(facts).toStrictEqual({
      extensionId: EXTENSION_ID,
      hostPermission: true,
      panelLoadedAt: NOW,
      shortcut: '⇧⌘Y',
      opens: opens(25).slice(5),
      onOpenedCount: 3,
      panelLoads: 2,
    });

    // And the app's side of the bridge accepts them as they are.
    const parent = {};
    const data = { v: 1, type: 'ratchet/shell-facts', facts };
    const received = parse(
      { origin: EXTENSION_ORIGIN, source: parent, data },
      { origin: EXTENSION_ORIGIN, source: parent, types: ['ratchet/shell-facts'] },
    );
    expect(received).toEqual(data);
  });

  it('keeps reporting the host permission and load time measured when the page loaded', async () => {
    const fake = fakeFactsApi();
    const collect = createCollectFacts(fake.api, {
      panelLoadedAt: NOW,
      hostPermission: Promise.resolve(true),
    });
    // Site access switched to "On click" while the page stays open.
    fake.revokeHostPermission();
    await expect(collect()).resolves.toEqual(
      expect.objectContaining({ hostPermission: true, panelLoadedAt: NOW }),
    );
    expect(fake.containsCalls()).toBe(0);
  });

  it.each([
    { what: 'unassigned', commands: [{ name: COMMAND_ID, shortcut: '' }] },
    { what: 'missing', commands: [{ name: '_execute_action', shortcut: 'Alt+R' }] },
  ])(
    'reports an empty shortcut when the command is $what, and no opens or counts before any',
    async ({ commands }) => {
      const { api } = fakeFactsApi({ commands });
      const collect = createCollectFacts(api, {
        panelLoadedAt: NOW,
        hostPermission: Promise.resolve(false),
      });
      await expect(collect()).resolves.toStrictEqual({
        extensionId: EXTENSION_ID,
        hostPermission: false,
        panelLoadedAt: NOW,
        shortcut: '',
        opens: [],
        onOpenedCount: 0,
        panelLoads: 0,
      });
    },
  );
});

// The panel page's watch on the app's ready (D-34, E36, UI-SPEC §15): 45 s with no ready shows the
// note "Ratchet didn't load." with "Try again"; "Try again" hides it, loads the frame again and gives
// the app the whole 45 s once more; a ready, before the timeout or after it, hides the note and stops
// the timer.
// Timers by hand, so a test moves the clock exactly and counts what is waiting.
function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const waiting = new Map<number, { at: number; callback: () => void }>();
  return {
    setTimer(callback: () => void, ms: number): number {
      const id = nextId;
      nextId += 1;
      waiting.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimer(timer: unknown): void {
      waiting.delete(timer as number);
    },
    advance(ms: number): void {
      now += ms;
      for (const [id, timer] of [...waiting]) {
        if (timer.at > now) continue;
        waiting.delete(id);
        timer.callback();
      }
    },
    waiting: () => waiting.size,
  };
}

function watched(timeoutMs = READY_TIMEOUT_MS) {
  const timers = fakeTimers();
  const calls: string[] = [];
  const watch = createReadyWatch({
    timeoutMs,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    show: () => calls.push('show'),
    hide: () => calls.push('hide'),
    reloadFrame: () => calls.push('reload'),
  });
  return { watch, timers, calls };
}

describe('createReadyWatch', () => {
  it('waits 45 s for the app, and no more', () => {
    expect(READY_TIMEOUT_MS).toBe(45_000);
  });

  it('shows the note when 45 s pass with no ready from the app', () => {
    const { timers, calls } = watched();
    timers.advance(44_999);
    expect(calls).toEqual([]);
    timers.advance(1);
    expect(calls).toEqual(['show']);
  });

  it('shows the note once, however long the app stays silent', () => {
    const { timers, calls } = watched();
    timers.advance(600_000);
    expect(calls).toEqual(['show']);
  });

  it('a ready before the timeout hides the note, stops the timer and shows nothing later', () => {
    const { watch, timers, calls } = watched();
    timers.advance(10_000);
    watch.ready();
    expect(calls).toEqual(['hide']);
    expect(timers.waiting()).toBe(0);
    timers.advance(600_000);
    expect(calls).toEqual(['hide']);
  });

  it('a late ready, after the note showed, still hides it', () => {
    const { watch, timers, calls } = watched();
    timers.advance(45_000);
    watch.ready();
    expect(calls).toEqual(['show', 'hide']);
  });

  it('"Try again" hides the note, loads the frame again and restarts the 45 s timer', () => {
    const { watch, timers, calls } = watched();
    timers.advance(45_000);
    watch.retry();
    expect(calls).toEqual(['show', 'hide', 'reload']);
    expect(timers.waiting()).toBe(1);
    timers.advance(44_999);
    expect(calls).toEqual(['show', 'hide', 'reload']);
    timers.advance(1);
    expect(calls).toEqual(['show', 'hide', 'reload', 'show']);
  });

  it('a ready after "Try again" hides the note and stops the restarted timer', () => {
    const { watch, timers, calls } = watched();
    timers.advance(45_000);
    watch.retry();
    timers.advance(20_000);
    watch.ready();
    expect(calls).toEqual(['show', 'hide', 'reload', 'hide']);
    expect(timers.waiting()).toBe(0);
    timers.advance(600_000);
    expect(calls).toEqual(['show', 'hide', 'reload', 'hide']);
  });

  it('keeps one timer: "Try again" replaces it, never doubles it', () => {
    const { watch, timers } = watched();
    expect(timers.waiting()).toBe(1);
    watch.retry();
    watch.retry();
    expect(timers.waiting()).toBe(1);
  });

  it('waits as long as it is told', () => {
    const { timers, calls } = watched(1_000);
    timers.advance(999);
    expect(calls).toEqual([]);
    timers.advance(1);
    expect(calls).toEqual(['show']);
  });
});
