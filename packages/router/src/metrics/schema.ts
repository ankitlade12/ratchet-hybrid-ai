// Counter schema v1 (D-22, research "Recommended counter schema v1"): the one list of team metric
// keys, their per-write caps, the latency histogram's edges and the version `v`. The deltas, the
// generated Firestore rules block and the dashboard all read it, so they cannot drift apart.
// Pure data: no Firebase, DOM or Node import. Keys are flat integers; each hour of a team is two
// documents, `hours` and `hourDetail`, because the rules' expression budget fits at most about 37
// counter keys per document write (Pitfall 1), and the generator keeps each under 30.
//
// Renaming or removing a key after the first deployed flush needs a v2 read beside v1 for 30 days;
// adding one changes the generated rules and the parity test.

export const COUNTER_SCHEMA_VERSION = 1;

// teams/{t}/hours/{yyyymmddHH}: the population, who answered, agreement, how tickets were
// finalized, cloud calls, cost and privacy (29 counters).
export const HOURS_KEYS = [
  // Reviewed tickets (counted once, at their first finalization, D-23) and the Local only ones.
  'reviewed',
  'localOnly',
  // Who gave the shown answer: Nano verified (the local-share numerator), Nano unverified, cloud.
  'byNanoV',
  'byNanoU',
  'byCloud',
  // Triage agreement with the final label, by answerer; n is the matching by* key.
  'triAgNanoV',
  'triAgNanoU',
  'triAgCloud',
  // Urgency agreement and disagreement, explicit labels only (TRUST-05), by answerer.
  'urgAgNanoV',
  'urgDisNanoV',
  'urgAgNanoU',
  'urgDisNanoU',
  'urgAgCloud',
  'urgDisCloud',
  // How the review finalized; copied = reviewed − confirmed − corrected.
  'finConfirmed',
  'finCorrected',
  // Cloud calls made, by SendKind, and the calls a cloud-only setup would make.
  'callTriage',
  'callShadow',
  'callCue',
  'callDraft',
  'baseTriage',
  'baseDraft',
  // Estimated cost of the calls made and of the baseline, integer micro-USD at list price.
  'costMicro',
  'baseCostMicro',
  // Reviewed tickets whose text never left the device, at review.
  'neverSent',
  // After review: text later sent, check results that differed, urgency raised, revisions.
  'afterSent',
  'afterDiffered',
  'afterUrgRaised',
  'afterRevised',
] as const;

// The latency histogram's bucket edges in ms (D-26): bucket i holds times below edge i, and the
// last bucket everything from 12 s up, so 9 buckets straddle both tiers' recorded p50 and p95.
export const LATENCY_EDGES_MS = [1000, 2000, 3000, 4000, 5000, 6000, 8000, 12000] as const;
export const LATENCY_BUCKETS = LATENCY_EDGES_MS.length + 1;

// teams/{t}/hourDetail/{yyyymmddHH}: drafts by tier, and the two paste-to-category histograms
// (26 counters).
export const HOUR_DETAIL_KEYS = [
  'drShownDev',
  'drShownCloud',
  'drCopiedDev',
  'drCopiedCloud',
  'drLightDev',
  'drLightCloud',
  'drRegenDev',
  'drRegenCloud',
  'latDev0',
  'latDev1',
  'latDev2',
  'latDev3',
  'latDev4',
  'latDev5',
  'latDev6',
  'latDev7',
  'latDev8',
  'latCloud0',
  'latCloud1',
  'latCloud2',
  'latCloud3',
  'latCloud4',
  'latCloud5',
  'latCloud6',
  'latCloud7',
  'latCloud8',
] as const;

export type HoursKey = (typeof HOURS_KEYS)[number];
export type HourDetailKey = (typeof HOUR_DETAIL_KEYS)[number];
export type CounterKey = HoursKey | HourDetailKey;
export type CounterPart = 'hours' | 'hourDetail';

// The keys of each part, in schema order: the document, its deltas and the rules all use it.
export const PART_KEYS = { hours: HOURS_KEYS, hourDetail: HOUR_DETAIL_KEYS } as const;
export const COUNTER_PARTS: readonly CounterPart[] = ['hours', 'hourDetail'];

// One hour's deltas for both documents: every key, integers only.
export type PartDeltas = {
  hours: Record<HoursKey, number>;
  hourDetail: Record<HourDetailKey, number>;
};

// The most one write may add to a key (research D-18): far above one device's realistic hour, and
// the replay never writes. A delta above its cap is sent in several writes (Pitfall 2).
const TICKETS = 240;
const REPEATED = 960;
const DRAFT_CALLS = 1200;
const MICRO_USD = 50_000_000;
const REPEATED_KEYS: ReadonlySet<CounterKey> = new Set([
  'callTriage',
  'afterRevised',
  'drRegenDev',
  'drRegenCloud',
]);

function capOf(key: CounterKey): number {
  if (key === 'costMicro' || key === 'baseCostMicro') return MICRO_USD;
  if (key === 'callDraft') return DRAFT_CALLS;
  return REPEATED_KEYS.has(key) ? REPEATED : TICKETS;
}

export const CAPS: Readonly<Record<CounterKey, number>> = Object.fromEntries(
  [...HOURS_KEYS, ...HOUR_DETAIL_KEYS].map((key) => [key, capOf(key)]),
) as Record<CounterKey, number>;

// The zero deltas of one part, every key present.
export function zeroPart<P extends CounterPart>(part: P): PartDeltas[P] {
  return Object.fromEntries(PART_KEYS[part].map((key) => [key, 0])) as PartDeltas[P];
}

export function zeroDeltas(): PartDeltas {
  return { hours: zeroPart('hours'), hourDetail: zeroPart('hourDetail') };
}

// Which latency bucket a time falls in: the first edge it is below, else the last bucket.
export function latencyBucket(ms: number): number {
  const index = LATENCY_EDGES_MS.findIndex((edge) => ms < edge);
  return index === -1 ? LATENCY_EDGES_MS.length : index;
}

// Whether any key of the part is non-zero.
export function partHasCounts(values: Readonly<Record<string, number>>): boolean {
  return Object.values(values).some((value) => value !== 0);
}
