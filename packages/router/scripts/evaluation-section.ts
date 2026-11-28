// The README's evaluation section (plan 05-04, D-16, D-17, D-19, LAB-05): pure markdown, built from
// the committed reports, digests.json, the night's stamps and the live figure, and nothing else, so a
// repo test can rebuild it byte for byte from committed files. `npm run eval` splices it between the
// two markers; the rest of the README is not this module's.
//
// Every number is labeled: the caption names the computer, the browser, both models, the night and
// the commit; each table repeats the computer and the Nano version; every rate carries its n and, as
// a share, its 95% interval; a zero reads "observed 0 in n"; a figure with no n to score reads so in
// words, never as 0%. Policy names and measure labels are the lab's (05-UI-SPEC §11, §22 item 15),
// and every figure goes through the lab's one formatter, so a judge reads the same words and digits
// in both places.

import {
  formatCount,
  formatInterval,
  formatPercent,
  formatSeconds,
  formatUsdMicro,
  plural,
} from '../src/lab/format.ts';
import { LAB_POLICY } from '../src/lab/lab-root.ts';
import { POLICY_LABELS, POLICY_ORDER } from '../src/lab/names.ts';
import { type OutcomeRow, outcomeRow } from '../src/lab/outcome.ts';
import type { EvalDigests } from '../src/lab/pack.ts';
import { isCovered, type MeasuredReport, type RunName, type StampsFile } from '../src/lab/pairs.ts';
import {
  LAB_CONVENTION,
  type Latency,
  type Proportion,
  SDK_BASELINE_CONVENTION,
} from '../src/lab/report.ts';
import { wilson } from '../src/metrics/stats.ts';
import type { PolicyName } from '../src/runtime/policies.ts';

export const EVALUATION_START = '<!-- ratchet:evaluation:start -->';
export const EVALUATION_END = '<!-- ratchet:evaluation:end -->';

// Invisible on GitHub; tells a reader of the source where the section comes from.
const GENERATED =
  '<!-- Written by `npm run eval` from the recordings; `npm run verify` fails when it differs. Do not edit by hand. -->';

// The live time-to-category measurement (D-18), written by scripts/live-figure.ts with the versions
// it read from this machine's disk, never by driving Chrome.
export type LiveFigure = {
  measure: string;
  route: string;
  medianMs: number;
  n: number;
  // When it was measured, as an ISO 8601 UTC time.
  measuredAt: string;
  where: string;
  caveats: string[];
  // When the versions below were read from disk.
  stampsReadAt: string;
  stamps: {
    chrome: string;
    chromeFileTime: string;
    nano: string;
    nanoBase: string;
    nanoFileTime: string;
    macos: string;
    model: string;
  };
  // True only when Chrome's and the model's files both predate the measurement.
  versionsKnown: boolean;
};

const filled = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isTime = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  !Number.isNaN(Date.parse(value));
// A time, or '' where the disk held nothing to read (no on-device model).
const isTimeOrNone = (value: unknown): value is string => value === '' || isTime(value);

// The live figure file as a value, built field by field, or a refusal naming the file only.
export function parseLiveFigure(text: string): LiveFigure {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SectionRefusal('live-figure.json is not JSON');
  }
  const figure = (typeof value === 'object' && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const stamps = (
    typeof figure.stamps === 'object' && figure.stamps !== null ? figure.stamps : {}
  ) as Record<string, unknown>;
  const { measure, route, medianMs, n, measuredAt, where, caveats, stampsReadAt, versionsKnown } =
    figure;
  const valid =
    filled(measure) &&
    filled(route) &&
    typeof medianMs === 'number' &&
    Number.isFinite(medianMs) &&
    medianMs > 0 &&
    typeof n === 'number' &&
    Number.isSafeInteger(n) &&
    n > 0 &&
    isTime(measuredAt) &&
    filled(where) &&
    Array.isArray(caveats) &&
    caveats.every(filled) &&
    isTime(stampsReadAt) &&
    typeof versionsKnown === 'boolean' &&
    filled(stamps.chrome) &&
    isTime(stamps.chromeFileTime) &&
    typeof stamps.nano === 'string' &&
    typeof stamps.nanoBase === 'string' &&
    isTimeOrNone(stamps.nanoFileTime) &&
    filled(stamps.macos) &&
    filled(stamps.model);
  if (!valid) throw new SectionRefusal('live-figure.json is not a live figure');
  return {
    measure,
    route,
    medianMs,
    n,
    measuredAt,
    where,
    caveats: [...caveats],
    stampsReadAt,
    stamps: {
      chrome: stamps.chrome as string,
      chromeFileTime: stamps.chromeFileTime as string,
      nano: stamps.nano as string,
      nanoBase: stamps.nanoBase as string,
      nanoFileTime: stamps.nanoFileTime as string,
      macos: stamps.macos as string,
      model: stamps.model as string,
    },
    versionsKnown,
  };
}

