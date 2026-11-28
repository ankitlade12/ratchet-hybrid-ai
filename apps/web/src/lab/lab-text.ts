// The lab's words (05-UI-SPEC §11 L1, §19.4). Every phrasing function is pure and tested in Node;
// the TSX only draws what these return. Every value in the playing line comes from the recording
// night's verified stamps, never from a constant, so the line can't say what wasn't recorded.
import {
  formatCount,
  formatInterval,
  formatPercent,
  formatSeconds,
  formatUsdMicro,
  type Latency,
  type MeasuredReport,
  type OutcomeRow,
  POLICIES,
  POLICY_LABELS,
  type PolicyName,
  type Proportion,
  plural,
  RUN_LABELS,
  type SeriesPoint,
  type StampsFile,
} from '@ratchet/router';
import type { GlossaryTerm } from '../workspace/glossary.ts';
import { CATEGORY_LABELS } from '../workspace/labels.ts';

export const LAB_TITLE = 'Replay lab';

export const LAB_DESCRIPTION =
  'Ratchet’s router replays recorded tickets here, on stores of its own. Nothing here touches your tickets or example bank.';

// The playing line (D-11, AF-17): what plays is always said, in the first words of the line.
export const PLAYING_LEAD = 'Recorded outputs, replayed';
export const PLAYING_LOADING = 'Loading the recorded replay…';

// The lead arm and its order, as the head and the sheets name them: the router's shared names decide
// them, so the lab, the README and the reports' method note call a policy one thing.
export const LEAD_ARM = { name: POLICY_LABELS.ratchet, run: RUN_LABELS.stream } as const;

export const STATUS_LOADING = 'Loading and checking the replay data…';
export const STATUS_DONE = 'Done';

// What the recording night's two stamps files say, as the head prints it.
export type RecordingStamps = { start: StampsFile | null; end: StampsFile | null };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type Day = { year: number; month: string; day: number };

function dayOf(at: string | null): Day | null {
  if (at === null) return null;
  const time = Date.parse(at);
  if (Number.isNaN(time)) return null;
  const date = new Date(time);
  return {
    year: date.getUTCFullYear(),
    month: MONTHS[date.getUTCMonth()] ?? '',
    day: date.getUTCDate(),
  };
}

// The night, in UTC (§19.4 {span}): "Nov 21–22, 2026" across a midnight, "Nov 21, 2026" within a day.
export function spanOf(startAt: string | null, endAt: string | null): string | null {
  const start = dayOf(startAt);
  const end = dayOf(endAt);
  if (start === null) return null;
  if (
    end === null ||
    (end.year === start.year && end.month === start.month && end.day === start.day)
  )
    return `${start.month} ${start.day}, ${start.year}`;
  if (end.year === start.year && end.month === start.month)
    return `${start.month} ${start.day}–${end.day}, ${start.year}`;
  if (end.year === start.year)
    return `${start.month} ${start.day} – ${end.month} ${end.day}, ${start.year}`;
  return `${start.month} ${start.day}, ${start.year} – ${end.month} ${end.day}, ${end.year}`;
}

// The computer that recorded: "Apple M4 Mac, 16 GB, macOS 26.5.2" (the head's form).
export function deviceText(device: StampsFile['device']): string | null {
  if (device === null) return null;
  const gigabytes = Math.round(device.memBytes / 2 ** 30);
  return `${device.cpu} Mac, ${gigabytes} GB, macOS ${device.macos}`;
}

// The playing line after its first words, as "· {device} · {chrome} · {nano} · recorded {span}",
// leaving out any value the stamps don't carry.
export function playingRest({ start, end }: RecordingStamps): string {
  const span = spanOf(start?.at ?? null, end?.at ?? start?.at ?? null);
  const parts = [
    deviceText(start?.device ?? null),
    start?.chrome ?? null,
    start?.nanoVersion == null ? null : `Gemini Nano ${start.nanoVersion}`,
    span === null ? null : `recorded ${span}`,
  ].filter((part): part is string => part !== null);
  return parts.map((part) => ` · ${part}`).join('');
}

// The status line while a replay runs: the ticket it is on, of the pair's own count.
export function replayingStatus(name: string, ticket: number, total: number): string {
  // Before its files are checked a pair has no count yet: the line names it alone.
  if (total <= 0) return `Replaying ${name}`;
  return `Replaying ${name} · ticket ${Math.min(Math.max(ticket, 1), total)} of ${total}`;
}

// A recorded arm's own state line (L5), under its name: "Waiting" before it starts, the ticket it is
// on while it replays, "Recorded · {run}" when it is done.
export type ArmProgress =
  | { state: 'waiting' }
  | { state: 'replaying'; ticket: number; total: number }
  | { state: 'done'; run: string };

export function armState(progress: ArmProgress): string {
  if (progress.state === 'waiting') return 'Waiting';
  if (progress.state === 'done') return `Recorded · ${progress.run}`;
  if (progress.total <= 0) return 'Replaying';
  return `Replaying · ticket ${Math.min(Math.max(progress.ticket, 1), progress.total)} of ${progress.total}`;
}

// When there is no pack to replay, the card's title (the state cards add their copy around it).
export const STATE_TITLES = {
  'not-published': 'The replay data isn’t published yet',
  mismatch: 'The replay data on this site doesn’t match its manifest',
  unreachable: 'Ratchet couldn’t reach the replay data',
} as const;

// The learning curve card (§10.2, §11 L4).
export const CURVE_TITLE = 'Learning curve';
export const PANEL_TITLES = {
  local: 'Local share',
  agree: 'Nano matched the final answer',
} as const;
export const AXIS_TITLE = 'Tickets, in the order they arrived';
// The Volt line arrives at ticket 201, between tickets 200 and 201.
export const SHIFT_LABEL = 'Volt line from ticket 201';

export const curveSubline = (run: string): string =>
  `Recorded · ${run} · each point covers the last 50 tickets`;

// The level of trust a policy needs before Nano answers alone, as a percent: 0.9 reads "90%".
export const neededText = (tau: number): string => `${Math.round(tau * 1000) / 10}%`;

export const stationLabel = (needed: string, ticket: number): string =>
  `Trust reached ${needed} at ticket ${ticket}`;

export const legendStationLabel = (needed: string): string => `Ratchet’s trust reached ${needed}`;

