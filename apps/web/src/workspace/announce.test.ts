import { expect, test } from 'vitest';
import { createAnnouncer } from './announce.ts';
import { createLiveRegion, type Shown } from './live-regions.tsx';

// A hand-driven clock: schedule() queues a callback for its due time, advance() runs what is due.
function fakeClock() {
  let time = 0;
  let timers: { at: number; run: () => void }[] = [];
  return {
    now: () => time,
    schedule(run: () => void, ms: number) {
      timers.push({ at: time + ms, run });
    },
    advance(ms: number) {
      const end = time + ms;
      for (;;) {
        const due = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        timers = timers.filter((timer) => timer !== due);
        time = due.at;
        due.run();
      }
      time = end;
    },
  };
}

function announcerWith() {
  const clock = fakeClock();
  const announcer = createAnnouncer(clock);
  const shown: string[] = [];
  announcer.onChange((text) => shown.push(text));
  return { clock, announcer, shown };
}

test('the first message shows at once', () => {
  const { announcer, shown } = announcerWith();
  announcer.say('Triage ready: Damaged item.');
  expect(announcer.text).toBe('Triage ready: Damaged item.');
  expect(shown).toEqual(['Triage ready: Damaged item.']);
});

test('a message replaces the last after 1 s', () => {
  const { clock, announcer, shown } = announcerWith();
  announcer.say('First.');
  clock.advance(100);
  announcer.say('Second.');
  announcer.say('Third.');
  expect(announcer.text).toBe('First.');
  clock.advance(899);
  expect(announcer.text).toBe('First.');
  clock.advance(1);
  expect(announcer.text).toBe('Second.');
  clock.advance(1000);
  expect(shown).toEqual(['First.', 'Second.', 'Third.']);
});

test('the same message is dropped when repeated within 5 s, and shown again after', () => {
  const { clock, announcer, shown } = announcerWith();
  announcer.say('Draft copied.');
  clock.advance(1000);
  announcer.say('Draft copied.');
  clock.advance(3000);
  announcer.say('Draft copied.');
  clock.advance(1000);
  expect(shown).toEqual(['Draft copied.']);
  clock.advance(1);
  announcer.say('Draft copied.');
  expect(shown).toEqual(['Draft copied.', 'Draft copied.']);
});

test('a message already waiting is not queued twice', () => {
  const { clock, announcer, shown } = announcerWith();
  announcer.say('One.');
  announcer.say('Two.');
  announcer.say('Two.');
  clock.advance(5000);
  expect(shown).toEqual(['One.', 'Two.']);
});

// The region a message is drawn in (live-regions.tsx): each showing is a new node, so a message
// shown again after 5 s is read again, where the same text in the same node would change nothing
// (code review B WR-07).
test('a live region draws each showing anew, a repeat after 5 s included', () => {
  const clock = fakeClock();
  const region = createLiveRegion(clock);
  const showings: Shown[] = [];
  region.shown.subscribe((value) => showings.push(value));
  region.say('Draft copied.');
  clock.advance(1_000);
  region.say('Draft copied.');
  clock.advance(5_000);
  region.say('Draft copied.');
  expect(showings).toEqual([
    { text: '', showing: 0 },
    { text: 'Draft copied.', showing: 1 },
    { text: 'Draft copied.', showing: 2 },
  ]);
});
