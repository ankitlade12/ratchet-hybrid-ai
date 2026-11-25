import { fc, test as prop } from '@fast-check/vitest';
import { describe, expect, test } from 'vitest';
import {
  aggregateRange,
  aggregateTotals,
  bucketQuantile,
  type CounterTotals,
  type HourDoc,
  hourSeries,
  type RangeAggregate,
  type Ratio,
  sortedHours,
  sumCounters,
} from '../../src/metrics/aggregate.ts';
import { HOUR_LENGTH_MS, hourKey, hourStartMs } from '../../src/metrics/hours.ts';
import { HOUR_DETAIL_KEYS, HOURS_KEYS, LATENCY_EDGES_MS } from '../../src/metrics/schema.ts';
import { wilson } from '../../src/metrics/stats.ts';

// The dashboard's sums (D-36, UI-SPEC §21): every number it shows is one of §21's definitions over
// summed hour documents. D-24 (as amended) puts each ticket's afterSent in the hour of its review,
// beside its neverSent, so "never left the device" (neverSent − afterSent) and "sent to the cloud"
// stay within 0..reviewed for every local day and range, wherever the later send happened.

const DAY = 24 * HOUR_LENGTH_MS;

function doc(id: string, data: Record<string, number>): HourDoc {
  return { id, data };
}

// A local day's number in a zone `offsetMin` minutes from UTC: a UTC hour belongs to the local day
// its start falls in (UI-SPEC §18.4).
function localDay(key: string, offsetMin: number): number {
  return Math.floor((hourStartMs(key) + offsetMin * 60_000) / DAY);
}

