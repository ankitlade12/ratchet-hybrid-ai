import type { OpenOutcome } from '@ratchet/bridge';
import type { ChromeLike } from './chrome-like.ts';

// RED stub: the contract's names and types, with spike 002's behavior in the bodies.

export type SelectedText = { text: string; via: OpenOutcome['via'] };

export function lineCount(text: string): number {
  return text.split('\n').length;
}

export async function readSelection(
  api: Pick<ChromeLike, 'scripting'>,
  tabId: number,
  _frameId: number | undefined,
  _fallback = '',
): Promise<SelectedText> {
  // The spike's shortcut path: the top frame only, no try/catch, and null silently becomes ''.
  const [{ result } = {}] = await api.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: () => String(getSelection() || ''),
  });
  return { text: typeof result === 'string' ? result : '', via: 'executeScript' };
}
