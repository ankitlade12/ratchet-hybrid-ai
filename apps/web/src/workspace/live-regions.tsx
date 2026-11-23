// The two live regions every route shares (UI-SPEC §15.4): one polite status region and one
// assertive alert region, visually hidden and in the DOM from load. main.tsx mounts them once,
// outside the router; anything on the page speaks through announce(). Each region paces its
// messages through createAnnouncer. Every message the announcer shows is a new node in its region,
// so a message shown again, once 5 s have passed, is read again: writing the same text into the
// same node would change nothing, and a screen reader would hear nothing (code review B WR-07).
// Fixture-safe: no Firebase or router import.
import { type ReadonlySignal, signal } from '@preact/signals';
import { type AnnouncerClock, createAnnouncer } from './announce.ts';

// What a region shows: the message, and which showing it is, which keys the node it is drawn in.
export type Shown = { text: string; showing: number };

export type LiveRegion = {
  say(message: string): void;
  shown: ReadonlySignal<Shown>;
};

export function createLiveRegion(clock: AnnouncerClock): LiveRegion {
  const announcer = createAnnouncer(clock);
  const shown = signal<Shown>({ text: '', showing: 0 });
  announcer.onChange((text) => {
    shown.value = { text, showing: shown.peek().showing + 1 };
  });
  return { say: (message) => announcer.say(message), shown };
}

const clock = {
  schedule: (run: () => void, ms: number) => setTimeout(run, ms),
  now: () => performance.now(),
};
const polite = createLiveRegion(clock);
const assertive = createLiveRegion(clock);

export function announce(message: string, options: { assertive?: boolean } = {}): void {
  (options.assertive === true ? assertive : polite).say(message);
}

export function LiveRegions() {
  const said = polite.shown.value;
  const alerted = assertive.shown.value;
  return (
    <>
      <div class="visually-hidden" role="status">
        <span key={said.showing}>{said.text}</span>
      </div>
      <div class="visually-hidden" role="alert">
        <span key={alerted.showing}>{alerted.text}</span>
      </div>
    </>
  );
}