describe('the §21 definitions', () => {
  const hours = [
    doc('2026112214', {
      v: 1,
      reviewed: 20,
      byNanoV: 9,
      byNanoU: 3,
      byCloud: 7,
      triAgNanoV: 9,
      triAgNanoU: 2,
      triAgCloud: 6,
      urgAgNanoV: 4,
      urgDisNanoV: 1,
      urgAgNanoU: 1,
      urgDisNanoU: 0,
      urgAgCloud: 2,
      urgDisCloud: 2,
      finConfirmed: 8,
      finCorrected: 3,
      callTriage: 7,
      callShadow: 2,
      callCue: 1,
      callDraft: 4,
      baseTriage: 20,
      baseDraft: 12,
      costMicro: 18_000,
      baseCostMicro: 36_700,
      neverSent: 11,
      afterSent: 2,
      afterDiffered: 1,
      afterUrgRaised: 1,
      afterRevised: 3,
    }),
    doc('2026112215', {
      v: 1,
      reviewed: 5,
      byNanoV: 4,
      byCloud: 1,
      triAgNanoV: 4,
      triAgCloud: 1,
      finCorrected: 1,
      callTriage: 1,
      baseTriage: 5,
      costMicro: 893,
      baseCostMicro: 4_465,
      neverSent: 4,
    }),
  ];
  const details = [
    doc('2026112214', {
      v: 1,
      drShownDev: 6,
      drShownCloud: 6,
      drCopiedDev: 5,
      drCopiedCloud: 4,
      drLightDev: 4,
      drLightCloud: 2,
      drRegenCloud: 1,
      latDev5: 6,
      latDev6: 3,
      latCloud1: 5,
    }),
  ];
  const range = aggregateRange(hours, details);

  test('reviewed, how each finalized, and copied as what neither confirmed nor corrected', () => {
    expect(range.reviewed).toBe(25);
    expect(range.finalized).toEqual({ confirmed: 8, corrected: 4, copied: 13 });
  });

  test('who answered: on device is Nano verified or not; the rest is the cloud or no answer', () => {
    expect(range.answered).toEqual({
      onDevice: 16,
      onItsOwn: 13,
      unverified: 3,
      cloud: 8,
      none: 1,
    });
    expect(range.localShare).toEqual({ a: 13, n: 25 });
  });

  test('never left the device is neverSent − afterSent, and the rest of reviewed was sent', () => {
    expect(range.text).toEqual({ neverLeft: 15 - 2, sent: 25 - 13 });
  });

  test('agreement: triage of reviewed and by answerer; urgency of the explicit labels; drafts of copies', () => {
    expect(range.triage).toEqual({
      all: { a: 22, n: 25 },
      nanoV: { a: 13, n: 13 },
      nanoU: { a: 2, n: 3 },
      cloud: { a: 7, n: 8 },
    });
    expect(range.urgency).toEqual({
      all: { a: 7, n: 10 },
      nanoV: { a: 4, n: 5 },
      nanoU: { a: 1, n: 1 },
      cloud: { a: 2, n: 4 },
    });
    expect(range.drafts).toEqual({
      all: { a: 6, n: 9 },
      device: { a: 4, n: 5 },
      cloud: { a: 2, n: 4 },
      shownOnDevice: { a: 6, n: 12 },
      regenerated: 1,
    });
  });

  test('calls avoided and savings are the baseline minus what was made and spent', () => {
    expect(range.calls).toEqual({ made: 15, baseline: 37, avoided: 22 });
    expect(range.cost).toEqual({ micro: 18_893, baselineMicro: 41_165, savedMicro: 22_272 });
  });

  test('more calls than the baseline give a negative avoided count and negative savings', () => {
    const practicing = aggregateRange(
      [
        doc('2026112210', {
          reviewed: 2,
          byCloud: 2,
          callTriage: 2,
          callShadow: 2,
          callCue: 1,
          baseTriage: 2,
          costMicro: 4_464,
          baseCostMicro: 1_786,
        }),
      ],
      [],
    );
    expect(practicing.calls.avoided).toBe(-3);
    expect(practicing.cost.savedMicro).toBe(-2_678);
  });

  test('time to category by tier, and the after-review counts', () => {
    expect(range.latency.device).toEqual([0, 0, 0, 0, 0, 6, 3, 0, 0]);
    expect(range.latency.cloud).toEqual([0, 5, 0, 0, 0, 0, 0, 0, 0]);
    expect(range.after).toEqual({ differed: 1, urgRaised: 1, sent: 2, revised: 3 });
  });

  test('an empty range is all zeros with no answerer and nothing never left', () => {
    const empty = aggregateRange([], []);
    expect(empty.reviewed).toBe(0);
    expect(empty.text).toEqual({ neverLeft: 0, sent: 0 });
    expect(empty.localShare).toEqual({ a: 0, n: 0 });
  });
});

describe('order (edge DASH-02): documents are sorted by key before summing and placing', () => {
  const hours = [
    doc('2026112309', { reviewed: 4, byNanoV: 3, triAgNanoV: 3, triAgCloud: 1, byCloud: 1 }),
    doc('2026112117', { reviewed: 2, byCloud: 2, triAgCloud: 1 }),
    doc('2026112208', { reviewed: 6, byNanoV: 2, byNanoU: 1, byCloud: 3, triAgNanoV: 2 }),
    doc('2026112212', { reviewed: 0, callShadow: 1 }),
  ];

  test('the series runs oldest first over cumulative reviewed tickets, skipping hours with none', () => {
    expect(hourSeries(hours)).toEqual([
      {
        key: '2026112117',
        start: Date.UTC(2026, 10, 21, 17),
        reviewed: 2,
        localShare: { a: 0, n: 2 },
        agreement: { a: 1, n: 2 },
        before: 0,
      },
      {
        key: '2026112208',
        start: Date.UTC(2026, 10, 22, 8),
        reviewed: 6,
        localShare: { a: 2, n: 6 },
        agreement: { a: 2, n: 6 },
        before: 2,
      },
      {
        key: '2026112309',
        start: Date.UTC(2026, 10, 23, 9),
        reviewed: 4,
        localShare: { a: 3, n: 4 },
        agreement: { a: 4, n: 4 },
        before: 8,
      },
    ]);
  });

  prop.prop([fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4, maxLength: 4 })], {
    seed: 2505,
    numRuns: 50,
  })('any delivery order sums and places the same as sorted documents', (order) => {
    const shuffled = order.map((index) => hours[index] as HourDoc);
    expect(aggregateRange(shuffled, [])).toEqual(aggregateRange(hours, []));
    expect(hourSeries(shuffled)).toEqual(hourSeries(sortedHours(hours)));
  });

  test('a document whose ID is not a real hour is left out, so it can only under-count', () => {
    const odd = [...hours, doc('2026113024', { reviewed: 50 }), doc('nope', { reviewed: 50 })];
    expect(aggregateRange(odd, []).reviewed).toBe(12);
    expect(hourSeries(odd).at(-1)?.before).toBe(8);
  });

  test('sumCounters still adds only non-negative integers', () => {
    expect(
      sumCounters([{ reviewed: 2 }, { reviewed: -1 }, { reviewed: 1.5 }, { reviewed: '3' }])
        .reviewed,
    ).toBe(2);
  });
});

