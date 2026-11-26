// One policy's row of the outcome table (plan 05-01, D-10, D-15): the numbers of one replayed pair
// against Always cloud's replay of the same tickets, from reports alone. Numbers only, no words: the
// lab's sheets and the README print them through format.ts, so the two surfaces cannot disagree. The
// baseline is the always-cloud replay's own measured sends (306 for the 300 tickets: 300 triage calls
// and 6 retries after the 8 s deadline), always-cloud on the stream for every 300-ticket run and
// always-cloud on the held-out tickets for a held-out pair (05-RESEARCH Q3, finding 1).
import { answeredLocally } from '../metrics/stats.ts';
import type { Category } from '../prompts/taxonomy.ts';
import type { LabRecords } from './lab-root.ts';
import type { MeasuredReport } from './pairs.ts';
import { categoryLatency, type Latency, type Proportion, type SilentWrong } from './report.ts';

export type OutcomeRow = {
  // Tickets answered locally (verified, on the device), of the run's tickets.
  local: { count: number; n: number };
  // Nano's agreement with the final answer, with n and the 95% interval.
  groups: { triage: Proportion; urgency: Proportion };
  silentWrong: SilentWrong;
  // Urgency safety: tickets with an urgency cue, how many were shown below high with no cloud check,
  // and how many urgency checks ran in the cloud.
  cue: { fired: number; unchecked: number; checks: number };
  calls: {
    made: number;
    // The calls made by kind: triage, double-checks and urgency checks.
    byKind: { triage: number; shadow: number; cue: number };
    baseline: number;
    // The baseline's calls minus the calls made: negative when a policy made more.
    avoided: number;
    // The estimated list-price difference in micro-USD, or null where a report had no price date.
    avoidedMicro: number | null;
  };
  // Time to first answer, by the route the router chose.
  latency: { local: Latency; cloud: Latency };
  // The recorded time to category, by the tier that produced it.
  categoryLatency: Record<'device' | 'cloud', Latency>;
  // Categories Nano kept missing, at 1-based ticket positions.
  demotions: { group: 'triage' | 'urgency'; category: Category; from: number; to: number | null }[];
  // Accuracy on the 30 held-out tickets with the bank the run finished with, from the frozen pair.
  heldOut: { triage: Proportion; urgency: Proportion; local: { count: number; n: number } } | null;
};

const total = (calls: { triage: number; shadow: number; cue: number }): number =>
  calls.triage + calls.shadow + calls.cue;

const localOf = (report: MeasuredReport) => ({
  count: report.series.filter(answeredLocally).length,
  n: report.series.length,
});

export function outcomeRow(
  report: MeasuredReport,
  input: { baseline: MeasuredReport; frozen?: MeasuredReport; records?: LabRecords },
): OutcomeRow {
  const { baseline, frozen, records } = input;
  const made = total(report.cloud.calls);
  const baseCalls = total(baseline.cloud.calls);
  return {
    local: localOf(report),
    groups: report.groups,
    silentWrong: report.silentWrong,
    cue: {
      fired: report.cue.fired,
      unchecked: report.cue.uncheckedDowngrades,
      checks: report.cloud.calls.cue,
    },
    calls: {
      made,
      byKind: report.cloud.calls,
      baseline: baseCalls,
      avoided: baseCalls - made,
      avoidedMicro:
        baseline.cloud.costMicro === null || report.cloud.costMicro === null
          ? null
          : baseline.cloud.costMicro - report.cloud.costMicro,
    },
    latency: report.latency,
    categoryLatency: records === undefined ? report.categoryLatency : categoryLatency(records),
    demotions: report.demotions.map((item) => ({
      group: item.group,
      category: item.category,
      from: item.demotedAt + 1,
      to: item.recoveredAt === null ? null : item.recoveredAt + 1,
    })),
    heldOut:
      frozen?.accuracy === undefined
        ? null
        : {
            triage: frozen.accuracy.triage,
            urgency: frozen.accuracy.urgency,
            local: localOf(frozen),
          },
  };
}
