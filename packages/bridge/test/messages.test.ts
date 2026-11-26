import { describe, expect, it, vi } from 'vitest';
import {
  type AllowedOrigin,
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  type HandoffMessage,
  HOSTED_MATCH_PATTERN,
  HOSTED_ORIGIN,
  isAllowedOrigin,
  MAX_HANDOFF_TEXT,
  MAX_ID_LENGTH,
  type OpenOutcome,
  parse,
  post,
  type ShellFactsMessage,
} from '../src/index.ts';

// Stand-ins for the window on the other side: the app sees the panel page as window.parent, and
// the panel page sees the app as its iframe's contentWindow. parse compares them by identity.
const panelWindow = {};
const appFrameWindow = {};

const unchecked = (origin: string) => origin as AllowedOrigin;

const handoff: HandoffMessage = {
  v: 1,
  type: 'ratchet/handoff',
  id: 'h-1',
  text: 'Order 1234 never arrived.\nPlease refund it.',
  at: 1_763_000_000_000,
  via: 'executeScript',
};

const open: OpenOutcome = {
  trigger: 'menu',
  ok: true,
  error: null,
  at: 1_763_000_000_100,
  hostPermission: true,
  via: 'executeScript',
  lines: 2,
};

const shellFacts: ShellFactsMessage = {
  v: 1,
  type: 'ratchet/shell-facts',
  facts: {
    extensionId: EXTENSION_ID,
    hostPermission: true,
    panelLoadedAt: 1_763_000_000_050,
    shortcut: '⇧⌘K',
    opens: [
      open,
      {
        trigger: 'command',
        ok: false,
        error: 'Error',
        at: 1_763_000_000_200,
        hostPermission: false,
        via: 'selectionText',
        lines: 0,
      },
    ],
    onOpenedCount: 2,
    panelLoads: 1,
  },
};

// The app's side of the bridge: it takes handoffs and shell facts from the panel page only.
function fromShell(data: unknown, event: { origin?: string; source?: unknown } = {}) {
  return parse(
    { origin: event.origin ?? EXTENSION_ORIGIN, source: event.source ?? panelWindow, data },
    {
      origin: EXTENSION_ORIGIN,
      source: panelWindow,
      types: ['ratchet/handoff', 'ratchet/shell-facts'],
    },
  );
}

// The panel page's side: it takes ready and ack messages from the hosted app's frame only.
function fromApp(data: unknown, event: { origin?: string; source?: unknown } = {}) {
  return parse(
    { origin: event.origin ?? HOSTED_ORIGIN, source: event.source ?? appFrameWindow, data },
    { origin: HOSTED_ORIGIN, source: appFrameWindow, types: ['ratchet/ready', 'ratchet/ack'] },
  );
}

function withFacts(patch: Record<string, unknown>) {
  return { ...shellFacts, facts: { ...shellFacts.facts, ...patch } };
}

function withOpen(patch: Record<string, unknown>) {
  return withFacts({ opens: [{ ...open, ...patch }] });
}

describe('pinned origins', () => {
  it('EXTENSION_ID is 32 characters from a to p', () => {
    expect(EXTENSION_ID).toMatch(/^[a-p]{32}$/);
  });

  it('EXTENSION_ORIGIN is the chrome-extension origin of EXTENSION_ID', () => {
    expect(EXTENSION_ORIGIN).toBe(`chrome-extension://${EXTENSION_ID}`);
  });

  it('HOSTED_ORIGIN is the hosted app origin', () => {
    expect(HOSTED_ORIGIN).toBe('https://ratchet-hybrid-ai.web.app');
  });

  it('HOSTED_MATCH_PATTERN covers every path under HOSTED_ORIGIN', () => {
    expect(HOSTED_MATCH_PATTERN).toBe(`${HOSTED_ORIGIN}/*`);
  });
});

