// The replay report (D-45, ROUTE-01). Not implemented yet: plan 02-18 Task 1 writes the tests
// first, against these shapes.
import type { Category, FieldGroup, Route, Source, TicketEvent } from '../src/index.ts';

export type Interval = [number, number];
export type Proportion = { agree: number; n: number; rate: number | null; ci: Interval };
export type Latency = { n: number; p50: number | null; p90: number | null };

export type ReportMeta = {
  policy: string;
  run: string;
  adapter: 'recorded';
  chrome: string;
  nano: string;
  lockHash: string | null;
  datasetHash: string | null;
  seed: number;
  shuffleSeed: number | null;
  passes: { run: string; tickets: number; fixedBank: boolean }[];
  labConvention: string;
};
export type ReportInputMeta = Omit<ReportMeta, 'adapter' | 'labConvention'>;

export type SeriesPoint = {
  index: number;
  ticketId: string;
  route: Route | null;
  source: Source | 'vote' | 'none';
  verified: boolean;
  localShare50: number;
  triageBound: number | null;
  triageN: number;
  triageAgree50: Proportion;
};

export type Demotion = {
  group: Exclude<FieldGroup, 'draft'>;
  category: Category;
  demotedAt: number;
  recoveredAt: number | null;
};

export type Report = {
  meta: ReportMeta;
  series: SeriesPoint[];
  groups: { triage: Proportion; urgency: Proportion };
  shadow: {
    eligible: number;
    sampled: number;
    rate: number | null;
    ci: Interval;
    done: number;
    changed: number;
  };
  cue: {
    fired: number;
    queued: number;
    unverified: number;
    raised: number;
    uncheckedDowngrades: number;
  };
  demotions: Demotion[];
  latency: { local: Latency; cloud: Latency };
  misses: number;
  bugs: number;
};

export function wilson(_k: number, _n: number): Interval {
  return [0, 0];
}

export function formatRate(_k: number, _n: number): string {
  return '';
}

const UNSET: Proportion = { agree: -1, n: -1, rate: null, ci: [0, 0] };
const NO_LATENCY: Latency = { n: -1, p50: null, p90: null };

export function buildReport(
  _events: readonly TicketEvent[],
  meta: ReportInputMeta,
  _cueFired: ReadonlySet<string>,
): Report {
  return {
    meta: { ...meta, adapter: 'recorded', labConvention: '' },
    series: [],
    groups: { triage: UNSET, urgency: UNSET },
    shadow: { eligible: -1, sampled: -1, rate: null, ci: [0, 0], done: -1, changed: -1 },
    cue: { fired: -1, queued: -1, unverified: -1, raised: -1, uncheckedDowngrades: -1 },
    demotions: [],
    latency: { local: NO_LATENCY, cloud: NO_LATENCY },
    misses: -1,
    bugs: -1,
  };
}