describe('bucketQuantile (D-26): the upper edge of the bucket that holds the quantile', () => {
  test('half within 6 s, 19 in 20 within 8 s', () => {
    // 236 device answers: the median is the 118th, in 5–6 s; the 95th percentile the 225th, in 6–8 s.
    const counts = [0, 0, 4, 20, 60, 48, 100, 4, 0];
    expect(bucketQuantile(counts, 0.5)).toBe(6000);
    expect(bucketQuantile(counts, 0.95)).toBe(8000);
  });

  test('a quantile on a bucket’s edge stays in that bucket: 10 of 20 under 2 s is half within 2 s', () => {
    const counts = [0, 10, 10, 0, 0, 0, 0, 0, 0];
    expect(bucketQuantile(counts, 0.5)).toBe(2000);
    expect(bucketQuantile(counts, 0.95)).toBe(3000);
  });

  test('the top bucket has no upper edge: Infinity, which reads “over 12 s”', () => {
    const counts = [0, 0, 0, 0, 0, 10, 8, 0, 2];
    expect(bucketQuantile(counts, 0.5)).toBe(6000);
    expect(bucketQuantile(counts, 0.95)).toBe(Number.POSITIVE_INFINITY);
    expect(bucketQuantile(counts, 1)).toBe(Number.POSITIVE_INFINITY);
  });

  test('the slowest is the highest bucket with a count, and nothing to count is null', () => {
    expect(bucketQuantile([1, 0, 2, 0, 0, 0, 0, 0, 0], 1)).toBe(LATENCY_EDGES_MS[2]);
    expect(bucketQuantile([0, 0, 0, 0, 0, 0, 0, 0, 0], 0.5)).toBeNull();
  });
});