describe('parse: handoffs the app receives from the panel page', () => {
  it('returns a valid handoff from the extension origin and the panel window', () => {
    expect(fromShell(handoff)).toEqual(handoff);
  });

  it('accepts a handoff at the id and text size limits', () => {
    const atLimits = { ...handoff, id: 'i'.repeat(64), text: 't'.repeat(20_000) };
    expect(fromShell(atLimits)).toEqual(atLimits);
  });

  it('returns null for the same handoff from any other origin', () => {
    const others = [
      HOSTED_ORIGIN,
      'https://evil.example',
      `chrome-extension://${'a'.repeat(32)}`,
      'null',
    ];
    for (const origin of others) {
      expect(fromShell(handoff, { origin })).toBeNull();
    }
  });

  it('returns null for the same handoff from a different source window', () => {
    expect(fromShell(handoff, { source: {} })).toBeNull();
  });

  it('returns null for a valid message whose type the receiver does not expect', () => {
    expect(fromShell({ v: 1, type: 'ratchet/ack', id: 'h-1' })).toBeNull();
  });

  it.each([
    ['protocol version 2', { ...handoff, v: 2 }],
    ['an unknown type', { ...handoff, type: 'ratchet/unknown' }],
    [
      'no id',
      { v: 1, type: 'ratchet/handoff', text: handoff.text, at: handoff.at, via: 'executeScript' },
    ],
    ['an empty id', { ...handoff, id: '' }],
    ['an id over 64 characters', { ...handoff, id: 'i'.repeat(65) }],
    ['text over 20 000 characters', { ...handoff, text: 't'.repeat(20_001) }],
    ['a non-finite at', { ...handoff, at: Number.POSITIVE_INFINITY }],
    ['an unknown via', { ...handoff, via: 'clipboard' }],
  ])('returns null for a handoff with %s', (_case, data) => {
    expect(fromShell(data)).toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', 'ratchet/handoff'],
    ['a number', 1],
    ['an array', [handoff]],
  ])('returns null for %s as data', (_case, data) => {
    expect(fromShell(data)).toBeNull();
  });
});

describe('parse: shell facts the app receives from the panel page', () => {
  it('returns valid shell facts from the extension origin and the panel window', () => {
    expect(fromShell(shellFacts)).toEqual(shellFacts);
  });

  it('accepts shell facts with 20 opens', () => {
    const twenty = withFacts({ opens: Array.from({ length: 20 }, () => open) });
    expect(fromShell(twenty)).toEqual(twenty);
  });

  it('accepts the line count of a maximum-length selection of line breaks', () => {
    const facts = withOpen({ lines: '\n'.repeat(20_000).split('\n').length });
    expect(fromShell(facts)).toEqual(facts);
  });

  it.each([
    ['an extensionId one character short', { extensionId: EXTENSION_ID.slice(1) }],
    ['an extensionId outside a to p', { extensionId: 'q'.repeat(32) }],
    ['an uppercase extensionId', { extensionId: EXTENSION_ID.toUpperCase() }],
    ['more than 20 opens', { opens: Array.from({ length: 21 }, () => open) }],
    ['no panelLoadedAt', { panelLoadedAt: undefined }],
    ['a non-finite panelLoadedAt', { panelLoadedAt: Number.NaN }],
    ['a non-boolean hostPermission', { hostPermission: 'true' }],
    ['a shortcut over 32 characters', { shortcut: 'k'.repeat(33) }],
    ['a negative counter', { panelLoads: -1 }],
    ['a fractional counter', { onOpenedCount: 0.5 }],
    ['opens that are not an array', { opens: open }],
  ])('returns null for shell facts with %s', (_case, patch) => {
    expect(fromShell(withFacts(patch))).toBeNull();
  });

  it('returns null for a shell-facts message without a facts object', () => {
    expect(fromShell({ v: 1, type: 'ratchet/shell-facts' })).toBeNull();
  });

  it.each([
    ['a non-boolean ok', { ok: 1 }],
    ['a non-finite at', { at: Number.NaN }],
    ['a non-boolean hostPermission', { hostPermission: 'yes' }],
    ['an unknown via', { via: 'clipboard' }],
    ['a negative line count', { lines: -1 }],
    ['a fractional line count', { lines: 1.5 }],
    ['a line count over 20 001', { lines: 20_002 }],
    ['an unknown trigger', { trigger: 'toolbar' }],
    ['an error over 64 characters', { error: 'e'.repeat(65) }],
  ])('returns null for an open with %s', (_case, patch) => {
    expect(fromShell(withOpen(patch))).toBeNull();
  });
});

describe('parse: messages the panel page receives from the app', () => {
  it('returns ready and ack messages from the hosted origin and the frame window', () => {
    const ready = { v: 1, type: 'ratchet/ready', protocols: [1] };
    const ack = { v: 1, type: 'ratchet/ack', id: 'h-1' };
    expect(fromApp(ready)).toEqual(ready);
    expect(fromApp(ack)).toEqual(ack);
  });

  it('returns null for a ready message whose protocols are not all integers', () => {
    expect(fromApp({ v: 1, type: 'ratchet/ready', protocols: [1, 1.5] })).toBeNull();
  });

  it.each([
    ['a ready message without protocols', { v: 1, type: 'ratchet/ready' }],
    ['an ack without an id', { v: 1, type: 'ratchet/ack' }],
  ])('returns null for %s', (_case, data) => {
    expect(fromApp(data)).toBeNull();
  });

  it('returns null when the expected origin is not an allowed origin', () => {
    const evil = 'https://evil.example';
    const ack = { v: 1, type: 'ratchet/ack', id: 'h-1' };
    const accepted = parse(
      { origin: evil, source: appFrameWindow, data: ack },
      { origin: unchecked(evil), source: appFrameWindow, types: ['ratchet/ack'] },
    );
    expect(accepted).toBeNull();
  });
});