// A report file's base name, and the key of the reports map.
export const reportKey = (policy: PolicyName, run: RunName): string => `${policy}-${run}`;

export type SectionInput = {
  // The measured reports by reportKey: every coverage pair's.
  reports: ReadonlyMap<string, MeasuredReport>;
  digests: EvalDigests;
  stamps: { start: StampsFile | null; end: StampsFile | null };
  liveFigure: LiveFigure | null;
};

// The run a policy answers the 300 tickets in, in arrival order: its own recording of them.
const ARRIVAL_RUNS = ['stream', 'zeroshot', 'inattentive'] as const satisfies readonly RunName[];

export function arrivalRun(policy: PolicyName): RunName {
  const run = ARRIVAL_RUNS.find((candidate) => isCovered(policy, candidate));
  if (run === undefined) throw new Error(`evaluation: ${policy} has no arrival-order run`);
  return run;
}

class SectionRefusal extends Error {
  constructor(message: string) {
    super(`evaluation: ${message}`);
    this.name = 'SectionRefusal';
  }
}

function reportOf(input: SectionInput, policy: PolicyName, run: RunName): MeasuredReport {
  const report = input.reports.get(reportKey(policy, run));
  if (report === undefined) throw new SectionRefusal(`no report for ${policy} x ${run}`);
  return report;
}

// ---- Labels ----

// What the stamps say, as the caption and the tables print it. A stamp that lacks one refuses: no
// recorded number is printed without its computer and its Nano version.
type Labels = {
  // "Apple M4 (Mac16,12), 16 GB, macOS 26.5.2" and "Apple M4 Mac".
  device: string;
  computer: string;
  chrome: string;
  // "Gemini Nano 2025.8.8.1141" and "… (base v3Nano 2025.06.30.1229)".
  nano: string;
  nanoWithBase: string;
  span: string;
};

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

function dayParts(iso: string): { month: string; day: number; year: number } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) throw new SectionRefusal('a stamp time is not a date');
  return { month: MONTH.format(date), day: date.getUTCDate(), year: date.getUTCFullYear() };
}

// "Nov 21, 2026", in UTC: the price date and the measurement's day.
export function utcDay(iso: string): string {
  const { month, day, year } = dayParts(iso);
  return `${month} ${day}, ${year}`;
}

// "Nov 21–22, 2026", or "Nov 30 – Dec 1, 2026", in UTC.
function utcSpan(start: string, end: string): string {
  const a = dayParts(start);
  const b = dayParts(end);
  if (a.year !== b.year) return `${utcDay(start)} – ${utcDay(end)}`;
  if (a.month !== b.month) return `${a.month} ${a.day} – ${b.month} ${b.day}, ${b.year}`;
  if (a.day !== b.day) return `${a.month} ${a.day}–${b.day}, ${a.year}`;
  return utcDay(start);
}

function labelsOf(stamps: SectionInput['stamps']): Labels {
  const { start, end } = stamps;
  const device = start?.device ?? null;
  if (start === null || device === null) throw new SectionRefusal('the stamps name no computer');
  if (start.chrome === null) throw new SectionRefusal('the stamps name no browser');
  if (start.nanoVersion === null)
    throw new SectionRefusal('the stamps name no Gemini Nano version');
  if (start.at === null || end?.at == null)
    throw new SectionRefusal("the stamps carry no night's times");
  const gigabytes = Math.round(device.memBytes / 2 ** 30);
  const nano = `Gemini Nano ${start.nanoVersion}`;
  return {
    device: `${device.cpu} (${device.model}), ${gigabytes} GB, macOS ${device.macos}`,
    computer: `${device.cpu} Mac`,
    chrome: start.chrome,
    nano,
    nanoWithBase: start.nanoBase === null ? nano : `${nano} (base ${start.nanoBase})`,
    span: utcSpan(start.at, end.at),
  };
}

// The line under every table's heading: what the numbers are and where they were recorded.
function recordedOn(labels: Labels, what: string): string {
  return `_Recorded on the ${labels.computer} with ${labels.nano} · ${what}._`;
}

// ---- Cells ----

// A share: "{pct} · {k} of {n} · likely {lo}–{hi}%"; a zero "observed 0 in {n}" with its interval;
// below ten tickets the count alone, as the formatter rules; with nothing to score, the words given.
function share(k: number, n: number, none: string, ci?: readonly [number, number]): string {
  if (n === 0) return none;
  if (n < 10) return `${formatCount(k)} of ${formatCount(n)}`;
  const interval = formatInterval(ci ?? wilson(k, n));
  if (k === 0) return `observed 0 in ${formatCount(n)} · ${interval}`;
  return `${formatPercent(k, n)} · ${formatCount(k)} of ${formatCount(n)} · ${interval}`;
}

