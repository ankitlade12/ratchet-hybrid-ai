// The replay report (plan 02-18, D-45, ROUTE-01). One replayed TicketEvent stream becomes the
// learning-curve report: a per-ticket series with the rolling-50 local share and triage agreement,
// per-group agreement with n and a 95% Wilson interval, shadow and cue checks, demotions with their
// recoveries, and answer latency by route. Nothing here reads anything but the events, the ticket
// IDs whose cue fired and the run's provenance.
//
// The honesty rules (02-CONTEXT "Specific Ideas") are built in: every share carries its n and
// interval, a zero reads `observed 0 in n`, an empty count has rate null rather than NaN, and every
// report says it replays recorded outputs.
import {
  AGENT_THINK_MS,
  type Category,
  type FieldGroup,
  isUncheckedDowngrade,
  POLICIES,
  type PolicyName,
  type Route,
  type Source,
  type TicketEvent,
  type TriageAnswer,
  triageAgrees,
  type Urgency,
  type UrgencyState,
  urgencyAgrees,
} from '../src/index.ts';

// The rolling window, in tickets, of the series' local share and triage agreement.
export const WINDOW = 50;

export const LAB_CONVENTION =
  'Recorded outputs replayed in virtual time, not live calls. The replay feeds the next ticket ' +
  'once the device lane is idle (plan 02-11), so no ticket queues behind the one before it, and ' +
  `the simulated agent decides ${AGENT_THINK_MS / 1000} s after each ticket's triage settles. ` +
  "Latency runs from a ticket's arrival to its first shown answer, under that answer's route.";

// The SDK baseline's one timing difference (T-02-36): every other route abandons a device call at
// the router's 20 s triage watchdog.
const SDK_BASELINE_CONVENTION =
  " This baseline's device calls run with no 20 s triage watchdog, as the SDK's PREFER_ON_DEVICE " +
  'sets no on-device timeout, so a slow Nano answer is waited for and counted at its latency.';

function labConventionFor(policy: string): string {
  const preset = Object.hasOwn(POLICIES, policy) ? POLICIES[policy as PolicyName] : null;
  return preset?.config.route === 'prefer-device'
    ? `${LAB_CONVENTION}${SDK_BASELINE_CONVENTION}`
    : LAB_CONVENTION;
}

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

type TrustGroup = Exclude<FieldGroup, 'draft'>;

export type Demotion = {
  group: TrustGroup;
  category: Category;
  demotedAt: number;
  recoveredAt: number | null;
};

