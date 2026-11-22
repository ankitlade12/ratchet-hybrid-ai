// The live-region announcer (UI-SPEC §15.4): messages queue, each replaces the last after 1 s, and
// the same message never repeats within 5 s of being shown. The clock and timer are injected, so
// the rules are tested without real time. Fixture-safe: no imports.
export type Announcer = {
  say(message: string): void;
  // The message the region shows now ('' before the first).
  readonly text: string;
  onChange(listener: (text: string) => void): () => void;
};

export type AnnouncerClock = {
  schedule(run: () => void, ms: number): unknown;
  now(): number;
};

const REPLACE_AFTER_MS = 1000;
const REPEAT_AFTER_MS = 5000;

export function createAnnouncer(clock: AnnouncerClock): Announcer {
  const queue: string[] = [];
  const shownAt = new Map<string, number>();
  const listeners = new Set<(text: string) => void>();
  let text = '';
  let lastShownAt = Number.NEGATIVE_INFINITY;
  let waiting = false;

  function show(message: string): void {
    const at = clock.now();
    text = message;
    lastShownAt = at;
    shownAt.set(message, at);
    for (const listener of listeners) listener(message);
  }

  function pump(): void {
    if (waiting) return;
    const next = queue[0];
    if (next === undefined) return;
    const wait = lastShownAt + REPLACE_AFTER_MS - clock.now();
    if (wait > 0) {
      waiting = true;
      clock.schedule(() => {
        waiting = false;
        pump();
      }, wait);
      return;
    }
    queue.shift();
    show(next);
    pump();
  }

  return {
    say(message) {
      const at = clock.now();
      for (const [shown, when] of shownAt) if (at - when >= REPEAT_AFTER_MS) shownAt.delete(shown);
      if (shownAt.has(message) || queue.includes(message)) return;
      queue.push(message);
      pump();
    },
    get text() {
      return text;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