const proportionCell = (group: Proportion, none: string): string =>
  share(group.agree, group.n, none, group.ci);

const NO_DEVICE_ANSWERS = 'no on-device answers (n = 0)';

// Tickets whose shown answer came from the device: Gemini Nano's, or similar past tickets' vote.
const answeredOnDevice = (report: MeasuredReport): number =>
  report.series.filter((point) => point.source === 'on_device' || point.source === 'vote').length;

// With n = 0: a policy that never answered on the device had nothing to score; one that did (similar
// past tickets, which no trust test scores) had nothing scored, as the lab says.
const unscored = (report: MeasuredReport): string =>
  answeredOnDevice(report) === 0
    ? 'no on-device answers to score (n = 0)'
    : 'nothing scored (n = 0)';

// A count out of the tickets it could have happened on: "22 of 85", or "observed 0 in 85".
function outOf(count: number, n: number): string {
  return count === 0
    ? `observed 0 in ${formatCount(n)}`
    : `${formatCount(count)} of ${formatCount(n)}`;
}

const wrongCell = ({ silentWrong }: OutcomeRow): string =>
  share(silentWrong.agree, silentWrong.n, NO_DEVICE_ANSWERS, silentWrong.ci);

function callsCell(row: OutcomeRow): string {
  const { made, byKind } = row.calls;
  const parts = [
    ...(byKind.triage > 0 ? [`${formatCount(byKind.triage)} triage`] : []),
    ...(byKind.shadow > 0 ? [plural(byKind.shadow, 'double-check', 'double-checks')] : []),
    ...(byKind.cue > 0 ? [plural(byKind.cue, 'urgency check', 'urgency checks')] : []),
  ];
  return parts.length === 0
    ? `${formatCount(made)} made`
    : `${formatCount(made)} made: ${parts.join(', ')}`;
}

const BASELINE_CELL = 'the comparison for the others';

function comparedCell(policy: PolicyName, row: OutcomeRow): string {
  const { avoided } = row.calls;
  if (policy === 'always-cloud') return BASELINE_CELL;
  if (avoided > 0) return `${formatCount(avoided)} fewer`;
  if (avoided < 0) return `${formatCount(-avoided)} more`;
  return 'as many';
}

// "about $0.06 less", or "less than $0.01 more": an estimate, signed in words.
function savingsCell(policy: PolicyName, row: OutcomeRow): string {
  if (policy === 'always-cloud') return BASELINE_CELL;
  const micro = row.calls.avoidedMicro;
  if (micro === null) return 'estimated cost not available';
  const direction = micro < 0 ? 'more' : 'less';
  const usd = formatUsdMicro(Math.abs(micro));
  if (usd === '$0') return 'about the same';
  return usd.startsWith('less than') ? `${usd} ${direction}` : `about ${usd} ${direction}`;
}

// A recorded time: "6.99 s median · 9 in 10 within 8.91 s (n=296)".
function timing(latency: Latency, none: string): string {
  if (latency.n === 0 || latency.p50 === null || latency.p90 === null) return none;
  return `${formatSeconds(latency.p50, 2)} median · 9 in 10 within ${formatSeconds(latency.p90, 2)} (n=${formatCount(latency.n)})`;
}

// ---- Markdown ----

const escapeCell = (text: string): string => text.replaceAll('|', '\\|');

// A cell's width in characters. Every character the section prints is one column wide.
const widthOf = (text: string): number => [...text].length;

// A table laid out as the repo's formatter lays it out (Biome formats Markdown), so `npm run lint`
// never rewrites what eval wrote: every column as wide as its widest cell, cells padded on the right,
// and the rule under the head drawn in dashes across each column.
function table(head: readonly string[], rows: readonly (readonly string[])[]): string {
  const cells = [head, ...rows].map((row) => row.map(escapeCell));
  const widths = head.map((_, column) =>
    Math.max(3, ...cells.map((row) => widthOf(row[column] ?? ''))),
  );
  const pad = (text: string, width: number): string =>
    `${text}${' '.repeat(width - widthOf(text))}`;
  const line = (row: readonly string[]) =>
    `| ${widths.map((width, column) => pad(row[column] ?? '', width)).join(' | ')} |`;
  const [first = [], ...rest] = cells;
  return [line(first), line(widths.map((width) => '-'.repeat(width))), ...rest.map(line)].join(
    '\n',
  );
}

// ---- The section ----

