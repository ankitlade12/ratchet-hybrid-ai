import { signal } from '@preact/signals';
import {
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  type HandoffMessage,
  HOSTED_ORIGIN,
  type ShellFacts,
} from '@ratchet/bridge';
import { describe, expect, test, vi } from 'vitest';
import type { ListeningWindow, MessageEventLike } from '../platform/embed.ts';
import type { WorkspaceView } from '../workspace/view-model.ts';
import {
  runningShellBridge,
  type ShellBridgeRuntime,
  startShellBridge,
  type WorkspaceWindow,
} from './shell-bridge.ts';

// A stand-in for window (the embed.test.ts pattern): top-level or framed by the extension, with
// its message listeners, a parent that records every postMessage, and the route it shows, which a
// pushState moves and whose popstate events it records.
function fakeWindow(
  isTop: boolean,
  ancestorOrigins: readonly string[],
  route = '/app?surface=panel',
) {
  const posts: { message: unknown; targetOrigin: string }[] = [];
  const listeners = new Set<(event: MessageEventLike) => void>();
  const pushed: string[] = [];
  const popped: string[] = [];
  const self = {};
  const parent = {
    postMessage(message: unknown, targetOrigin: string) {
      posts.push({ message, targetOrigin });
    },
  };
  const at = new URL(route, 'https://ratchet.example');
  const location = { ancestorOrigins, pathname: at.pathname, search: at.search };
  const win: ListeningWindow & WorkspaceWindow = {
    self,
    top: isTop ? self : {},
    parent,
    location,
    history: {
      pushState(_data, _unused, url) {
        const next = new URL(String(url), 'https://ratchet.example');
        pushed.push(String(url));
        location.pathname = next.pathname;
        location.search = next.search;
      },
    },
    dispatchEvent(event) {
      popped.push(`${event.type} ${location.pathname}${location.search}`);
      return true;
    },
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };
  const fromShell = (data: unknown) => {
    for (const listener of listeners) listener({ origin: EXTENSION_ORIGIN, source: parent, data });
  };
  return { win, posts, listeners, fromShell, pushed, popped };
}

const panelWindow = () => fakeWindow(false, [EXTENSION_ORIGIN]);

function handoff(id: string, text: string): HandoffMessage {
  return { v: 1, type: 'ratchet/handoff', id, text, at: 1, via: 'executeScript' };
}

const FACTS: ShellFacts = {
  extensionId: EXTENSION_ID,
  hostPermission: true,
  panelLoadedAt: 1_000,
  shortcut: 'Ctrl+Shift+Y',
  opens: [],
  onOpenedCount: 1,
  panelLoads: 1,
};

// The runtime surface the bridge uses: the current view and startTicket, which makes the new
// ticket current as the real runtime does.
function fakeRuntime(current: Partial<WorkspaceView> | null = null) {
  const view = signal<WorkspaceView | null>(current as WorkspaceView | null);
  const startTicket = vi.fn(async (input: Parameters<ShellBridgeRuntime['startTicket']>[0]) => {
    view.value = { ticketId: 'new', source: input.source } as WorkspaceView;
    return 'new';
  });
  const runtime: ShellBridgeRuntime = { view, startTicket };
  return { runtime, startTicket, view };
}

const acks = (posts: { message: unknown }[]) =>
  posts.filter((post) => (post.message as { type: string }).type === 'ratchet/ack');