// EXT-03 (T-05-09): the expected origin and the source window must match exactly. A host that only
// starts with the real origin, another port or scheme, or a trailing slash is a different origin, and
// a message that is not a bridge message at all is ignored without a throw, whichever way it flows.
const LOOK_ALIKE_APP_ORIGINS = [
  `${HOSTED_ORIGIN}.evil.example`,
  `${HOSTED_ORIGIN}:8443`,
  `${HOSTED_ORIGIN}/`,
  'http://ratchet-hybrid-ai.web.app',
  'https://evil-ratchet-hybrid-ai.web.app',
  'https://ratchet-hybrid-ai.web.app@evil.example',
  HOSTED_ORIGIN.toUpperCase(),
];
const LOOK_ALIKE_EXTENSION_ORIGINS = [
  `${EXTENSION_ORIGIN}.evil.example`,
  `${EXTENSION_ORIGIN}/`,
  `${EXTENSION_ORIGIN}x`,
  `chrome-extension://${'a'.repeat(32)}`,
  `chrome://${EXTENSION_ID}`,
];

describe('parse: look-alike origins, both ways (EXT-03)', () => {
  it.each(LOOK_ALIKE_EXTENSION_ORIGINS)(
    'the app refuses a handoff and shell facts from the look-alike %s',
    (origin) => {
      expect(fromShell(handoff, { origin })).toBeNull();
      expect(fromShell(shellFacts, { origin })).toBeNull();
    },
  );

  it.each(LOOK_ALIKE_APP_ORIGINS)(
    'the panel page refuses ready and ack from the look-alike %s',
    (origin) => {
      expect(fromApp({ v: 1, type: 'ratchet/ready', protocols: [1] }, { origin })).toBeNull();
      expect(fromApp({ v: 1, type: 'ratchet/ack', id: 'h-1' }, { origin })).toBeNull();
    },
  );

  it('a look-alike is no better as the origin a caller expects', () => {
    const ack = { v: 1, type: 'ratchet/ack', id: 'h-1' };
    for (const look of [...LOOK_ALIKE_APP_ORIGINS, ...LOOK_ALIKE_EXTENSION_ORIGINS]) {
      const accepted = parse(
        { origin: look, source: appFrameWindow, data: ack },
        { origin: unchecked(look), source: appFrameWindow, types: ['ratchet/ack'] },
      );
      expect(accepted).toBeNull();
    }
  });

  it('only the exact origin and the exact window pass, in both directions', () => {
    expect(fromShell(handoff)).toEqual(handoff);
    expect(fromApp({ v: 1, type: 'ratchet/ack', id: 'h-1' })).toEqual({
      v: 1,
      type: 'ratchet/ack',
      id: 'h-1',
    });
    expect(fromApp({ v: 1, type: 'ratchet/ack', id: 'h-1' }, { source: {} })).toBeNull();
    expect(fromShell(handoff, { source: appFrameWindow })).toBeNull();
  });
});

// What is not a bridge message: no data, a value that is not an object, or a missing or wrong v or
// type. Each parses to null with no throw, in both directions' parsers.
const NOT_A_MESSAGE: [string, unknown][] = [
  ['no data at all', undefined],
  ['null', null],
  ['true', true],
  ['a string', 'ratchet/ready'],
  ['a number', 7],
  ['an empty array', []],
  ['an empty object', {}],
];
const WRONG_ENVELOPE = (message: Record<string, unknown>): [string, unknown][] => {
  const { v: _v, ...noV } = message;
  const { type: _type, ...noType } = message;
  return [
    ['a message with no v', noV],
    ['a message with no type', noType],
    ['a v that is text', { ...message, v: '1' }],
    ['a v of 0', { ...message, v: 0 }],
    ['a v of 2', { ...message, v: 2 }],
    ['a type that is not text', { ...message, type: 1 }],
    ['a type in the wrong case', { ...message, type: String(message.type).toUpperCase() }],
    ['a type of another version', { ...message, type: `${message.type}/v2` }],
  ];
};