export type SummaryInput = {
  name: string;
  // Tickets answered locally, of the run's total.
  local: number;
  total: number;
  needed: string;
  // The first ticket whose trust reached the level needed, or null when it never did.
  station: number | null;
  // The last window: tickets answered locally, the window's size, and the triage outcomes that
  // agreed, of those scored.
  last: { local: number; window: number; agree: number; scored: number };
};

// The curve's one-sentence text alternative, for an arrival-order replay of one arm (§10.2). Each
// figure is the report's own; a zero reads "observed 0 in n".
export function summarySentence({
  name,
  local,
  total,
  needed,
  station,
  last,
}: SummaryInput): string {
  const whole = local === 0 ? `observed 0 in ${total}` : `${local} of ${total} tickets`;
  const recent =
    last.local === 0 ? `observed 0 in ${last.window}` : `${last.local} of ${last.window}`;
  const matched =
    last.scored === 0
      ? 'nothing scored'
      : `Nano matching ${last.agree} of ${last.scored} final answers`;
  const opening = `${name}’s local share was ${whole}.`;
  const reached =
    station === null ? '' : ` Its trust reached the ${needed} needed at ticket ${station}, and`;
  const over = station === null ? ' Over' : ' over';
  return `${opening}${reached}${over} the last ${last.window} tickets its local share was ${recent}, with ${matched}.`;
}

// ---- The states the replay data can be in (UI-SPEC §11 L8, §16 E22 to E24) ----

// The state cards' words. Not published, and a mismatch, are the same however the reader got there;
// unreachable depends on whether the browser is online. "manifest" appears once, in E23's one sentence
// (§19.2).
export const STATE_COPY = {
  'not-published': {
    title: STATE_TITLES['not-published'],
    body: 'The lab replays Ratchet’s recorded answers on 300 synthetic support tickets. That data isn’t on this site yet, so there’s nothing to replay here.',
    meanwhile: 'Meanwhile, the Workspace’s sample tickets show Ratchet at work.',
    action: 'Open the Workspace',
  },
  mismatch: {
    title: STATE_TITLES.mismatch,
    body: 'Ratchet checks every file before it replays anything, and one didn’t match, so nothing ran.',
    action: 'Try again',
  },
} as const;

export function unreachableCopy(online: boolean): {
  title: string;
  body: string;
  action: string | null;
} {
  return online
    ? {
        title: STATE_TITLES.unreachable,
        body: 'Check your connection, then try again.',
        action: 'Try again',
      }
    : {
        title: 'You’re offline',
        body: 'The lab loads its replay data when you reconnect.',
        action: null,
      };
}

// ---- The method card (§11 L7) ----

export const METHOD_TITLE = 'How this replay works';

// "Gemini 3.8 Flash" from "gemini-3.8-flash": the display name of a cloud model.
export function cloudModelName(modelId: string): string {
  return modelId
    .split('-')
    .map((part) => (/^\d/.test(part) ? part : `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`))
    .join(' ');
}