// The two named boundary cases (D-24 as amended), in Chicago (UTC−6 in November), with the hour
// documents D-24 writes: the review's record, its neverSent and the afterSent of its later send in
// the review's hour; the later call itself in the hour it was made.
describe('day and range boundaries (PRIV-03, D-24)', () => {
  const CHICAGO = -6 * 60;
  const keyAt = (iso: string) => hourKey(Date.parse(iso));

  test('a review at 23:30 whose text leaves after midnight keeps both counts on the review’s day', () => {
    const review = keyAt('2026-11-22T23:30:00-06:00');
    const send = keyAt('2026-11-23T00:10:00-06:00');
    const hours = [
      doc(review, {
        reviewed: 1,
        byNanoV: 1,
        triAgNanoV: 1,
        baseTriage: 1,
        neverSent: 1,
        afterSent: 1,
      }),
      doc(send, { callShadow: 1, costMicro: 893 }),
    ];
    const byDay = new Map<number, HourDoc[]>();
    for (const hour of hours) {
      const day = localDay(hour.id, CHICAGO);
      byDay.set(day, [...(byDay.get(day) ?? []), hour]);
    }
    const [reviewDay, sendDay] = [...byDay.keys()].sort((a, b) => a - b);
    expect(sendDay).toBe((reviewDay ?? 0) + 1);
    const first = aggregateRange(byDay.get(reviewDay ?? 0) ?? [], []);
    const second = aggregateRange(byDay.get(sendDay ?? 0) ?? [], []);
    expect(first.text).toEqual({ neverLeft: 0, sent: 1 });
    expect(second.reviewed).toBe(0);
    expect(second.text).toEqual({ neverLeft: 0, sent: 0 });
    expect(second.calls.made).toBe(1);
  });

  test('a review the day before a range starts adds nothing to the range when its text leaves inside it', () => {
    const review = keyAt('2026-11-15T16:00:00-06:00');
    const send = keyAt('2026-11-16T09:00:00-06:00');
    const today = localDay(keyAt('2026-11-22T12:00:00-06:00'), CHICAGO);
    const hours = [
      doc(review, { reviewed: 1, byCloud: 1, neverSent: 1, afterSent: 1 }),
      doc(send, { callCue: 1, costMicro: 679 }),
      doc(keyAt('2026-11-16T10:00:00-06:00'), { reviewed: 2, byNanoV: 2, neverSent: 2 }),
    ];
    const inRange = hours.filter((hour) => {
      const day = localDay(hour.id, CHICAGO);
      return day > today - 7 && day <= today;
    });
    const range = aggregateRange(inRange, []);
    expect(range.reviewed).toBe(2);
    expect(range.text).toEqual({ neverLeft: 2, sent: 0 });
    expect(range.totals.afterSent).toBe(0);
  });
});

// Generated hour documents within D-24's per-hour bounds (afterSent ≤ neverSent ≤ reviewed), over 40
// days of hours, grouped into the local days of a zone anywhere from UTC−12 to UTC+14 (half hours
// included): never left equals neverSent − afterSent exactly, and both it and sent to the cloud
// stay within 0..reviewed for every local day, the 7-day range and the 30-day range.
const START = Date.UTC(2026, 9, 10);
const hourDoc = fc
  .record({
    hour: fc.integer({ min: 0, max: 40 * 24 - 1 }),
    reviewed: fc.integer({ min: 0, max: 40 }),
    never: fc.double({ min: 0, max: 1, noNaN: true }),
    after: fc.double({ min: 0, max: 1, noNaN: true }),
    calls: fc.integer({ min: 0, max: 30 }),
  })
  .map(({ hour, reviewed, never, after, calls }) => {
    const neverSent = Math.floor(reviewed * never);
    const afterSent = Math.floor(neverSent * after);
    return doc(hourKey(START + hour * HOUR_LENGTH_MS), {
      reviewed,
      neverSent,
      afterSent,
      byCloud: reviewed - neverSent,
      callShadow: calls,
    });
  });
const hourDocs = fc.uniqueArray(hourDoc, { selector: (hour) => hour.id, maxLength: 120 });
const offsets = fc.integer({ min: -12 * 2, max: 14 * 2 }).map((halfHours) => halfHours * 30);

function withinBounds(hours: readonly HourDoc[]): void {
  const range = aggregateRange(hours, []);
  const neverSent = hours.reduce((sum, hour) => sum + ((hour.data.neverSent as number) ?? 0), 0);
  const afterSent = hours.reduce((sum, hour) => sum + ((hour.data.afterSent as number) ?? 0), 0);
  expect(range.text.neverLeft).toBe(neverSent - afterSent);
  expect(range.text.neverLeft).toBeGreaterThanOrEqual(0);
  expect(range.text.neverLeft).toBeLessThanOrEqual(range.reviewed);
  expect(range.text.sent).toBeGreaterThanOrEqual(0);
  expect(range.text.sent).toBeLessThanOrEqual(range.reviewed);
  expect(range.text.neverLeft + range.text.sent).toBe(range.reviewed);
}

