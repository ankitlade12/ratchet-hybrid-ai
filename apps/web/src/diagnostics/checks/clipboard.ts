import type { CheckOutcome, CopiedBy, Day0Payload } from '../run.ts';

export type ClipboardWriter = { writeText(text: string): Promise<void> };

// RED stub: the write comes after an await, which may lose the click's user activation (S12),
// and the JSON is indented.
export async function copyPayload(
  clipboard: ClipboardWriter,
  build: (copiedBy: CopiedBy) => Day0Payload,
  copyEvents = 0,
): Promise<CheckOutcome> {
  await Promise.resolve();
  const text = JSON.stringify(build('button'), null, 2);
  await clipboard.writeText(text);
  return { ok: true, detail: { length: text.length, copyEvents } };
}

// RED stub: counts nothing.
export function countCopyEvents(
  _target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
): { count(): number; stop(): void } {
  return { count: () => 0, stop: () => undefined };
}
