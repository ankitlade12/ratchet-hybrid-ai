// RED stub: the contract's names and types with the spike's behavior, where any frame counts as
// the panel and the ready message goes to '*' (C-02). The next commit replaces both bodies.
export type Surface = 'tab' | 'panel' | 'other';

export type EmbedWindow = {
  self: unknown;
  top: unknown;
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  location: { ancestorOrigins?: ArrayLike<string> };
};

export function detectSurface(isTop: boolean, _ancestorOrigins: ArrayLike<string>): Surface {
  return isTop ? 'tab' : 'panel';
}

export function surfaceOf(win: EmbedWindow): Surface {
  return detectSurface(win.self === win.top, win.location.ancestorOrigins ?? []);
}

export function announceReady(win: EmbedWindow): void {
  if (win.self !== win.top)
    win.parent.postMessage({ v: 1, type: 'ratchet/ready', protocols: [1] }, '*');
}