describe('the side panel handoff (W17, WORK-01)', () => {
  test('a handoff becomes a new ticket with the text exactly as sent, from a page, triaged at once', () => {
    const page = panelWindow();
    const { runtime, startTicket } = fakeRuntime();
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false });
    const text = 'Order late\n\n  Hi,\tmy order NWO-1 is late.\nThanks  \n';
    page.fromShell(handoff('h1', text));
    expect(startTicket).toHaveBeenCalledTimes(1);
    expect(startTicket).toHaveBeenCalledWith({
      text,
      source: { kind: 'handoff', id: 'h1' },
      localOnly: false,
    });
    expect(acks(page.posts)).toHaveLength(1);
  });

  test('the new ticket takes Local only from the one workspace function', () => {
    const page = panelWindow();
    const { runtime, startTicket } = fakeRuntime();
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => true });
    page.fromShell(handoff('h1', 'Order late'));
    expect(startTicket).toHaveBeenCalledWith(expect.objectContaining({ localOnly: true }));
  });

  test('the same handoff again creates nothing, and is acknowledged again', () => {
    const page = panelWindow();
    const { runtime, startTicket } = fakeRuntime();
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false });
    page.fromShell(handoff('h1', 'Order late'));
    page.fromShell(handoff('h1', 'Order late'));
    expect(startTicket).toHaveBeenCalledTimes(1);
    expect(acks(page.posts)).toHaveLength(2);
  });

  test('a handoff whose id is the current ticket’s creates nothing (a reopened panel)', () => {
    const page = panelWindow();
    const { runtime, startTicket } = fakeRuntime({
      ticketId: 'T1',
      source: { kind: 'handoff', id: 'h1' },
    });
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false });
    page.fromShell(handoff('h1', 'Order late'));
    expect(startTicket).not.toHaveBeenCalled();
    expect(acks(page.posts)).toHaveLength(1);
  });

  test('an empty or whitespace-only handoff creates nothing and says the page sent no text', () => {
    const page = panelWindow();
    const { runtime, startTicket } = fakeRuntime();
    const onEmpty = vi.fn();
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false, onEmpty });
    page.fromShell(handoff('h1', ''));
    page.fromShell(handoff('h2', ' \n\t \n'));
    expect(startTicket).not.toHaveBeenCalled();
    expect(onEmpty).toHaveBeenCalledTimes(2);
    expect(acks(page.posts)).toHaveLength(2);
  });

  test('a handoff that replaces a current ticket says so; one into an empty Workspace does not', () => {
    const page = panelWindow();
    const { runtime } = fakeRuntime();
    const onTicket = vi.fn();
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false, onTicket });
    page.fromShell(handoff('h1', 'First ticket'));
    page.fromShell(handoff('h2', 'Second ticket'));
    expect(onTicket.mock.calls).toEqual([[false], [true]]);
  });

  // preact-iso keeps the panel's one document for Settings too, where the bridge still listens: a
  // handoff is the agent's own gesture on the page, so the Workspace comes forward to show its
  // ticket, or its empty-handoff notice, with the panel's hint kept (code review B WR-11).
  test('a handoff or an empty one that arrives on Settings brings the Workspace forward', () => {
    for (const text of ['Order late', '  ']) {
      const page = fakeWindow(false, [EXTENSION_ORIGIN], '/app/settings?surface=panel');
      startShellBridge(page.win, fakeRuntime().runtime, { newTicketLocalOnly: () => false });
      page.fromShell(handoff('h1', text));
      expect(page.pushed).toEqual(['/app?surface=panel']);
      expect(page.popped).toEqual(['popstate /app?surface=panel']);
    }
  });

  test('on the Workspace a handoff stays where it is', () => {
    const page = panelWindow();
    startShellBridge(page.win, fakeRuntime().runtime, { newTicketLocalOnly: () => false });
    page.fromShell(handoff('h1', 'Order late'));
    expect(page.pushed).toEqual([]);
    expect(page.popped).toEqual([]);
  });

  test('the shell’s shortcut is kept for the panel’s hint line', () => {
    const page = panelWindow();
    const bridge = startShellBridge(page.win, fakeRuntime().runtime, {
      newTicketLocalOnly: () => false,
    });
    expect(bridge.shortcut.value).toBeNull();
    page.fromShell({ v: 1, type: 'ratchet/shell-facts', facts: FACTS });
    expect(bridge.shortcut.value).toBe('Ctrl+Shift+Y');
  });

  // D-32: the shell's own measure of Chrome's site access, kept beside the shortcut for the
  // withheld-access notice. Bridge protocol version 1 is unchanged: the fact was always in the
  // shell facts.
  describe('the shell’s site access (D-32)', () => {
    const facts = (hostPermission: boolean) => ({
      v: 1,
      type: 'ratchet/shell-facts',
      facts: { ...FACTS, hostPermission },
    });
    const start = (page: ReturnType<typeof fakeWindow>) =>
      startShellBridge(page.win, fakeRuntime().runtime, { newTicketLocalOnly: () => false });

    test('is null until the shell’s facts arrive, then reads what they say', () => {
      const page = panelWindow();
      const bridge = start(page);
      expect(bridge.hostPermission.value).toBeNull();
      page.fromShell(facts(false));
      expect(bridge.hostPermission.value).toBe(false);
      page.fromShell(facts(true));
      expect(bridge.hostPermission.value).toBe(true);
    });

    test('a facts message from another origin, or from another window, leaves it null', () => {
      const page = panelWindow();
      const bridge = start(page);
      const message = facts(false);
      for (const listener of page.listeners) {
        listener({ origin: HOSTED_ORIGIN, source: page.win.parent, data: message });
        listener({
          origin: `${EXTENSION_ORIGIN}.evil.example`,
          source: page.win.parent,
          data: message,
        });
        listener({ origin: EXTENSION_ORIGIN, source: {}, data: message });
      }
      expect(bridge.hostPermission.value).toBeNull();
      expect(bridge.shortcut.value).toBeNull();
    });

    test('facts the bridge refuses leave it null: a hostPermission that is not a boolean', () => {
      const page = panelWindow();
      const bridge = start(page);
      page.fromShell({ ...facts(false), facts: { ...FACTS, hostPermission: 'false' } });
      expect(bridge.hostPermission.value).toBeNull();
    });

    test.each([
      { where: 'a top-level tab', isTop: true, ancestors: [] },
      { where: 'a frame on another origin', isTop: false, ancestors: ['http://localhost:8788'] },
    ])('stays null in $where, which has no shell to ask', ({ isTop, ancestors }) => {
      const page = fakeWindow(isTop, ancestors);
      const bridge = start(page);
      page.fromShell(facts(false));
      expect(bridge.hostPermission.value).toBeNull();
    });

    test('Settings reads the bridge the Workspace started, and finds none in a tab', () => {
      const page = panelWindow();
      expect(runningShellBridge(page.win)).toBeNull();
      const bridge = start(page);
      expect(runningShellBridge(page.win)).toBe(bridge);
      page.fromShell(facts(false));
      expect(runningShellBridge(page.win)?.hostPermission.value).toBe(false);
      bridge.stop();
      expect(runningShellBridge(page.win)).toBeNull();

      const tab = fakeWindow(true, []);
      start(tab);
      expect(runningShellBridge(tab.win)).toBeNull();
    });
  });

  test('in the side panel it listens, then says it is ready, once however often it starts', () => {
    const page = panelWindow();
    const { runtime } = fakeRuntime();
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false });
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false });
    expect(page.listeners.size).toBe(1);
    expect(page.posts).toEqual([
      { message: { v: 1, type: 'ratchet/ready', protocols: [1] }, targetOrigin: EXTENSION_ORIGIN },
    ]);
  });

  test.each([
    { where: 'a top-level tab', isTop: true, ancestors: [] },
    { where: 'a frame on another origin', isTop: false, ancestors: ['http://localhost:8788'] },
  ])('in $where it starts nothing', ({ isTop, ancestors }) => {
    const page = fakeWindow(isTop, ancestors);
    const { runtime, startTicket } = fakeRuntime();
    startShellBridge(page.win, runtime, { newTicketLocalOnly: () => false });
    page.fromShell(handoff('h1', 'Order late'));
    expect(page.listeners.size).toBe(0);
    expect(page.posts).toEqual([]);
    expect(startTicket).not.toHaveBeenCalled();
  });
});