function clock(at: string): string | null {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return null;
  const date = new Date(time);
  const hour = date.getUTCHours();
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hour % 12 === 0 ? 12 : hour % 12}:${minutes} ${hour < 12 ? 'AM' : 'PM'}`;
}

// The night with both ends, in UTC (§19.4 {span}'s full form): "Nov 21, 10:30 PM – Nov 22, 2:08 AM, 2026
// (UTC)".
export function spanLong(startAt: string | null, endAt: string | null): string | null {
  const start = dayOf(startAt);
  if (start === null || startAt === null) return null;
  const end = endAt === null ? null : dayOf(endAt);
  const from = `${start.month} ${start.day}, ${clock(startAt)}`;
  if (end === null || endAt === null) return `${from}, ${start.year} (UTC)`;
  const sameDay = end.year === start.year && end.month === start.month && end.day === start.day;
  const to = sameDay ? `${clock(endAt)}` : `${end.month} ${end.day}, ${clock(endAt)}`;
  if (end.year === start.year) return `${from} – ${to}, ${start.year} (UTC)`;
  return `${from}, ${start.year} – ${to}, ${end.year} (UTC)`;
}

// The method card's provenance, as label and value rows, each from the verified stamps and the cloud
// policy, leaving out a row they cannot fill.
export function provenanceRows(
  { start, end }: RecordingStamps,
  cloudModelId: string,
): [string, string][] {
  const device = start?.device ?? null;
  const span = spanLong(start?.at ?? null, end?.at ?? start?.at ?? null);
  const nano =
    start?.nanoVersion == null
      ? null
      : `Gemini Nano ${start.nanoVersion}${start.nanoBase === null ? '' : ` (base ${start.nanoBase})`}`;
  const rows: [string, string | null][] = [
    [
      'Recorded on',
      device === null
        ? null
        : `${device.cpu} (${device.model}), ${Math.round(device.memBytes / 2 ** 30)} GB, macOS ${device.macos}`,
    ],
    ['Browser', start?.chrome ?? null],
    ['On-device model', nano],
    ['Cloud model', cloudModelName(cloudModelId)],
    ['Recorded', span],
    ['Tickets', 'ratchet-tickets-300 and 30 held-out tickets, synthetic'],
    ['Checked', 'every file matches the published list'],
  ];
  return rows.filter((row): row is [string, string] => row[1] !== null);
}

// The bases paragraph (§11 L7): what the cloud calls are compared with (Always cloud's replay of the
// same tickets: its calls, the retries among them and the deadline they came after), the date the
// savings are priced at, and what each shown policy's agreement is scored on. A sentence whose
// numbers aren't known yet is left out, never filled with a guess.
export type BasesInput = {
  pricedAt: string | null;
  // Always cloud's replay of the same tickets, once it is known.
  baseline: { calls: number; tickets: number; deadlineMs: number } | null;
  preferShown: boolean;
};

export function basesSentences({ pricedAt, baseline, preferShown }: BasesInput): string[] {
  const day = dayOf(pricedAt);
  return [
    ...(baseline === null
      ? []
      : [
          `Cloud calls are compared with Always cloud’s replay of the same tickets: ${formatCount(baseline.calls)} calls for ${formatCount(baseline.tickets)} tickets, ${formatCount(baseline.calls - baseline.tickets)} of them retries after the ${formatCount(baseline.deadlineMs / 1000)} s deadline.`,
        ]),
    ...(day === null
      ? []
      : [`Savings are estimated at list price on ${day.month} ${day.day}, ${day.year}.`]),
    preferShown
      ? `Ratchet scores Nano only on tickets whose similar past tickets agree on a category; ${POLICY_LABELS['firebase-default']} is scored on every ticket Nano answered.`
      : 'Ratchet scores Nano only on tickets whose similar past tickets agree on a category.',
  ];
}

// "Nov 21, 2026": the day a figure is priced on, in UTC (§19.4 {priceDate}), or null.
export function priceDateOf(pricedAt: string | null): string | null {
  const day = dayOf(pricedAt);
  return day === null ? null : `${day.month} ${day.day}, ${day.year}`;
}

// ---- The comparison (05-UI-SPEC §10.2, §11 L5; D-09, D-10) ----

// The three runs the selector offers, by the run its lead arm replays: the arrival order, the
// shuffled order and the second recording of the arrival order.
export type LabView = 'stream' | 'shuffled' | 'stream-repeat';

// What a policy's arm is called where the comparison names it, and the one sentence that says what
// the policy does (R0; D-37: no internal IDs).
export const RULES: Readonly<Record<PolicyName, string>> = {
  ratchet:
    'Learns from the final answers. Nano answers on its own only after its answer passes three tests, and some answers get a cloud double-check.',
  'always-cloud': 'Every ticket goes to Gemini in the cloud. Nano is never asked.',
  'firebase-default':
    'Nano answers whenever it’s available, with no example tickets, tests or time limit. The cloud answers only when Nano isn’t available.',
  'cascade-no-learning':
    'Nano answers on its own after the trust and completeness tests pass, with no similar past tickets as examples. Some answers get a cloud double-check.',
  'bank-no-gates':
    'Nano answers every ticket on the device, with similar past tickets as examples and no tests.',
  'vote-only':
    'No model: the category of the most similar past tickets answers, with every field left empty.',
  'ratchet-no-shadow': 'Ratchet without its cloud double-checks.',
  inattentive:
    'Ratchet, with a simulated agent that copies the answer it’s shown and misses about 3 in 10 wrong ones.',
};

// An arm's place in a view: the lead (Ratchet, or the run being compared), a baseline the lead is
// compared with, one of the other five, or the reference line a run view compares against.
export type ArmRole = 'lead' | 'base' | 'other' | 'reference';

// How an arm is drawn on the learning curve (§10.2's series encoding): inks only, told apart by
// dash, marker and label.
export type ArmStyle = 'lead' | 'prefer' | 'cloud' | 'reference';

export function armStyle(policy: PolicyName, role: ArmRole): ArmStyle {
  if (role === 'reference') return 'reference';
  if (policy === 'always-cloud') return 'cloud';
  if (policy === 'firebase-default') return 'prefer';
  return 'lead';
}

// The order an arm's run is read in, as its state line and the curve's sub-line print it.
export function orderLabel(view: LabView, role: ArmRole): string {
  if (view === 'shuffled') return role === 'reference' ? RUN_LABELS.stream : RUN_LABELS.shuffled;
  if (view === 'stream-repeat')
    return role === 'reference' ? 'First recording' : RUN_LABELS['stream-repeat'];
  return RUN_LABELS.stream;
}

// A sheet's name: the policy's, or in a run view the run's beside Ratchet's.
export function sheetName(policy: PolicyName, view: LabView, role: ArmRole): string {
  if (view === 'stream') return POLICY_LABELS[policy];
  return `${POLICY_LABELS[policy]} · ${orderLabel(view, role).toLowerCase()}`;
}

// What the curve's legend, end labels and tooltip call an arm: the policy, or in a run view the run.
export function curveName(policy: PolicyName, view: LabView, role: ArmRole): string {
  return view === 'stream' ? POLICY_LABELS[policy] : orderLabel(view, role);
}

export const AXIS_TITLES: Readonly<Record<LabView, string>> = {
  stream: AXIS_TITLE,
  shuffled: 'Tickets, in shuffled order',
  'stream-repeat': AXIS_TITLE,
};

// Where the Volt line is one moment: the arrival order and its second recording. A shuffled order
// spreads the Volt tickets through the run, so it has no single shift.
export const hasShift = (view: LabView): boolean => view !== 'shuffled';

export const NO_SCORE_NOTE = `${POLICY_LABELS['always-cloud']} never asks Nano, so it has nothing to score here.`;

// The tickets of a series counted where they were answered: on the device (Nano, or similar past
// tickets), in the cloud, or not at all.
export type WhoAnswered = { device: number; cloud: number; none: number; total: number };

export function whoAnswered(series: readonly SeriesPoint[]): WhoAnswered {
  const counts = { device: 0, cloud: 0, none: 0, total: series.length };
  for (const point of series) {
    if (point.source === 'on_device' || point.source === 'vote') counts.device += 1;
    else if (point.source === 'in_cloud') counts.cloud += 1;
    else counts.none += 1;
  }
  return counts;
}

// One line of a sheet row: an optional lead figure (md 600) inside its words, at body or label size,
// in ink or ink-secondary, with an arm's dot before it where it says where answers ran.
export type SheetLine = {
  kind: 'line';
  pre: string;
  strong: string;
  post: string;
  size: 'md' | 'sm';
  secondary: boolean;
  dot: 'device' | 'cloud' | null;
};

export type SheetItem =
  | SheetLine
  // The thin segmented bar of who answered (§10.4).
  | { kind: 'bar'; parts: { arm: 'device' | 'cloud' | 'rest'; value: number }[] }
  // An agreement whisker (§10.4): a of n on the shared 0–100% scale.
  | { kind: 'whisker'; a: number; n: number }
  // A labeled block's head inside a row (R8), with its help.
  | { kind: 'head'; text: string; term: GlossaryTerm };

export type RowId = 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7' | 'R8' | 'R9';

export type SheetRow = {
  id: RowId;
  label: string;
  // The row label's help, or null where the row's blocks carry their own (R8).
  term: GlossaryTerm | null;
  items: SheetItem[];
};

const line = (
  text: string,
  options: Partial<Omit<SheetLine, 'kind' | 'pre'>> & { strong?: string; post?: string } = {},
): SheetLine => ({
  kind: 'line',
  pre: text,
  strong: options.strong ?? '',
  post: options.post ?? '',
  size: options.size ?? 'sm',
  secondary: options.secondary ?? false,
  dot: options.dot ?? null,
});

// The whole text of a line, as it reads.
export const lineText = (item: SheetLine): string => `${item.pre}${item.strong}${item.post}`;

// Every line of a row, in reading order (block heads included), for tests and the tables.
export function rowLines(row: SheetRow): string[] {
  return row.items.flatMap((item) =>
    item.kind === 'line' ? [lineText(item)] : item.kind === 'head' ? [item.text] : [],
  );
}

// "observed 0 in 300", or "34.3% · 103 of 300", or below ten "4 of 5": a share with its count.
function shareWithCount(k: number, n: number): { strong: string; post: string } | null {
  if (k === 0) return null;
  if (n < 10) return { strong: `${formatCount(k)} of ${formatCount(n)}`, post: '' };
  return { strong: formatPercent(k, n), post: ` · ${formatCount(k)} of ${formatCount(n)}` };
}

const runsNoTests = (policy: PolicyName): boolean => {
  const { gates } = POLICIES[policy].config;
  return !gates.trust && !gates.vote && !gates.validity;
};

const asksNano = (policy: PolicyName): boolean => POLICIES[policy].config.route !== 'cloud-only';
const byVote = (policy: PolicyName): boolean => POLICIES[policy].config.answerer === 'vote';

// The labels and helps of a sheet's rows, which every sheet shows from the first frame, before any
// value is known ("Columns never move"). A policy with no model says "similar tickets" where
// another says "Nano".
export function rowHeads(
  policy: PolicyName,
  view: LabView,
): { id: RowId; label: string; term: GlossaryTerm | null }[] {
  const answerer = byVote(policy) ? 'Similar tickets' : 'Nano';
  return [
    { id: 'R1', label: 'Who answered', term: 'Who answered' },
    { id: 'R2', label: 'Local share', term: 'Local share' },
    { id: 'R3', label: `${answerer} matched the final answer`, term: 'Matched the final answer' },
    { id: 'R4', label: 'Wrong on the device', term: 'Wrong on the device' },
    { id: 'R5', label: 'Shown below high, unchecked', term: 'Shown below high, unchecked' },
    {
      id: 'R6',
      label: byVote(policy)
        ? 'Categories similar tickets kept missing'
        : 'Categories Nano kept missing',
      term: 'Categories Nano kept missing',
    },
    { id: 'R7', label: 'Cloud calls', term: 'Cloud calls' },
    { id: 'R8', label: 'Recorded times', term: null },
    ...(view === 'stream'
      ? [{ id: 'R9' as const, label: 'On 30 held-out tickets', term: 'Held-out tickets' as const }]
      : []),
  ];
}

function whoAnsweredItems(who: WhoAnswered): SheetItem[] {
  const total = formatCount(who.total);
  return [
    {
      kind: 'bar',
      parts: [
        { arm: 'device', value: who.device },
        { arm: 'cloud', value: who.cloud },
        { arm: 'rest', value: who.none },
      ],
    },
    who.device === 0
      ? line(`On the device: observed 0 in ${total}`, { dot: 'device' })
      : line(`${formatCount(who.device)} on the device`, { dot: 'device' }),
    who.cloud === 0
      ? line(`In the cloud: observed 0 in ${total}`, { dot: 'cloud' })
      : line(`${formatCount(who.cloud)} in the cloud`, { dot: 'cloud' }),
    ...(who.none > 0 ? [line(`${formatCount(who.none)} not answered`)] : []),
  ];
}

function localItems(policy: PolicyName, row: OutcomeRow, who: WhoAnswered): SheetItem[] {
  const { count, n } = row.local;
  const share = shareWithCount(count, n);
  const unverified = who.device - count;
  const first =
    share === null
      ? line(`observed 0 in ${formatCount(n)}`, { size: 'md' })
      : line('', { ...share, size: 'md' });
  const note =
    unverified > 0 && !byVote(policy)
      ? [
          line(`${formatCount(unverified)} more shown unverified, when the cloud didn’t answer`, {
            secondary: true,
          }),
        ]
      : runsNoTests(policy) && count > 0
        ? [
            line('This policy runs no tests, so every on-device answer counts.', {
              secondary: true,
            }),
          ]
        : [];
  return [first, ...note];
}

function groupItems(name: string, group: Proportion, lead: boolean): SheetItem[] {
  if (group.n === 0) return [line(`${name}: nothing scored`, { size: 'md' })];
  const share = shareWithCount(group.agree, group.n);
  const first =
    share === null
      ? line(`${name} observed 0 in ${formatCount(group.n)}`, { size: 'md' })
      : lead
        ? line(`${name} `, { ...share, size: 'md' })
        : line(`${name} ${share.strong}${share.post}`, { size: 'md' });
  return [
    first,
    ...(group.n >= 10 ? [line(formatInterval(group.ci), { secondary: true })] : []),
    { kind: 'whisker', a: group.agree, n: group.n },
  ];
}

// With nothing scored, a policy that never answered on the device has nothing to score; one that did
// (similar past tickets, which no trust test scores) had nothing scored.
const unscored = (who: WhoAnswered): string =>
  who.device === 0 ? 'No on-device answers to score.' : 'Nothing scored.';

function matchedItems(row: OutcomeRow, who: WhoAnswered): SheetItem[] {
  const { triage, urgency } = row.groups;
  if (triage.n === 0 && urgency.n === 0) return [line(unscored(who), { size: 'md' })];
  return [...groupItems('Triage', triage, true), ...groupItems('Urgency', urgency, false)];
}

function wrongItems(policy: PolicyName, row: OutcomeRow): SheetItem[] {
  const wrong = row.silentWrong;
  if (wrong.n === 0) return [line('No on-device answers.', { size: 'md' })];
  const share = shareWithCount(wrong.agree, wrong.n);
  const items: SheetItem[] =
    share === null
      ? [line(`observed 0 in ${formatCount(wrong.n)}`, { size: 'md' })]
      : [
          line('', { ...share, size: 'md' }),
          ...(wrong.n >= 10 ? [line(formatInterval(wrong.ci), { secondary: true })] : []),
        ];
  if (byVote(policy))
    items.push(
      line(
        `${formatCount(wrong.categoryOnly)} of ${formatCount(wrong.n)} by category alone: similar past tickets answer with every field empty.`,
        { secondary: true },
      ),
    );
  if (wrong.copiedWrong !== null)
    items.push(
      line(
        `Copied wrong answers: ${formatCount(wrong.copiedWrong.wrong)} of ${plural(wrong.copiedWrong.copies, 'copy', 'copies')}.`,
        { secondary: true },
      ),
    );
  return items;
}

function cueItems(policy: PolicyName, row: OutcomeRow): SheetItem[] {
  const { fired, unchecked, checks } = row.cue;
  const route = POLICIES[policy].config.route;
  const note =
    route === 'cloud-only'
      ? 'The cloud answers every ticket’s urgency.'
      : route === 'prefer-device'
        ? 'This policy has no urgency checks.'
        : `${plural(checks, 'urgency check', 'urgency checks')} ran in the cloud`;
  return [
    unchecked === 0
      ? line(`observed 0 in ${formatCount(fired)}`, { size: 'md' })
      : line('', { strong: `${formatCount(unchecked)} of ${formatCount(fired)}`, size: 'md' }),
    line(note, { secondary: true }),
  ];
}

// "A", "A and B", "A, B and C".
export function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

type Demotion = OutcomeRow['demotions'][number];

// The items of one group's demotions with their recovery clause: "Billing charge from ticket 24 and
// Warranty claim from ticket 298; neither recovered".
function demotionList(items: readonly Demotion[]): string {
  const named = items.map(
    (item) =>
      `${CATEGORY_LABELS[item.category]} from ticket ${item.from}${item.to === null ? '' : ` to ${item.to}`}`,
  );
  const open = items.filter((item) => item.to === null);
  let clause = '';
  if (open.length === items.length)
    clause =
      items.length === 1
        ? '; it didn’t recover'
        : items.length === 2
          ? '; neither recovered'
          : '; none recovered';
  else if (open.length > 0)
    clause = `; ${joinAnd(open.map((item) => CATEGORY_LABELS[item.category]))} didn’t recover`;
  return `${joinAnd(named)}${clause}`;
}

// R6 (D-09): the categories the answerer kept missing, from the report core's demotion records at
// 1-based positions. A triage mark sends tickets to the cloud only under a trust test; an urgency
// mark routes nothing (urgency checks keep high urgency safe), so its line never says it does.
export function demotionLines(policy: PolicyName, view: LabView, row: OutcomeRow): string[] {
  if (!asksNano(policy)) return ['Triage: Nano isn’t asked.', 'Urgency: Nano isn’t asked.'];
  const triage = row.demotions.filter((item) => item.group === 'triage');
  const urgency = row.demotions.filter((item) => item.group === 'urgency');
  const triageLine =
    triage.length === 0
      ? hasShift(view)
        ? 'Triage: none, before or after the Volt line.'
        : 'Triage: none.'
      : `Triage: ${demotionList(triage)}. ${
          POLICIES[policy].config.gates.trust
            ? 'This policy sent them to the cloud while marked.'
            : 'With no trust test, this policy kept answering them on the device.'
        }`;
  const urgencyLine =
    urgency.length === 0 ? 'Urgency: none.' : `Urgency: ${demotionList(urgency)}.`;
  return [triageLine, urgencyLine];
}

// R7: the cloud calls made, against Always cloud's replay of the same tickets when it is known, by
// kind, and the estimated list-price difference on the recording night's date.
function callItems(
  policy: PolicyName,
  row: OutcomeRow,
  compared: boolean,
  priceDate: string | null,
): SheetItem[] {
  const { made, byKind, avoided, avoidedMicro } = row.calls;
  const against =
    policy === 'always-cloud'
      ? ' made · the comparison for the others'
      : !compared
        ? ' made'
        : avoided > 0
          ? ` made · ${formatCount(avoided)} fewer than Always cloud`
          : avoided < 0
            ? ` made · ${formatCount(-avoided)} more than Always cloud`
            : ' made · as many as Always cloud';
  const parts = [
    ...(byKind.triage > 0 ? [`${formatCount(byKind.triage)} triage`] : []),
    ...(byKind.shadow > 0 ? [plural(byKind.shadow, 'double-check', 'double-checks')] : []),
    ...(byKind.cue > 0 ? [plural(byKind.cue, 'urgency check', 'urgency checks')] : []),
  ];
  const money =
    policy === 'always-cloud' || !compared
      ? []
      : avoidedMicro === null || priceDate === null
        ? [line('Estimated cost isn’t available in this build.')]
        : [
            line(
              `about ${formatUsdMicro(Math.abs(avoidedMicro))} ${avoidedMicro < 0 ? 'more' : 'less'}, estimated at list price on ${priceDate}`,
            ),
          ];
  return [
    line('', { strong: formatCount(made), post: against, size: 'md' }),
    ...(parts.length > 0 ? [line(parts.join(' · '), { secondary: true })] : []),
    ...money,
  ];
}

const timing = (latency: Latency): string =>
  `${formatSeconds(latency.p50 ?? 0, 2)} median · 9 in 10 within ${formatSeconds(latency.p90 ?? 0, 2)} (n=${formatCount(latency.n)})`;

// R8 (D-17): every time names its measure, its route or tier and its n. Time to category is the
// model's own, by the tier that produced the category; time to first answer is the policy's, by the
// route its router chose.
function timeItems(row: OutcomeRow): SheetItem[] {
  const { device, cloud } = row.categoryLatency;
  const { local, cloud: routed } = row.latency;
  return [
    { kind: 'head', text: 'Time to category', term: 'Time to category' },
    device.n === 0
      ? line('On the device: Nano isn’t asked.', { dot: 'device' })
      : line(`On the device: ${timing(device)}`, { dot: 'device' }),
    row.calls.made === 0 || cloud.n === 0
      ? line('In the cloud: not asked in this run.', { dot: 'cloud' })
      : line(`In the cloud: ${timing(cloud)}`, { dot: 'cloud' }),
    { kind: 'head', text: 'Time to first answer, by route', term: 'Time to first answer' },
    local.n === 0
      ? line('Routed to the device: observed 0 tickets')
      : line(`Routed to the device: ${timing(local)}`),
    routed.n === 0
      ? line('Routed to the cloud: observed 0 tickets')
      : line(`Routed to the cloud: ${timing(routed)}`),
  ];
}

// R9 (arrival order): accuracy on the 30 held-out tickets with the bank the run finished with. The
// inattentive agent's arm was never run on them.
export function heldOutItems(policy: PolicyName, row: OutcomeRow | null): SheetItem[] {
  if (policy === 'inattentive') return [line('Not run on the held-out tickets.', { size: 'md' })];
  const held = row?.heldOut ?? null;
  if (held === null) return [];
  const right = (name: string, group: Proportion, lead: boolean): SheetLine => {
    const share = shareWithCount(group.agree, group.n);
    const ci = group.n >= 10 ? ` · ${formatInterval(group.ci)}` : '';
    if (share === null)
      return line(`${name}: observed 0 in ${formatCount(group.n)}`, { size: 'md' });
    return lead
      ? line(`${name}: `, { strong: share.strong, post: `${share.post}${ci}`, size: 'md' })
      : line(`${name}: ${share.strong}${share.post}${ci}`);
  };
  const local =
    held.local.count === 0
      ? `Local share: observed 0 in ${formatCount(held.local.n)}`
      : `Local share: ${formatCount(held.local.count)} of ${formatCount(held.local.n)}`;
  return [
    right('Triage right', held.triage, true),
    right('Urgency right', held.urgency, false),
    line(local),
  ];
}

export type SheetInput = {
  policy: PolicyName;
  view: LabView;
  report: MeasuredReport;
  row: OutcomeRow;
  // Whether Always cloud's replay of the same tickets is known, for R7's comparison.
  compared: boolean;
  priceDate: string | null;
};

// A finished arm's rows R1 to R8 (§11 L5), every figure from the shared outcome row and the report,
// every string from here. R9 comes from the held-out pair (heldOutItems).
export function sheetRows({
  policy,
  view,
  report,
  row,
  compared,
  priceDate,
}: SheetInput): SheetRow[] {
  const who = whoAnswered(report.series);
  const heads = rowHeads(policy, view);
  const head = (id: RowId) => heads.find((item) => item.id === id) ?? { id, label: id, term: null };
  const of = (id: RowId, items: SheetItem[]): SheetRow => ({ ...head(id), items });
  return [
    of('R1', whoAnsweredItems(who)),
    of('R2', localItems(policy, row, who)),
    of('R3', matchedItems(row, who)),
    of('R4', wrongItems(policy, row)),
    of('R5', cueItems(policy, row)),
    of(
      'R6',
      demotionLines(policy, view, row).map((text) => line(text)),
    ),
    of('R7', callItems(policy, row, compared, priceDate)),
    of('R8', timeItems(row)),
  ];
}

// The text of a learning curve's end label and a table cell (§10.2): a window's share at one decimal
// ("66.0%"), its count below ten, "observed 0 in 50" at zero, "nothing scored" with nothing scored.
export function windowShare(k: number, n: number): string {
  if (n === 0) return 'nothing scored';
  return formatPercent(k, n);
}

// The local share of a point's window, as a count of its tickets.
export function windowOf(point: SeriesPoint): { k: number; n: number } {
  const n = Math.min(point.index + 1, 50);
  return { k: Math.round(point.localShare50 * n), n };
}

// The curve summary's sentence for a baseline arm that finished (§10.2): its last window, or, when it
// never answered locally, the zero rule over the whole run.
export function comparisonSentence(
  name: string,
  series: readonly SeriesPoint[],
  local: number,
): string {
  const last = series.at(-1);
  if (last === undefined) return '';
  if (local === 0) return `${name}’s local share was observed 0 in ${formatCount(series.length)}.`;
  const window = windowOf(last);
  const recent = window.k === 0 ? `observed 0 in ${window.n}` : `${window.k} of ${window.n}`;
  const matched =
    last.triageAgree50.n === 0
      ? 'with nothing scored'
      : `with Nano matching ${last.triageAgree50.agree} of ${last.triageAgree50.n}`;
  return `${name}’s local share over the last ${window.n} was ${recent}, ${matched}.`;
}

// What the status line names while a held-out pair replays: its policy on the held-out tickets (the
// pair replays the run first, to build the bank it answers them with).
export const replayingHeldOut = (name: string): string => `${name} on the 30 held-out tickets`;

// ---- The controls, the runs and the status (05-UI-SPEC §9, §10.2, §11 L1, L2, §16 E25, E26) ----

export type RunFacts = {
  // Tickets answered locally, of the run's total.
  local: number;
  total: number;
  // The first ticket whose trust reached the level needed, or null.
  station: number | null;
  // Nano's triage agreement over the whole run.
  triage: { agree: number; n: number };
};

export const RUN_LEGEND = 'Run';

export const RUN_OPTIONS: readonly { value: LabView; label: string }[] = [
  { value: 'stream', label: RUN_LABELS.stream },
  { value: 'shuffled', label: RUN_LABELS.shuffled },
  { value: 'stream-repeat', label: RUN_LABELS['stream-repeat'] },
];

const RUN_DESCRIPTIONS: Readonly<Record<LabView, string>> = {
  stream: '300 tickets in the order they arrived. From ticket 201, the Volt product line arrives.',
  shuffled:
    'The same 300 tickets in a shuffled order, so the Volt tickets are spread through the run: Ratchet against Ratchet in arrival order.',
  'stream-repeat':
    'Ratchet on a second recording of the same 300 tickets, against the first: how much Nano’s answers vary from one recording to the next.',
};

// The line under the control row that says what the chosen run is.
export function runDescription(view: LabView): string {
  return RUN_DESCRIPTIONS[view];
}

export const OTHERS_LABEL = 'Show the other 5 policies';
export const OTHERS_HEADING = 'The other 5 policies';

// Why the other five can't be shown on a run: only Ratchet was recorded in it (null where they can).
export function othersReason(view: LabView): string | null {
  if (view === 'shuffled') return 'Only Ratchet was recorded in this order.';
  if (view === 'stream-repeat') return 'Only Ratchet was recorded twice.';
  return null;
}

export const REPLAY_AGAIN = 'Replay again';
export const REPLAY_WAIT = 'Wait for this replay to finish.';

// The curve's sentence for a run view (§10.2): the run shown against Ratchet in arrival order, once
// both have finished.
export function runSummary(
  view: Exclude<LabView, 'stream'>,
  lead: RunFacts,
  reference: RunFacts,
  needed: string,
): string {
  const name = POLICY_LABELS.ratchet;
  if (view === 'shuffled') {
    const opening = `In a shuffled order, ${name}’s local share was ${formatCount(lead.local)} of ${formatCount(lead.total)} tickets (${formatCount(reference.local)} in arrival order).`;
    if (lead.station === null) return opening;
    const before = reference.station === null ? '' : ` (${reference.station} in arrival order)`;
    return `${opening} Its trust reached the ${needed} needed at ticket ${lead.station}${before}.`;
  }
  return `On a second recording, ${name}’s local share was ${formatCount(lead.local)} of ${formatCount(lead.total)} tickets (${formatCount(reference.local)} on the first), with Nano matching ${formatCount(lead.triage.agree)} of ${formatCount(lead.triage.n)} final answers (${formatCount(reference.triage.agree)} of ${formatCount(reference.triage.n)}).`;
}

// "1 replay matches", "3 of 3 replays match" (§19.5), and "3 of 6 replays match" where the digests
// list only some of the replays a view shows: a replay they don't list is never counted as matched.
function matchCount(matched: number, shown: number = matched): string {
  return matched === 1 && shown === 1
    ? '1 replay matches the published evaluation'
    : `${formatCount(matched)} of ${formatCount(shown)} replays match the published evaluation`;
}

// The status line once every pair of the view has finished (§11 L1): a policy that couldn't be
// replayed first (E25), then a replay that differs from the published evaluation (E26), then how many
// of the replays the view shows match it, or "Done" alone when the replay data lists none of them.
export function doneStatus({
  failed,
  differs,
  matched,
  shown,
}: {
  failed: readonly string[];
  differs: readonly string[];
  matched: number;
  shown: number;
}): string {
  if (failed.length > 0) return `${STATUS_DONE} · ${joinAnd(failed)} couldn’t be replayed`;
  if (differs.length > 0)
    return `${STATUS_DONE} · ${joinAnd(differs)} ${differs.length === 1 ? 'differs' : 'differ'} from the published evaluation`;
  if (matched > 0) return `${STATUS_DONE} · ${matchCount(matched, shown)}`;
  return STATUS_DONE;
}

// What the polite region says once a replay ends (§17).
export function doneAnnouncement(local: number, total: number, matched: number): string {
  const opening = `Replay done. ${POLICY_LABELS.ratchet}’s local share was ${formatCount(local)} of ${formatCount(total)} tickets.`;
  return matched > 0 ? `${opening} ${matchCount(matched)}.` : opening;
}

// E25 (§16): a pair that hit a missing recording or an internal error shows this in its sheet, never
// a substitute. A missing recording misses again on a retry, so it offers none.
export function failedCopy(failure: 'miss' | 'error'): {
  first: string;
  rest: string;
  action: string | null;
} {
  const rest = 'The other policies are unaffected.';
  return failure === 'miss'
    ? {
        first:
          'Ratchet couldn’t replay this policy: a recorded answer was missing, so nothing was made up to fill it.',
        rest,
        action: null,
      }
    : {
        first: 'Ratchet hit an internal error replaying this policy, so its numbers aren’t shown.',
        rest,
        action: REPLAY_AGAIN,
      };
}

// E26 (§16): a replay whose fingerprint differs from the published evaluation's. The numbers stay,
// labeled as this browser's.
export function differsNotice(names: readonly string[]): {
  first: string;
  rest: string;
  action: string;
} {
  return {
    first: `This replay differs from Ratchet’s published evaluation for ${joinAnd(names)}.`,
    rest: 'The numbers below come from this browser’s replay. Reload Ratchet to try again.',
    action: 'Reload Ratchet',
  };
}

// The method card's "Checked" value, with the match count once the replays are checked.
export function checkedText(matched: number): string {
  const files = 'every file matches the published list';
  return matched > 0 ? `${files}; ${matchCount(matched)}` : files;
}

// ---- The small multiples, the tables and the tooltip (§10.2, §10.3, §11 L6) ----

export const MULTIPLES_LEGEND =
  'Each small chart shows the local share, each point covering the last 50 tickets. Thick line: the policy. Thin line: Ratchet, for reference.';

// Under a small multiple: the policy's share at the last ticket beside Ratchet's.
export function multipleCaption(
  _name: string,
  own: { k: number; n: number },
  reference: { k: number; n: number },
): string {
  return `Local share at ticket 300: ${windowShare(own.k, own.n)} · ${POLICY_LABELS.ratchet} ${windowShare(reference.k, reference.n)}`;
}

// A small multiple's crosshair readout: "Ticket {i}: {pct} {Name} · {pct} Ratchet".
export function multipleTip(
  ticket: number,
  name: string,
  own: SeriesPoint | undefined,
  reference: SeriesPoint | undefined,
): string {
  const share = (point: SeriesPoint | undefined) => {
    if (point === undefined) return 'nothing yet';
    const window = windowOf(point);
    return windowShare(window.k, window.n);
  };
  return `Ticket ${ticket}: ${share(own)} ${name} · ${share(reference)} ${POLICY_LABELS.ratchet}`;
}

// A curve table's cell (§10.2): the share at one decimal over its count in brackets, a count alone
// below ten, and "nothing scored" with nothing to score.
export function tableCell(k: number, n: number): string[] {
  if (n === 0) return ['nothing scored'];
  if (n < 10) return [`${formatCount(k)} of ${formatCount(n)}`];
  return [windowShare(k, n), `(${formatCount(k)} of ${formatCount(n)})`];
}

export const TABLE_TOGGLE = 'Show as table';
export const TABLES_TOGGLE = 'Show as tables';
export const EVERY_TICKET = 'Show every ticket';
export const FIFTY_MORE = 'Show 50 more';
export const OTHERS_TABLE_TOGGLE = 'Show the other 5 as a table';
export const CURVE_CAPTIONS = {
  local: 'Local share, each point covering the last 50 tickets',
  agree: 'Nano matched the final answer, each point covering the last 50 tickets',
} as const;
export const NO_DEVICE_ANSWERS = 'no on-device answers';

// The rows a curve table shows first: every 25th ticket, 25 to 300.
export const TABLE_TICKETS: readonly number[] = Array.from({ length: 12 }, (_, i) => (i + 1) * 25);

export type TipArm = { name: string; point: SeriesPoint | undefined };

// The curve's tooltip (§10.2): the ticket and its ID, then each shown arm's two values before its
// name, then a note at the station and at the Volt line.
export function curveTooltip({
  ticket,
  arms,
  station,
  needed,
  shift,
}: {
  ticket: number;
  arms: readonly TipArm[];
  station: number | null;
  needed: string;
  shift: boolean;
}): { text: string; head?: boolean; secondary?: boolean }[] {
  const id = arms.find((arm) => arm.point !== undefined)?.point?.ticketId;
  const lines: { text: string; head?: boolean; secondary?: boolean }[] = [
    { text: id === undefined ? `Ticket ${ticket}` : `Ticket ${ticket} · ${id}`, head: true },
  ];
  for (const arm of arms) {
    if (arm.point === undefined) continue;
    const window = windowOf(arm.point);
    const { agree, n } = arm.point.triageAgree50;
    const matched = n === 0 ? 'nothing scored' : `${windowShare(agree, n)} matched`;
    lines.push({
      text: `${windowShare(window.k, window.n)} local share · ${matched} ${arm.name}`,
    });
  }
  if (station !== null && ticket === station)
    lines.push({
      text: `${POLICY_LABELS.ratchet}’s trust reached ${needed} here.`,
      secondary: true,
    });
  if (shift && ticket === 201)
    lines.push({ text: 'The Volt line arrives from here.', secondary: true });
  return lines;
}

// The outcome tables' titles (§11 L6), for the run shown.
export const outcomesCaption = (run: string): string => `Outcomes by policy · recorded · ${run}`;
export const callsCaption = (run: string): string =>
  `Cloud calls and times by policy · recorded · ${run}`;
export const HELD_OUT_CAPTION = 'On 30 held-out tickets';

// R6's short form for the outcomes table: "Triage: none · Urgency: Billing charge from ticket 24,
// Warranty claim from ticket 298".
export function demotionShort(policy: PolicyName, row: OutcomeRow): string {
  if (!asksNano(policy)) return 'Triage: Nano isn’t asked · Urgency: Nano isn’t asked';
  const list = (group: 'triage' | 'urgency') => {
    const items = row.demotions.filter((item) => item.group === group);
    return items.length === 0
      ? 'none'
      : items
          .map(
            (item) =>
              `${CATEGORY_LABELS[item.category]} from ticket ${item.from}${item.to === null ? '' : ` to ${item.to}`}`,
          )
          .join(', ');
  };
  return `Triage: ${list('triage')} · Urgency: ${list('urgency')}`;
}

// The outcome tables' cells (§11 L6): the sheets' own strings, one row per policy shown, the figures
// with their n, a likely range as a second line.
export type OutcomeCells = {
  local: string[];
  triage: string[];
  urgency: string[];
  wrong: string[];
  unchecked: string[];
  missing: string[];
};

export type CallCells = {
  calls: string[];
  compared: string[];
  savings: string[];
  deviceCategory: string[];
  cloudCategory: string[];
  routedDevice: string[];
  routedCloud: string[];
};

const textsOf = (items: readonly SheetItem[]): string[] =>
  items.flatMap((item) => (item.kind === 'line' ? [lineText(item)] : []));

export function tableCells({ policy, report, row, compared, priceDate }: SheetInput): {
  outcomes: OutcomeCells;
  calls: CallCells;
} {
  const who = whoAnswered(report.series);
  const { triage, urgency } = row.groups;
  const none = triage.n === 0 && urgency.n === 0;
  const callLines = textsOf(callItems(policy, row, compared, priceDate));
  const { avoided, made } = row.calls;
  const { device, cloud } = row.categoryLatency;
  const { local, cloud: routed } = row.latency;
  return {
    outcomes: {
      local: textsOf(localItems(policy, row, who)).slice(0, 1),
      triage: none ? [unscored(who)] : textsOf(groupItems('Triage', triage, false)),
      urgency: none ? [unscored(who)] : textsOf(groupItems('Urgency', urgency, false)),
      wrong: textsOf(wrongItems(policy, row)),
      unchecked: textsOf(cueItems(policy, row)).slice(0, 1),
      missing: [demotionShort(policy, row)],
    },
    calls: {
      calls: [
        formatCount(made),
        ...callLines
          .slice(1)
          .filter((text) => !text.startsWith('about') && !text.startsWith('Estimated')),
      ],
      compared: [
        policy === 'always-cloud'
          ? 'the comparison for the others'
          : !compared
            ? 'not known'
            : avoided > 0
              ? `${formatCount(avoided)} fewer`
              : avoided < 0
                ? `${formatCount(-avoided)} more`
                : 'as many',
      ],
      savings: callLines.filter((text) => text.startsWith('about') || text.startsWith('Estimated')),
      deviceCategory: [device.n === 0 ? 'Nano isn’t asked.' : timing(device)],
      cloudCategory: [made === 0 || cloud.n === 0 ? 'not asked in this run.' : timing(cloud)],
      routedDevice: [local.n === 0 ? 'observed 0 tickets' : timing(local)],
      routedCloud: [routed.n === 0 ? 'observed 0 tickets' : timing(routed)],
    },
  };
}

// The held-out table's cells: triage right, urgency right and the local share of the 30.
export function heldOutCells(row: OutcomeRow): string[][] | null {
  const held = row.heldOut;
  if (held === null) return null;
  const right = (group: Proportion): string[] => {
    const share = shareWithCount(group.agree, group.n);
    if (share === null) return [`observed 0 in ${formatCount(group.n)}`];
    return [`${share.strong}${share.post}`, ...(group.n >= 10 ? [formatInterval(group.ci)] : [])];
  };
  return [
    right(held.triage),
    right(held.urgency),
    [
      held.local.count === 0
        ? `observed 0 in ${formatCount(held.local.n)}`
        : `${formatCount(held.local.count)} of ${formatCount(held.local.n)}`,
    ],
  ];
}

// The run a view's tables and sub-line name: "Arrival order", "Shuffled order", "Second recording".
export const viewLabel = (view: LabView): string => orderLabel(view, 'lead');
