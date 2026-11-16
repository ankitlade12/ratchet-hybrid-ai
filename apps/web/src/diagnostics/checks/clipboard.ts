import type { Secret } from '../redact.ts';
import { buildPayload, type CheckOutcome, type PayloadInput, serializePayload } from '../run.ts';

export type ClipboardWriter = { writeText(text: string): Promise<void> };

// The browser's clipboard, read when the click happens: navigator.clipboard is missing outside a
// secure context, and the copy then fails as a recorded TypeError instead of throwing in the
// click handler.
export const browserClipboard: ClipboardWriter = {
  writeText: (text) => navigator.clipboard.writeText(text),
};

// D-15 check 5, and the whole results channel (D-16, revised). The copied text is always
// buildPayload(...) with copiedBy button, so the redaction guard and the size cap run on every
// copy, whatever the caller passes; it is compact JSON. The write is the first awaited call,
// inside the click's user activation (S12). A refused write or payload throws, nothing is
// written, and runCheck records the error's name for the next payload.
export async function copyPayload(
  clipboard: ClipboardWriter,
  content: Omit<PayloadInput, 'copiedBy'>,
  secrets: readonly Secret[],
  copyEvents = 0,
): Promise<CheckOutcome> {
  const text = serializePayload(buildPayload({ ...content, copiedBy: 'button' }, secrets));
  await clipboard.writeText(text);
  return { ok: true, detail: { length: text.length, copyEvents } };
}

// Counts the copy events on the target, the backup signal for a manual Cmd+C of the payload text.
export function countCopyEvents(
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
): {
  count(): number;
  stop(): void;
} {
  let count = 0;
  const onCopy = () => {
    count += 1;
  };
  target.addEventListener('copy', onCopy);
  return { count: () => count, stop: () => target.removeEventListener('copy', onCopy) };
}
