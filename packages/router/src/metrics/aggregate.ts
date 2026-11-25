// Dashboard sums over hour documents (D-36, UI-SPEC §21): pure, so the dashboard, the Phase 5 lab
// and the tests add counts the same way. Every number the dashboard shows is one of the §21
// definitions below, computed here from the summed counters and nowhere else:
// - local share is byNanoV of reviewed, the replay report's answeredLocally;
// - answered on device is byNanoV + byNanoU;
// - never left the device is neverSent − afterSent, and sent to the cloud is reviewed minus that.
//   D-24 puts each ticket's afterSent in the hour of its review, beside its neverSent, so in every
//   hour afterSent ≤ neverSent ≤ reviewed, and any sum of whole hours (a local day, a range) keeps
//   both counts within 0..reviewed;
// - copied is reviewed − finConfirmed − finCorrected;
// - calls avoided are the cloud-only baseline's calls minus the calls made, and the estimated
//   savings the baseline's cost minus the cost, both possibly negative.
// Documents are sorted by their hour key before anything is summed or placed, so the series follows
// time whatever order a snapshot delivers them in.
import { hourStartMs, isHourKey } from './hours.ts';
import {
  type CounterKey,
  HOUR_DETAIL_KEYS,
  HOURS_KEYS,
  LATENCY_BUCKETS,
  LATENCY_EDGES_MS,
} from './schema.ts';

export type CounterTotals = Record<CounterKey, number>;

// An hour's document as a listener delivers it: its ID (the yyyymmddHH key) and its fields.
export type HourDoc = { readonly id: string; readonly data: Readonly<Record<string, unknown>> };

// A count and the whole it is out of: "a of n".
export type Ratio = { readonly a: number; readonly n: number };

const ALL_KEYS: readonly CounterKey[] = [...HOURS_KEYS, ...HOUR_DETAIL_KEYS];

// Every counter key summed over the documents, in schema order: `hours` and `hourDetail` documents
// may be mixed, since their keys don't overlap. A key a document lacks, or holds as anything but a
// non-negative integer, adds 0, so a malformed document can only under-count.
export function sumCounters(docs: Iterable<Readonly<Record<string, unknown>>>): CounterTotals {
  const totals = Object.fromEntries(ALL_KEYS.map((key) => [key, 0])) as CounterTotals;
  for (const doc of docs) {
    for (const key of ALL_KEYS) {
      const value = doc[key];
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
        totals[key] += value;
      }
    }
  }
  return totals;
}