describe('parse: what is not a bridge message, both ways (EXT-03)', () => {
  const ready = { v: 1, type: 'ratchet/ready', protocols: [1] };
  const ack = { v: 1, type: 'ratchet/ack', id: 'h-1' };

  it.each([...NOT_A_MESSAGE, ...WRONG_ENVELOPE(handoff), ...WRONG_ENVELOPE(shellFacts)])(
    'the app ignores %s',
    (_case, data) => {
      expect(() => fromShell(data)).not.toThrow();
      expect(fromShell(data)).toBeNull();
    },
  );

  it.each([...NOT_A_MESSAGE, ...WRONG_ENVELOPE(ready), ...WRONG_ENVELOPE(ack)])(
    'the panel page ignores %s',
    (_case, data) => {
      expect(() => fromApp(data)).not.toThrow();
      expect(fromApp(data)).toBeNull();
    },
  );
});

// MAX_HANDOFF_TEXT counts UTF-16 code units, the unit String.length and slice use, so the cap the
// shell applies and the limit the app enforces are one number even for text made of emoji.
describe('the size limits, both ways (EXT-02, EXT-03)', () => {
  it('accepts exactly 20,000 UTF-16 code units of text and refuses one more', () => {
    const atLimit = '😀'.repeat(10_000);
    expect(atLimit).toHaveLength(20_000);
    expect(fromShell({ ...handoff, text: atLimit })).toEqual({ ...handoff, text: atLimit });
    expect(fromShell({ ...handoff, text: `${atLimit}x` })).toBeNull();
    expect(fromShell({ ...handoff, text: 'x'.repeat(20_000) })).not.toBeNull();
    expect(fromShell({ ...handoff, text: 'x'.repeat(20_001) })).toBeNull();
  });

  it('keeps every line break exactly as the page sent it, within the limit', () => {
    const text = 'a\r\nb\rc\nd\n\n  e\t';
    expect(fromShell({ ...handoff, text })).toEqual({ ...handoff, text });
    expect(MAX_HANDOFF_TEXT).toBe(20_000);
    expect(MAX_ID_LENGTH).toBe(64);
  });

  it('accepts an id of 64 characters in both directions and refuses one more or none', () => {
    const id = 'i'.repeat(64);
    expect(fromShell({ ...handoff, id })).toEqual({ ...handoff, id });
    expect(fromApp({ v: 1, type: 'ratchet/ack', id })).toEqual({ v: 1, type: 'ratchet/ack', id });
    for (const bad of ['i'.repeat(65), '']) {
      expect(fromShell({ ...handoff, id: bad })).toBeNull();
      expect(fromApp({ v: 1, type: 'ratchet/ack', id: bad })).toBeNull();
    }
  });
});

describe('isAllowedOrigin', () => {
  it('accepts only the hosted origin and the extension origin', () => {
    expect(isAllowedOrigin(HOSTED_ORIGIN)).toBe(true);
    expect(isAllowedOrigin(EXTENSION_ORIGIN)).toBe(true);
    const others = [
      '*',
      'null',
      '',
      'https://evil.example',
      `${HOSTED_ORIGIN}/`,
      'http://ratchet-hybrid-ai.web.app',
      HOSTED_MATCH_PATTERN,
      `${HOSTED_ORIGIN}.evil.example`,
      `${EXTENSION_ORIGIN}.evil.example`,
    ];
    for (const origin of others) {
      expect(isAllowedOrigin(origin)).toBe(false);
    }
  });
});

describe('post', () => {
  it('posts to exactly the hosted origin or the extension origin', () => {
    const target = { postMessage: vi.fn() };
    post(target, handoff, HOSTED_ORIGIN);
    post(target, handoff, EXTENSION_ORIGIN);
    expect(target.postMessage.mock.calls).toEqual([
      [handoff, HOSTED_ORIGIN],
      [handoff, EXTENSION_ORIGIN],
    ]);
  });

  it("throws for '*' and never calls postMessage", () => {
    const target = { postMessage: vi.fn() };
    expect(() => post(target, handoff, unchecked('*'))).toThrow('bridge: targetOrigin not allowed');
    expect(target.postMessage).not.toHaveBeenCalled();
  });

  it('throws for any other origin and never calls postMessage', () => {
    const target = { postMessage: vi.fn() };
    for (const origin of ['https://evil.example', `${HOSTED_ORIGIN}/`, HOSTED_MATCH_PATTERN, '']) {
      expect(() => post(target, handoff, unchecked(origin))).toThrow(
        'bridge: targetOrigin not allowed',
      );
    }
    expect(target.postMessage).not.toHaveBeenCalled();
  });
});