type PolicyRow = { policy: PolicyName; report: MeasuredReport; row: OutcomeRow };

function policyRows(input: SectionInput): PolicyRow[] {
  const baseline = reportOf(input, 'always-cloud', 'stream');
  return POLICY_ORDER.map((policy) => {
    const report = reportOf(input, policy, arrivalRun(policy));
    return { policy, report, row: outcomeRow(report, { baseline }) };
  });
}

function caption(input: SectionInput, labels: Labels): string[] {
  const { head, dirty } = input.digests.sourceCommit;
  const commit = `\`${head.slice(0, 7)}\`${dirty ? ' (with changes not yet committed)' : ''}`;
  return [
    `Every number in this section comes from Ratchet's recorded replay: the answers Gemini Nano and Gemini in the cloud gave on 300 synthetic support tickets and 30 held-out ones on the night of ${labels.span} (UTC), played back through Ratchet's router. They are recorded, not live.`,
    `Recorded on an ${labels.device}, in ${labels.chrome}, with ${labels.nanoWithBase} on the device and \`${LAB_POLICY.cloudModelId}\` at thinking level ${LAB_POLICY.thinkingLevel} in the cloud. Regenerated by \`npm run eval\` at commit ${commit}.`,
    `How the replay works: ${LAB_CONVENTION} ${SDK_BASELINE_CONVENTION}`,
  ];
}

function outcomesTable(rows: readonly PolicyRow[], labels: Labels): string[] {
  return [
    '### Outcomes by policy',
    recordedOn(labels, '300 tickets in arrival order'),
    table(
      [
        'Policy',
        'Local share',
        'Triage matched',
        'Urgency matched',
        'Wrong on the device',
        'Shown below high, unchecked',
      ],
      rows.map(({ policy, report, row }) => [
        POLICY_LABELS[policy],
        share(row.local.count, row.local.n, 'no tickets'),
        proportionCell(row.groups.triage, unscored(report)),
        proportionCell(row.groups.urgency, unscored(report)),
        wrongCell(row),
        outOf(row.cue.unchecked, row.cue.fired),
      ]),
    ),
  ];
}

function callsTable(rows: readonly PolicyRow[], labels: Labels, priceDate: string): string[] {
  return [
    '### Cloud calls and time to first answer by policy',
    recordedOn(labels, '300 tickets in arrival order'),
    table(
      [
        'Policy',
        'Cloud calls',
        'Compared with Always cloud',
        `Savings, estimated at list price on ${priceDate}`,
        'Time to first answer, routed to the device',
        'Time to first answer, routed to the cloud',
      ],
      rows.map(({ policy, row }) => [
        POLICY_LABELS[policy],
        callsCell(row),
        comparedCell(policy, row),
        savingsCell(policy, row),
        timing(row.latency.local, 'observed 0 tickets'),
        timing(row.latency.cloud, 'observed 0 tickets'),
      ]),
    ),
  ];
}

// The night's price date, from the reports: every report is priced on the stamps' start.
function priceDateOf(rows: readonly PolicyRow[]): string {
  const at = rows[0]?.report.cloud.pricedAt ?? null;
  if (at === null || rows.some((item) => item.report.cloud.pricedAt !== at))
    throw new SectionRefusal('the reports carry no single price date');
  return utcDay(at);
}

// The section between the markers, ending with a newline.
export function evaluationSection(input: SectionInput): string {
  const labels = labelsOf(input.stamps);
  const rows = policyRows(input);
  const blocks = [
    GENERATED,
    ...caption(input, labels),
    ...outcomesTable(rows, labels),
    ...callsTable(rows, labels, priceDateOf(rows)),
  ];
  return `${blocks.join('\n\n')}\n`;
}

// Where the markers are: each exactly once, the start before the end.
function markers(readme: string): { from: number; to: number } {
  const from = readme.indexOf(EVALUATION_START);
  const to = readme.indexOf(EVALUATION_END);
  if (
    from === -1 ||
    to === -1 ||
    to < from ||
    readme.indexOf(EVALUATION_START, from + 1) !== -1 ||
    readme.indexOf(EVALUATION_END, to + 1) !== -1
  )
    throw new Error('README: the evaluation markers are missing, repeated or out of order');
  return { from: from + EVALUATION_START.length, to };
}

// What the README holds between its markers.
export function sectionOf(readme: string): string {
  const { from, to } = markers(readme);
  return readme.slice(from, to).replace(/^\n/, '');
}

// The README with the section between its markers, and every byte outside them as it was.
export function spliceSection(readme: string, section: string): string {
  const { from, to } = markers(readme);
  return `${readme.slice(0, from)}\n${section}${readme.slice(to)}`;
}