prop.prop([hourDocs, offsets, fc.integer({ min: 0, max: 40 })], { seed: 2504, numRuns: 300 })(
  'never left and sent to the cloud stay within 0..reviewed for every local day and both ranges',
  (hours, offset, todayIndex) => {
    const byDay = new Map<number, HourDoc[]>();
    for (const hour of hours) {
      const day = localDay(hour.id, offset);
      byDay.set(day, [...(byDay.get(day) ?? []), hour]);
    }
    for (const day of byDay.values()) withinBounds(day);
    const today = Math.floor((START + offset * 60_000) / DAY) + todayIndex;
    for (const length of [7, 30]) {
      withinBounds(
        hours.filter((hour) => {
          const day = localDay(hour.id, offset);
          return day > today - length && day <= today;
        }),
      );
    }
  },
);

// Review A CR-03 (review B CR-01): the counters behind a ratio aren't tied to each other. The rules
// bound each key on its own, and one ticket's counts can land in two hours, so a stored hour can
// carry more agreements than answers. wilson() stays strict, so every ratio is built with whole
// counts and 0 ≤ a ≤ n, and one member's write can't make the team's dashboard throw.
describe('every ratio holds whole counts with 0 ≤ a ≤ n', () => {
  const ratiosOf = (range: RangeAggregate): Ratio[] => [
    range.localShare,
    ...Object.values(range.triage),
    ...Object.values(range.urgency),
    range.drafts.all,
    range.drafts.device,
    range.drafts.cloud,
    range.drafts.shownOnDevice,
  ];

  test('an hour with 240 cloud agreements for 1 cloud answer reads 1 of 1, and wilson() takes every ratio', () => {
    const hours = [doc('2026112214', { reviewed: 1, byCloud: 1, triAgCloud: 240 })];
    const range = aggregateRange(hours, [doc('2026112214', { drCopiedDev: 1, drLightDev: 7 })]);
    expect(range.triage.cloud).toEqual({ a: 1, n: 1 });
    expect(range.triage.all).toEqual({ a: 1, n: 1 });
    expect(range.drafts.device).toEqual({ a: 1, n: 1 });
    expect(hourSeries(hours)[0]?.agreement).toEqual({ a: 1, n: 1 });
    for (const { a, n } of ratiosOf(range)) expect(() => wilson(a, n)).not.toThrow();
  });

  test('negative and fractional totals are held to the whole counts below them, never under 0', () => {
    const range = aggregateTotals({
      ...sumCounters([]),
      reviewed: 2.5,
      byNanoV: -1,
      byCloud: 1.9,
      triAgCloud: 3.7,
    });
    expect(range.localShare).toEqual({ a: 0, n: 2 });
    expect(range.triage.cloud).toEqual({ a: 1, n: 1 });
    expect(range.triage.all).toEqual({ a: 2, n: 2 });
  });

  const anyCount = fc.oneof(
    fc.integer({ min: -3, max: 40 }),
    fc.double({ min: -3, max: 40, noNaN: true }),
    fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
  );
  const anyTotals = fc.record(
    Object.fromEntries([...HOURS_KEYS, ...HOUR_DETAIL_KEYS].map((key) => [key, anyCount])),
  ) as fc.Arbitrary<CounterTotals>;

  prop.prop([anyTotals], { seed: 2506, numRuns: 300 })(
    'any totals give ratios of whole counts within 0..n that wilson() takes',
    (totals) => {
      for (const { a, n } of ratiosOf(aggregateTotals(totals))) {
        expect(Number.isInteger(a) && Number.isInteger(n) && a >= 0 && a <= n).toBe(true);
        expect(() => wilson(a, n)).not.toThrow();
      }
    },
  );
});

test('every hours key is summed (no definition reads a key the schema lacks)', () => {
  const all = Object.fromEntries(HOURS_KEYS.map((key) => [key, 1]));
  const totals = sumCounters([all]);
  for (const key of HOURS_KEYS) expect(totals[key]).toBe(1);
});
