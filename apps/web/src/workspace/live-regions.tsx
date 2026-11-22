// The two live regions every route shares (UI-SPEC §15.4): one polite status region and one
// assertive alert region, visually hidden and in the DOM from load. main.tsx mounts them once,
// outside the router; anything on the page speaks through announce(). Each region paces its
// messages through createAnnouncer. Fixture-safe: no Firebase or router import.
import { signal } from '@preact/signals';
import { createAnnouncer } from './announce.ts';

const clock = {
  schedule: (run: () => void, ms: number) => setTimeout(run, ms),
  now: () => performance.now(),
};
const polite = createAnnouncer(clock);
const assertive = createAnnouncer(clock);
const politeText = signal('');
const assertiveText = signal('');
polite.onChange((text) => {
  politeText.value = text;
});
assertive.onChange((text) => {
  assertiveText.value = text;
});

export function announce(message: string, options: { assertive?: boolean } = {}): void {
  (options.assertive === true ? assertive : polite).say(message);
}

export function LiveRegions() {
  return (
    <>
      <div class="visually-hidden" role="status">
        {politeText.value}
      </div>
      <div class="visually-hidden" role="alert">
        {assertiveText.value}
      </div>
    </>
  );
}
