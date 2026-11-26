import {
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  type HandoffMessage,
  HOSTED_ORIGIN,
  type ShellFacts,
} from '@ratchet/bridge';
import { describe, expect, it } from 'vitest';
import {
  announceReady,
  detectSurface,
  type EmbedWindow,
  type ListeningWindow,
  listenToShell,
  type MessageEventLike,
} from './embed.ts';
import { firebaseConfig, PROJECT_NUMBER } from './firebase-config.ts';

// A stand-in for window: top-level or framed, with the ancestor origins Chrome reports and the
// side panel's ?surface=panel hint in its URL, and a parent that records every postMessage.
function fakeWindow(isTop: boolean, ancestorOrigins: readonly string[]) {
  const posts: { message: unknown; targetOrigin: string }[] = [];
  const self = {};
  const location = { ancestorOrigins, search: '?surface=panel' };
  const parent = {
    postMessage(message: unknown, targetOrigin: string) {
      posts.push({ message, targetOrigin });
    },
  };
  const win: EmbedWindow = { self, top: isTop ? self : {}, parent, location };
  return { win, posts };
}

describe('detectSurface', () => {
  it.each([
    { where: 'a top-level tab', isTop: true, ancestors: [], surface: 'tab' },
    {
      where: 'a frame whose parent is the extension',
      isTop: false,
      ancestors: [EXTENSION_ORIGIN],
      surface: 'panel',
    },
    {
      where: 'a frame on another origin',
      isTop: false,
      ancestors: ['http://localhost:8788'],
      surface: 'other',
    },
    { where: 'a frame with no reported ancestors', isTop: false, ancestors: [], surface: 'other' },
    {
      where: 'a frame nested inside the app',
      isTop: false,
      ancestors: [HOSTED_ORIGIN, EXTENSION_ORIGIN],
      surface: 'other',
    },
  ])('$where is $surface', ({ isTop, ancestors, surface }) => {
    expect(detectSurface(isTop, ancestors)).toBe(surface);
  });
});

describe('announceReady', () => {
  it('posts one ratchet/ready to the extension origin from the side panel', () => {
    const { win, posts } = fakeWindow(false, [EXTENSION_ORIGIN]);
    announceReady(win);
    expect(posts).toEqual([
      { message: { v: 1, type: 'ratchet/ready', protocols: [1] }, targetOrigin: EXTENSION_ORIGIN },
    ]);
  });

  it.each([
    { where: 'a top-level tab', isTop: true, ancestors: [] },
    { where: 'a frame on another origin', isTop: false, ancestors: ['http://localhost:8788'] },
    { where: 'a frame with no reported ancestors', isTop: false, ancestors: [] },
  ])('posts nothing from $where, despite ?surface=panel', ({ isTop, ancestors }) => {
    const { win, posts } = fakeWindow(isTop, ancestors);
    announceReady(win);
    expect(posts).toEqual([]);
  });
});

// The fake window, plus the message listeners attached to it and a way to deliver an event.
function listeningWindow(isTop: boolean, ancestorOrigins: readonly string[]) {
  const { win, posts } = fakeWindow(isTop, ancestorOrigins);
  const listeners = new Set<(event: MessageEventLike) => void>();
  const listening: ListeningWindow = {
    ...win,
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };
  const deliver = (event: MessageEventLike) => {
    for (const listener of listeners) listener(event);
  };
  return { win: listening, posts, listeners, deliver };
}

const HANDOFF: HandoffMessage = {
  v: 1,
  type: 'ratchet/handoff',
  id: 'h1',
  text: 'first line\nsecond line',
  at: 1,
  via: 'executeScript',
};

const FACTS: ShellFacts = {
  extensionId: EXTENSION_ID,
  hostPermission: true,
  panelLoadedAt: 1_000,
  shortcut: 'Ctrl+Shift+Y',
  opens: [],
  onOpenedCount: 1,
  panelLoads: 1,
};

