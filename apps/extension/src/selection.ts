import type { OpenOutcome } from '@ratchet/bridge';
import type { ChromeLike } from './chrome-like.ts';

// The selected text and how it was read: executeScript keeps its line breaks, and the
// selectionText fallback loses them, which D-15 check 7 tells apart.
export type SelectedText = { text: string; via: OpenOutcome['via'] };

// Lines split on CRLF, CR or LF. Empty text has none.
export function lineCount(text: string): number {
  return text === '' ? 0 : text.split(/\r\n|\r|\n/).length;
}

// Reads the selection in the given frame (frame 0 is the top frame) with its line breaks.
// An empty, null or missing result, or any throw, falls back to the given text: a restricted
// page throws, and a cross-origin subframe can resolve null instead (C-06, C-07, Pitfall 22).
export async function readSelection(
  api: Pick<ChromeLike, 'scripting'>,
  tabId: number,
  frameId: number | undefined,
  fallback = '',
): Promise<SelectedText> {
  try {
    const [first] = await api.scripting.executeScript({
      target: { tabId, frameIds: [frameId ?? 0] },
      // Chrome serializes this function into the page, so it must stay self-contained.
      func: () => String(getSelection() ?? ''),
    });
    const text = first?.result;
    if (typeof text === 'string' && text !== '') return { text, via: 'executeScript' };
  } catch {
    // The fallback below covers it.
  }
  return { text: fallback, via: 'selectionText' };
}
