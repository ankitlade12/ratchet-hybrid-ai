import {
  EXTENSION_ORIGIN,
  type HandoffMessage,
  PROTOCOL_VERSION,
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

// RED stub with spike 002's listener: any origin and any window, on every surface; no dedupe and
// no ack.
export function listenToShell(win: ListeningWindow, handlers: ShellHandlers): () => void {
  const onMessage = (event: MessageEventLike) => {
    const data = event.data as { type?: string; facts?: ShellFacts } | null;
    if (data?.type === 'ratchet/handoff') handlers.onHandoff(data as HandoffMessage);
    if (data?.type === 'ratchet/shell-facts' && data.facts) handlers.onShellFacts(data.facts);
  };
  win.addEventListener('message', onMessage);
  return () => win.removeEventListener('message', onMessage);
}