describe('listenToShell', () => {
  // A side-panel page listening to the shell, with what it received.
  function panel() {
    const frame = listeningWindow(false, [EXTENSION_ORIGIN]);
    const handoffs: HandoffMessage[] = [];
    const shellFacts: ShellFacts[] = [];
    const stop = listenToShell(frame.win, {
      onHandoff: (handoff) => handoffs.push(handoff),
      onShellFacts: (facts) => shellFacts.push(facts),
    });
    const fromShell = (data: unknown) =>
      frame.deliver({ origin: EXTENSION_ORIGIN, source: frame.win.parent, data });
    return { ...frame, handoffs, shellFacts, stop, fromShell };
  }

  it('delivers a handoff from the extension and its parent window and acks it to EXTENSION_ORIGIN', () => {
    const page = panel();
    page.fromShell(HANDOFF);
    expect(page.handoffs).toEqual([HANDOFF]);
    expect(page.posts).toEqual([
      { message: { v: 1, type: 'ratchet/ack', id: 'h1' }, targetOrigin: EXTENSION_ORIGIN },
    ]);
  });

  it('acks a repeated handoff id again without delivering it twice', () => {
    const page = panel();
    page.fromShell(HANDOFF);
    page.fromShell(HANDOFF);
    expect(page.handoffs).toEqual([HANDOFF]);
    expect(page.posts).toHaveLength(2);
  });

  it('passes valid shell facts on', () => {
    const page = panel();
    page.fromShell({ v: 1, type: 'ratchet/shell-facts', facts: FACTS });
    expect(page.shellFacts).toEqual([FACTS]);
  });

  it.each([
    { where: 'another window on the extension origin', origin: EXTENSION_ORIGIN, parent: false },
    { where: 'the hosted origin', origin: HOSTED_ORIGIN, parent: true },
    { where: 'a look-alike origin', origin: `${HOSTED_ORIGIN}.evil.example`, parent: true },
    // EXT-03: only the exact extension origin passes, so a host that only starts with it, or ends
    // it with a slash, is refused just as the hosted origin's look-alike is.
    {
      where: 'a look-alike of the extension origin',
      origin: `${EXTENSION_ORIGIN}.evil.example`,
      parent: true,
    },
    {
      where: 'the extension origin with a trailing slash',
      origin: `${EXTENSION_ORIGIN}/`,
      parent: true,
    },
  ])('ignores a handoff and shell facts from $where', ({ origin, parent }) => {
    const page = panel();
    const source = parent ? page.win.parent : {};
    page.deliver({ origin, source, data: HANDOFF });
    page.deliver({ origin, source, data: { v: 1, type: 'ratchet/shell-facts', facts: FACTS } });
    expect(page.handoffs).toEqual([]);
    expect(page.shellFacts).toEqual([]);
    expect(page.posts).toEqual([]);
  });

  it('ignores the other message types, even from the shell', () => {
    const page = panel();
    page.fromShell({ v: 1, type: 'ratchet/ack', id: 'h1' });
    page.fromShell({ v: 1, type: 'ratchet/ready', protocols: [1] });
    expect(page.handoffs).toEqual([]);
    expect(page.shellFacts).toEqual([]);
    expect(page.posts).toEqual([]);
  });

  // EXT-03: a message with no data, a value that is not an object, or a missing or wrong v or type is
  // ignored by the listener: nothing thrown, nothing delivered, and no reply to the shell.
  it.each<[string, unknown]>([
    ['no data at all', undefined],
    ['null', null],
    ['a string', 'ratchet/handoff'],
    ['a number', 1],
    ['an array', [HANDOFF]],
    ['an empty object', {}],
    ['a handoff with no v', { ...HANDOFF, v: undefined }],
    ['a handoff with a v that is text', { ...HANDOFF, v: '1' }],
    ['a handoff of protocol version 2', { ...HANDOFF, v: 2 }],
    ['a message with no type', { v: 1, id: 'h1', text: 'x', at: 1, via: 'executeScript' }],
    ['a message whose type is not text', { ...HANDOFF, type: 7 }],
    ['a handoff with no id', { ...HANDOFF, id: undefined }],
  ])('ignores %s, with no throw and no reply', (_case, data) => {
    const page = panel();
    expect(() => page.fromShell(data)).not.toThrow();
    expect(page.handoffs).toEqual([]);
    expect(page.shellFacts).toEqual([]);
    expect(page.posts).toEqual([]);
  });

  // The bridge's size bounds reach the listener: a handoff of exactly 20,000 characters and an id of
  // 64 is delivered and acknowledged, and one more of either is ignored with no ack.
  it('delivers and acks a handoff at the size limits, and ignores one more of either', () => {
    const page = panel();
    const atLimits = { ...HANDOFF, id: 'i'.repeat(64), text: 't'.repeat(20_000) };
    page.fromShell(atLimits);
    expect(page.handoffs).toEqual([atLimits]);
    expect(page.posts).toEqual([
      { message: { v: 1, type: 'ratchet/ack', id: atLimits.id }, targetOrigin: EXTENSION_ORIGIN },
    ]);

    page.fromShell({ ...atLimits, id: 'j'.repeat(64), text: 't'.repeat(20_001) });
    page.fromShell({ ...atLimits, id: 'k'.repeat(65) });
    expect(page.handoffs).toEqual([atLimits]);
    expect(page.posts).toHaveLength(1);
  });

  it('delivers the selection’s line breaks, CRLF, CR and LF, exactly as sent', () => {
    const page = panel();
    const text = 'a\r\nb\rc\nd\n\n  e\t';
    page.fromShell({ ...HANDOFF, id: 'lines', text });
    expect(page.handoffs.map((handoff) => handoff.text)).toEqual([text]);
  });

  it.each([
    { where: 'a top-level tab', isTop: true, ancestors: [] },
    { where: 'a frame on another origin', isTop: false, ancestors: ['http://localhost:8788'] },
  ])('attaches nothing in $where, despite ?surface=panel', ({ isTop, ancestors }) => {
    const frame = listeningWindow(isTop, ancestors);
    listenToShell(frame.win, { onHandoff: () => undefined, onShellFacts: () => undefined });
    expect(frame.listeners.size).toBe(0);
  });

  it('stops listening when unsubscribed', () => {
    const page = panel();
    page.stop();
    page.fromShell(HANDOFF);
    expect(page.handoffs).toEqual([]);
    expect(page.listeners.size).toBe(0);
  });
});

describe('public Firebase web config', () => {
  it('signs in through the hosted origin, ratchet-hybrid-ai.web.app', () => {
    expect(firebaseConfig.authDomain).toBe('ratchet-hybrid-ai.web.app');
  });

  it('names project number 591120156735', () => {
    expect(PROJECT_NUMBER).toBe('591120156735');
  });
});