// One pass's measures. A report is its headline pass with the run's meta; a fixed-bank pass's
// report adds its accuracy against gold and the stream phase that built its bank (WR-09).
export type PassReport = {
  series: SeriesPoint[];
  groups: Record<TrustGroup, Proportion>;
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

export type GoldAccuracy = { basis: string; triage: Proportion; urgency: Proportion };

export type Report = { meta: ReportMeta } & PassReport & {
    accuracy?: GoldAccuracy;
    streamPhase?: { run: string } & PassReport;
  };

// The 95% Wilson score interval (research code example, standard formula). Its bounds are exactly
// 0 at k = 0 and exactly 1 at k = n, so rounding never moves them.
export function wilson(k: number, n: number, z = 1.96): Interval {
  if (!Number.isInteger(k) || !Number.isInteger(n) || k < 0 || k > n)
    throw new RangeError(`wilson: counts must be integers with 0 <= k <= n, got ${k} of ${n}`);
  if (n === 0) return [0, 1];
  const share = k / n;
  const z2 = z * z;
  const centre = share + z2 / (2 * n);
  const half = z * Math.sqrt((share * (1 - share)) / n + z2 / (4 * n * n));
  const scale = 1 + z2 / n;
  return [k === 0 ? 0 : (centre - half) / scale, k === n ? 1 : (centre + half) / scale];
}

// A share as a reader sees it: the count, its n and the interval, or `observed 0 in n`.
export function formatRate(k: number, n: number): string {
  const [lo, hi] = wilson(k, n);
  if (k === 0) return `observed 0 in ${n}`;
  return `${k}/${n} (${percent(k / n)}, 95% CI ${percent(lo)} to ${percent(hi)})`;
}

function percent(share: number): string {
  return `${(100 * share).toFixed(1)}%`;
}

function proportion(agree: number, n: number): Proportion {
  return { agree, n, rate: n === 0 ? null : agree / n, ci: wilson(agree, n) };
}

type Of<T extends TicketEvent['type']> = Extract<TicketEvent, { type: T }>;

// What the agent decided on: the last answer before finalize, with any urgency.state since and a
// cue check's urgency, the way lab-root's `shown` follows them. A later agent confirmation never
// hides what was displayed before it.
type Display = { source: Source | 'vote' | 'none'; urgency: Urgency | null; state: UrgencyState };

type TicketFacts = {
  ticketId: string;
  last: Of<'answer'> | undefined;
  local: boolean;
  shadowEligible: boolean;
  shadowSampled: boolean;
  display: Display;
  outcomes: Of<'trust.updated'>[];
  latency: { route: Route; ms: number } | null;
};

// The local share's rule: a verified answer on the local route from Nano or the example vote, so
// the ticket's text stayed on the device.
export function answeredLocally(answer: {
  route: Route | null;
  source: Source | 'vote' | 'none';
  verified: boolean;
}): boolean {
  return (
    answer.route === 'local' &&
    answer.verified &&
    (answer.source === 'on_device' || answer.source === 'vote')
  );
}

function factsOf(ticketId: string, events: readonly TicketEvent[]): TicketFacts {
  const answers = events.filter((event): event is Of<'answer'> => event.type === 'answer');
  const last = answers.at(-1);
  const received = events.find((event): event is Of<'received'> => event.type === 'received');
  const shown = answers.find((event) => event.source !== 'none');
  const local = last !== undefined && answeredLocally(last);
  // The router samples only these (runtime/router.ts): an accepted on-device answer on the local
  // route for a ticket that is not local-only.
  const shadowEligible =
    local && last?.source === 'on_device' && received !== undefined && !received.localOnly;
  return {
    ticketId,
    last,
    local,
    shadowEligible,
    shadowSampled:
      shadowEligible &&
      events.some((event) => event.type === 'check.queued' && event.kind === 'shadow'),
    display: decidedOn(events),
    outcomes: events.filter(
      (event): event is Of<'trust.updated'> => event.type === 'trust.updated',
    ),
    latency:
      received === undefined || shown === undefined
        ? null
        : { route: shown.route, ms: shown.at - received.at },
  };
}

function decidedOn(events: readonly TicketEvent[]): Display {
  let display: Display = { source: 'none', urgency: null, state: 'as_answered' };
  for (const event of events) {
    if (event.type === 'finalized') break;
    if (event.type === 'answer') {
      display = {
        source: event.source,
        urgency: event.answer?.urgency ?? null,
        state: event.urgencyState,
      };
    } else if (event.type === 'urgency.state') {
      display = { ...display, state: event.state };
    } else if (
      event.type === 'check.done' &&
      event.kind === 'cue' &&
      event.urgency !== null &&
      display.urgency !== null
    ) {
      display = { ...display, urgency: event.urgency };
    }
  }
  return display;
}

// Tickets in the order the stream first mentions them, each with its own events.
function byTicket(events: readonly TicketEvent[]): TicketFacts[] {
  const tickets = new Map<string, TicketEvent[]>();
  for (const event of events) {
    const list = tickets.get(event.ticketId);
    if (list === undefined) tickets.set(event.ticketId, [event]);
    else list.push(event);
  }
  return [...tickets].map(([ticketId, list]) => factsOf(ticketId, list));
}

function series(tickets: readonly TicketFacts[]): SeriesPoint[] {
  let bound: number | null = null;
  let trustN = 0;
  return tickets.map((ticket, index) => {
    const triage = ticket.outcomes.filter((outcome) => outcome.group === 'triage').at(-1);
    if (triage !== undefined) {
      bound = triage.bound;
      trustN = triage.n;
    }
    const window = tickets.slice(Math.max(0, index - WINDOW + 1), index + 1);
    const outcomes = window.flatMap((item) =>
      item.outcomes.filter((outcome) => outcome.group === 'triage'),
    );
    return {
      index,
      ticketId: ticket.ticketId,
      route: ticket.last?.route ?? null,
      source: ticket.last?.source ?? 'none',
      verified: ticket.last?.verified ?? false,
      localShare50: window.filter((item) => item.local).length / window.length,
      triageBound: bound,
      triageN: trustN,
      triageAgree50: proportion(
        outcomes.filter((outcome) => outcome.agree).length,
        outcomes.length,
      ),
    };
  });
}

function agreement(tickets: readonly TicketFacts[], group: TrustGroup): Proportion {
  const outcomes = tickets.flatMap((ticket) =>
    ticket.outcomes.filter((outcome) => outcome.group === group),
  );
  return proportion(outcomes.filter((outcome) => outcome.agree).length, outcomes.length);
}

// A category's demotion opens when it enters its group's demoted list and closes when it leaves.
// Indices are series indices, so a demotion reads as "at ticket i".
function demotions(tickets: readonly TicketFacts[]): Demotion[] {
  const found: Demotion[] = [];
  const current: Record<TrustGroup, Category[]> = { triage: [], urgency: [] };
  tickets.forEach((ticket, index) => {
    for (const outcome of ticket.outcomes) {
      if (outcome.group === 'draft') continue;
      const { group, demoted } = outcome;
      for (const category of demoted)
        if (!current[group].includes(category))
          found.push({ group, category, demotedAt: index, recoveredAt: null });
      for (const category of current[group])
        if (!demoted.includes(category)) {
          const open = found.findLast(
            (item) =>
              item.group === group && item.category === category && item.recoveredAt === null,
          );
          if (open !== undefined) open.recoveredAt = index;
        }
      current[group] = [...demoted];
    }
  });
  return found;
}

// The spike's ceil-rank quantile (metrics.mjs), with null in place of its NaN for no values.
function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] ?? null;
}