// The documents whose ID is a real UTC hour, oldest first.
export function sortedHours<T extends HourDoc>(docs: Iterable<T>): T[] {
  return [...docs]
    .filter((doc) => isHourKey(doc.id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// Agreement by who answered: every answer, Nano on its own, Nano unverified, the cloud.
export type ByAnswerer = {
  readonly all: Ratio;
  readonly nanoV: Ratio;
  readonly nanoU: Ratio;
  readonly cloud: Ratio;
};

// What the dashboard reads of a range (or a day): the summed counters, then each §21 definition.
export type RangeAggregate = {
  readonly totals: CounterTotals;
  readonly reviewed: number;
  // How each review finalized; copied is what neither confirmed nor corrected.
  readonly finalized: {
    readonly confirmed: number;
    readonly corrected: number;
    readonly copied: number;
  };
  // Who gave the shown answer. onDevice is Nano's, verified (on its own) or not; none were reviewed
  // with no answer at all.
  readonly answered: {
    readonly onDevice: number;
    readonly onItsOwn: number;
    readonly unverified: number;
    readonly cloud: number;
    readonly none: number;
  };
  // Answers Nano gave on its own, after the trust rules, of reviewed tickets.
  readonly localShare: Ratio;
  // Where the text went: neverLeft + sent = reviewed.
  readonly text: { readonly neverLeft: number; readonly sent: number };
  // Triage agreement: of every reviewed ticket, and by answerer of the tickets each answered.
  readonly triage: ByAnswerer;
  // Urgency agreement: of the explicit urgency labels (agreements plus disagreements).
  readonly urgency: ByAnswerer;
  // Drafts: copied with light edits of the copies, by drafting tier; drafted on device of the drafts
  // shown; and the regenerations.
  readonly drafts: {
    readonly all: Ratio;
    readonly device: Ratio;
    readonly cloud: Ratio;
    readonly shownOnDevice: Ratio;
    readonly regenerated: number;
  };
  // Cloud calls made, the calls a cloud-only setup would have made, and the difference.
  readonly calls: { readonly made: number; readonly baseline: number; readonly avoided: number };
  // Estimated micro-USD at list price: the calls made, the baseline, and the difference.
  readonly cost: {
    readonly micro: number;
    readonly baselineMicro: number;
    readonly savedMicro: number;
  };
  // Time to category, by the tier that answered: counts per latency bucket.
  readonly latency: { readonly device: readonly number[]; readonly cloud: readonly number[] };
  // After review, each event once.
  readonly after: {
    readonly differed: number;
    readonly urgRaised: number;
    readonly sent: number;
    readonly revised: number;
  };
};

// A whole count, what a counter holds: a fraction counts as the whole count below it, and a negative
// or non-finite value as 0.
const whole = (value: number) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

// "a of n" in whole counts with 0 ≤ a ≤ n, the only ratios wilson() takes. The counters behind a and
// n aren't tied to each other: the rules bound each key on its own, and one ticket's counts can land
// in two hours. So a can exceed n, and is held to n: an under-count, like every bound here, never an
// excess or a dashboard that throws (review A CR-03).
const ratio = (a: number, n: number): Ratio => {
  const of = whole(n);
  return { a: Math.min(whole(a), of), n: of };
};

function histogram(totals: CounterTotals, prefix: 'latDev' | 'latCloud'): number[] {
  return Array.from({ length: LATENCY_BUCKETS }, (_, bucket) => {
    return totals[`${prefix}${bucket}` as CounterKey];
  });
}

// The §21 definitions over summed counters.
export function aggregateTotals(totals: CounterTotals): RangeAggregate {
  const t = totals;
  const reviewed = t.reviewed;
  const onDevice = t.byNanoV + t.byNanoU;
  // D-24 keeps afterSent ≤ neverSent ≤ reviewed in every hour; the bounds only guard a malformed
  // document, which can then under-count but never print a negative or an excess.
  const neverLeft = Math.min(reviewed, Math.max(0, t.neverSent - t.afterSent));
  const urgency = (agree: number, differ: number) => ratio(agree, agree + differ);
  const made = t.callTriage + t.callShadow + t.callCue + t.callDraft;
  const baseline = t.baseTriage + t.baseDraft;
  return {
    totals,
    reviewed,
    finalized: {
      confirmed: t.finConfirmed,
      corrected: t.finCorrected,
      copied: Math.max(0, reviewed - t.finConfirmed - t.finCorrected),
    },
    answered: {
      onDevice,
      onItsOwn: t.byNanoV,
      unverified: t.byNanoU,
      cloud: t.byCloud,
      none: Math.max(0, reviewed - onDevice - t.byCloud),
    },
    localShare: ratio(t.byNanoV, reviewed),
    text: { neverLeft, sent: reviewed - neverLeft },
    triage: {
      all: ratio(t.triAgNanoV + t.triAgNanoU + t.triAgCloud, reviewed),
      nanoV: ratio(t.triAgNanoV, t.byNanoV),
      nanoU: ratio(t.triAgNanoU, t.byNanoU),
      cloud: ratio(t.triAgCloud, t.byCloud),
    },
    urgency: {
      all: urgency(
        t.urgAgNanoV + t.urgAgNanoU + t.urgAgCloud,
        t.urgDisNanoV + t.urgDisNanoU + t.urgDisCloud,
      ),
      nanoV: urgency(t.urgAgNanoV, t.urgDisNanoV),
      nanoU: urgency(t.urgAgNanoU, t.urgDisNanoU),
      cloud: urgency(t.urgAgCloud, t.urgDisCloud),
    },
    drafts: {
      all: ratio(t.drLightDev + t.drLightCloud, t.drCopiedDev + t.drCopiedCloud),
      device: ratio(t.drLightDev, t.drCopiedDev),
      cloud: ratio(t.drLightCloud, t.drCopiedCloud),
      shownOnDevice: ratio(t.drShownDev, t.drShownDev + t.drShownCloud),
      regenerated: t.drRegenDev + t.drRegenCloud,
    },
    calls: { made, baseline, avoided: baseline - made },
    cost: {
      micro: t.costMicro,
      baselineMicro: t.baseCostMicro,
      savedMicro: t.baseCostMicro - t.costMicro,
    },
    latency: { device: histogram(t, 'latDev'), cloud: histogram(t, 'latCloud') },
    after: {
      differed: t.afterDiffered,
      urgRaised: t.afterUrgRaised,
      sent: t.afterSent,
      revised: t.afterRevised,
    },
  };
}

// A range's (or a day's) `hours` and `hourDetail` documents, summed and defined.
export function aggregateRange(
  hours: Iterable<HourDoc>,
  details: Iterable<HourDoc>,
): RangeAggregate {
  const docs = [...sortedHours(hours), ...sortedHours(details)];
  return aggregateTotals(sumCounters(docs.map((doc) => doc.data)));
}

// One hour on the timeline: when it starts, its reviewed tickets, its two rates, and how many
// reviewed tickets came before it in the series.
export type HourPoint = {
  readonly key: string;
  readonly start: number;
  readonly reviewed: number;
  readonly localShare: Ratio;
  readonly agreement: Ratio;
  readonly before: number;
};

// The hours with reviewed tickets, oldest first, each placed after every hour before it, so the
// series runs over cumulative reviewed tickets (D-36). An hour with none has no rate and draws
// nothing, so it is left out.
export function hourSeries(hours: Iterable<HourDoc>): HourPoint[] {
  const points: HourPoint[] = [];
  let before = 0;
  for (const doc of sortedHours(hours)) {
    const totals = sumCounters([doc.data]);
    const reviewed = totals.reviewed;
    if (reviewed === 0) continue;
    points.push({
      key: doc.id,
      start: hourStartMs(doc.id),
      reviewed,
      localShare: ratio(totals.byNanoV, reviewed),
      agreement: ratio(totals.triAgNanoV + totals.triAgNanoU + totals.triAgCloud, reviewed),
      before,
    });
    before += reviewed;
  }
  return points;
}

// The upper edge, in ms, of the latency bucket that holds the q-quantile of the counts: the smallest
// bucket whose running total reaches ⌈q × n⌉. Times are kept only by bucket, so a quantile reads as
// "within" that edge. The top bucket has no upper edge: Infinity, which reads "over 12 s". Null when
// there is nothing to count.
export function bucketQuantile(counts: readonly number[], q: number): number | null {
  const n = counts.reduce((sum, count) => sum + count, 0);
  if (n === 0) return null;
  const rank = Math.max(1, Math.ceil(q * n - 1e-9));
  let seen = 0;
  for (let bucket = 0; bucket < counts.length; bucket += 1) {
    seen += counts[bucket] ?? 0;
    if (seen >= rank) return LATENCY_EDGES_MS[bucket] ?? Number.POSITIVE_INFINITY;
  }
  return Number.POSITIVE_INFINITY;
}
