import {
  EXTENSION_ORIGIN,
  type HandoffMessage,
  PROTOCOL_VERSION,
  parse,
  post,
  type ShellFacts,
} from '@ratchet/bridge';

// Where the app is running: a normal tab, the pinned extension's side panel, or some other frame.
export type Surface = 'tab' | 'panel' | 'other';

// The parts of window the surface and the announcement read; a test passes a stand-in.
export type EmbedWindow = {
  self: unknown;
  top: unknown;
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  location: { ancestorOrigins?: ArrayLike<string> };
};

// The surface comes only from the frame tree the browser reports, never from the URL: the panel
// loads ?surface=panel, but any page could frame that URL, so the hint is layout-only (ARCH §7).
// Only the immediate parent counts, because that is the window the app posts to.
export function detectSurface(isTop: boolean, ancestorOrigins: ArrayLike<string>): Surface {
  if (isTop) return 'tab';
  return ancestorOrigins[0] === EXTENSION_ORIGIN ? 'panel' : 'other';
}

export function surfaceOf(win: EmbedWindow): Surface {
  // ancestorOrigins is Chromium-only; without it no frame counts as the panel.
  return detectSurface(win.self === win.top, win.location.ancestorOrigins ?? []);
}

// Tells the side panel that the app has booted. Nothing is posted outside the panel, and the
// bridge refuses any target but the pinned origins (C-02).
export function announceReady(win: EmbedWindow): void {
  if (surfaceOf(win) !== 'panel') return;
  post(
    win.parent,
    { v: PROTOCOL_VERSION, type: 'ratchet/ready', protocols: [PROTOCOL_VERSION] },
    EXTENSION_ORIGIN,
  );
}

export type MessageEventLike = { origin: string; source: unknown; data: unknown };

// A window the shell listener attaches to; a test passes a stand-in.
export type ListeningWindow = EmbedWindow & {
  addEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
};

export type ShellHandlers = {
  onHandoff(handoff: HandoffMessage): void;
  onShellFacts(facts: ShellFacts): void;
};

const SHELL_TYPES = ['ratchet/handoff', 'ratchet/shell-facts'] as const;

// Receives the shell's handoffs and Day-0 facts, in the side panel only. It accepts only what the
// bridge parses from EXTENSION_ORIGIN and the parent window, of the two shell types (C-03). The
// shell may send a handoff again until it sees the ack, so each id is delivered once and
// acknowledged every time it arrives, only to EXTENSION_ORIGIN (C-02). Returns the unsubscribe.
export function listenToShell(win: ListeningWindow, handlers: ShellHandlers): () => void {
  if (surfaceOf(win) !== 'panel') return () => undefined;
  const delivered = new Set<string>();
  const onMessage = (event: MessageEventLike) => {
    const message = parse(event, {
      origin: EXTENSION_ORIGIN,
      source: win.parent,
      types: SHELL_TYPES,
    });
    if (message?.type === 'ratchet/handoff') {
      if (!delivered.has(message.id)) {
        handlers.onHandoff(message);
        delivered.add(message.id);
      }
      post(
        win.parent,
        { v: PROTOCOL_VERSION, type: 'ratchet/ack', id: message.id },
        EXTENSION_ORIGIN,
      );
    } else if (message?.type === 'ratchet/shell-facts') {
      handlers.onShellFacts(message.facts);
    }
  };
  win.addEventListener('message', onMessage);
  return () => win.removeEventListener('message', onMessage);
}