function latency(tickets: readonly TicketFacts[], route: Route): Latency {
  const sorted = tickets
    .flatMap((ticket) => (ticket.latency?.route === route ? [ticket.latency.ms] : []))
    .sort((a, b) => a - b);
  return { n: sorted.length, p50: quantile(sorted, 0.5), p90: quantile(sorted, 0.9) };
}

export const GOLD_ACCURACY_BASIS =
  "Each ticket's last shown answer, scored against gold by the agreement rules (TRUST-01): the " +
  'triage by category and fields, the urgency as displayed, a cue check included. Every ticket of ' +
  'the fixed-bank pass counts, and one shown no answer disagrees. That pass finalizes nothing, so ' +
  'it has no trust outcomes.';

// Frozen-set accuracy (WR-09): the agreement of a pass that learns nothing, from the same events
// and the tickets' gold labels.
export function goldAccuracy(
  events: readonly TicketEvent[],
  gold: ReadonlyMap<string, TriageAnswer>,
): GoldAccuracy {
  let triage = 0;
  let urgency = 0;
  for (const [ticketId, label] of gold) {
    const own = events.filter((event) => event.ticketId === ticketId);
    const shown = own.filter((event): event is Of<'answer'> => event.type === 'answer').at(-1);
    const displayed = decidedOn(own).urgency;
    if (shown?.answer != null && triageAgrees(shown.answer, label)) triage += 1;
    if (displayed !== null && urgencyAgrees(displayed, label.urgency)) urgency += 1;
  }
  return {
    basis: GOLD_ACCURACY_BASIS,
    triage: proportion(triage, gold.size),
    urgency: proportion(urgency, gold.size),
  };
}

export function buildReport(
  events: readonly TicketEvent[],
  meta: ReportInputMeta,
  cueFired: ReadonlySet<string>,
): Report {
  const tickets = byTicket(events);
  const count = (keep: (event: TicketEvent) => boolean) => events.filter(keep).length;
  const eligible = tickets.filter((ticket) => ticket.shadowEligible).length;
  const sampled = tickets.filter((ticket) => ticket.shadowSampled).length;
  const errors = events.filter((event): event is Of<'error.bug'> => event.type === 'error.bug');
  const misses = errors.filter((event) => event.error.name === 'RecordingMiss').length;
  return {
    meta: { ...meta, adapter: 'recorded', labConvention: labConventionFor(meta.policy) },
    series: series(tickets),
    groups: { triage: agreement(tickets, 'triage'), urgency: agreement(tickets, 'urgency') },
    shadow: {
      eligible,
      sampled,
      rate: eligible === 0 ? null : sampled / eligible,
      ci: wilson(sampled, eligible),
      done: count((event) => event.type === 'check.done' && event.kind === 'shadow'),
      changed: count(
        (event) =>
          event.type === 'check.done' && event.kind === 'shadow' && event.result === 'changed',
      ),
    },
    cue: {
      fired: tickets.filter((ticket) => cueFired.has(ticket.ticketId)).length,
      queued: count((event) => event.type === 'check.queued' && event.kind === 'cue'),
      unverified: tickets.filter((ticket) => ticket.display.state === 'high_unverified').length,
      raised: count(
        (event) =>
          event.type === 'check.done' && event.kind === 'cue' && event.result === 'changed',
      ),
      uncheckedDowngrades: tickets.filter(({ ticketId, display }) => {
        const displayed = display.urgency;
        return (
          displayed !== null &&
          isUncheckedDowngrade({
            cueFired: cueFired.has(ticketId),
            displayed,
            state: display.state,
            source: display.source,
          })
        );
      }).length,
    },
    demotions: demotions(tickets),
    latency: { local: latency(tickets, 'local'), cloud: latency(tickets, 'cloud') },
    misses,
    bugs: errors.length - misses,
  };
}
