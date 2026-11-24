// Every phrase and number format the dashboard prints (04-UI-SPEC §11, §16, §18.4, §18.5), pure and
// pinned by Node tests, so the copy review (D-42) reads it in one place. The honest-numbers rules:
// - every percentage carries its n, and below 10 a share reads as a fraction ("3 of 5"), never a
//   percent;
// - a zero reads "observed 0 in {n}", never "0%";
// - a percent is whole and rounded half up, never "100%" unless every one agreed, and "less than
//   1%" under half a percent;
// - dollars come from integer micro-USD, rounded to cents only here, and always say "estimated at
//   list price" where they appear.
// Team names are inserted by the components as text. Fixture-safe: no Firebase import; from the
// router only the interval and the bucket quantile, so the Workspace's notices can share the
// Dashboard's two notice texts.
import { bucketQuantile, type RangeAggregate, type Ratio, wilson } from '@ratchet/router';
import type { MetricsPending } from '../metrics/outbox.ts';
import { formatCount, formatTime, plural } from '../workspace/format.ts';
import type { GlossaryEntry } from '../workspace/glossary.ts';

// Below this many, a share reads as a fraction (§18.4).
export const SMALL_N = 10;

// "3 of 5".
export function fraction(a: number, n: number): string {
  return `${formatCount(a)} of ${formatCount(n)}`;
}

// "observed 0 in 412".
export function observedZero(n: number): string {
  return `observed 0 in ${formatCount(n)}`;
}

// A whole percent, rounded half up in integers (so 12.5 is 13 exactly): "100%" only when a = n,
// "99%" for everything just below, and "less than 1%" for a share under half a percent. A zero is
// never a bare "0%": it reads "observed 0 in {n}".
export function pct(a: number, n: number): string {
  if (a <= 0) return observedZero(n);
  if (a >= n) return '100%';
  const whole = Math.floor((200 * a + n) / (2 * n));
  if (whole === 0) return 'less than 1%';
  return `${Math.min(99, whole)}%`;
}

// A share with its n (§18.4): "61% (11 of 18)"; "3 of 5" below 10; "observed 0 in {n}" for a zero
// at any n. With nothing to count (n = 0) it reads '', and each caller says what n = 0 means there.
export function rateText(a: number, n: number): string {
  if (n === 0) return '';
  if (a === 0) return observedZero(n);
  if (n < SMALL_N) return fraction(a, n);
  return `${pct(a, n)} (${fraction(a, n)})`;
}

// An interval's end as a whole percent, rounded half up; an end strictly between 0 and 1 never
// reads "0" or "100" (§18.4).
function intervalEnd(share: number): number {
  if (share <= 0) return 0;
  if (share >= 1) return 100;
  return Math.min(99, Math.max(1, Math.floor(share * 100 + 0.5)));
}

// "likely 93–97%".
export function likelyRange(lo: number, hi: number): string {
  return `likely ${intervalEnd(lo)}–${intervalEnd(hi)}%`;
}

// Integer micro-USD as dollars (§18.4): "$12.40", "$0.31", "less than $0.01" under half a cent,
// "$0" at zero. A cost is never negative here; callers phrase a difference's sign themselves.
export function usd(micro: number): string {
  if (micro <= 0) return '$0';
  const cents = Math.floor((micro + 5_000) / 10_000);
  if (cents === 0) return 'less than $0.01';
  return `$${formatCount(Math.floor(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;
}

// ---- D1: the page head ----

export const DASHBOARD_TITLE = 'Dashboard';
export const RANGE_LEGEND = 'Range';
export const RANGE_OPTIONS = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
] as const;

export const SANDBOX_LINE = 'Your sandbox · only your own tickets count here';
export const CREATE_OR_JOIN = 'Create or join a team';

// "Northwind support · 8 members · you're the lead"; with the members not read yet, no count.
export function teamLine(
  team: { name: string; sandbox: boolean; role: 'lead' | 'agent' },
  members: number | null,
): string {
  if (team.sandbox) return SANDBOX_LINE;
  const role = team.role === 'lead' ? 'you’re the lead' : 'you’re an agent';
  const count =
    members === null || members === 0 ? '' : ` · ${plural(members, 'member', 'members')}`;
  return `${team.name}${count} · ${role}`;
}

// The status line's states (D1, D9).
export type DashboardStatus =
  | { kind: 'starting' }
  | { kind: 'loading' }
  | { kind: 'live'; at: number }
  | { kind: 'offline'; at: number | null }
  // E13 or E14 shows: the last render held, or nothing loaded yet.
  | { kind: 'paused'; at: number | null }
  // E21: no session, so no count can load.
  | { kind: 'no-session' };

export const CANT_LOAD = 'Team counts can’t load yet';

export function statusLine(status: DashboardStatus, now: number): string {
  switch (status.kind) {
    case 'starting':
      return 'Starting your sandbox…';
    case 'loading':
      return 'Loading your team’s counts…';
    case 'live':
      return `Live · updated ${formatTime(status.at, now)}`;
    case 'offline':
      return status.at === null
        ? 'Team counts load when you reconnect.'
        : `Offline · counts as of ${formatTime(status.at, now)}`;
    case 'paused':
      return status.at === null ? CANT_LOAD : `Paused · counts as of ${formatTime(status.at, now)}`;
    case 'no-session':
      return CANT_LOAD;
  }
}

export const POPULATION_LINE = 'Counts cover tickets an agent confirmed, corrected or copied.';

// The pending line (D1): this device's counts not yet sent, from the outbox. Stuck rows (E19) read in
// caution ink: online, with the oldest hour waiting ended more than an hour ago.
export type PendingLine = { text: string; stuck: boolean };

const STUCK_AFTER_MS = 2 * 3_600_000;

export function pendingLine(
  pending: MetricsPending,
  online: boolean,
  now: number,
): PendingLine | null {
  if (pending.reviewed === 0 && !pending.onlyLaterUpdates) return null;
  if (online && pending.oldestAt !== null && now - pending.oldestAt >= STUCK_AFTER_MS) {
    return {
      text: `This device’s counts haven’t reached your team since ${formatTime(pending.oldestAt, now)}. Ratchet keeps trying, and the Workspace isn’t affected.`,
      stuck: true,
    };
  }
  if (pending.reviewed === 0)
    return { text: 'This device has later updates waiting to send.', stuck: false };
  const when = online ? 'They send within a minute.' : 'They send when you reconnect.';
  return {
    text: `This device has counts for ${plural(pending.reviewed, 'reviewed ticket', 'reviewed tickets')} waiting to send. ${when}`,
    stuck: false,
  };
}

// ---- The explainers (TermHelp entries, §11) ----

export const REVIEWED_HELP: GlossaryEntry = {
  label: 'Reviewed tickets',
  question: 'What does the dashboard count?',
  title: 'Reviewed tickets.',
  body: 'A ticket counts once, in the hour it’s first confirmed, corrected or copied. Tickets nobody reviewed aren’t counted, the same rule trust uses. Later checks and sends add only to the after-review counts.',
};

export const NEVER_LEFT_HELP: GlossaryEntry = {
  label: 'Never left the device',
  question: 'What does never left the device mean?',
  title: 'Never left the device.',
  body: 'Reviewed tickets whose text was never sent to the cloud, before or after review: no cloud answer, double-check, urgency check or draft. Ratchet records a send just before it starts, so a send cancelled at the last moment still counts as sent.',
};

export const SHARES_HELP: GlossaryEntry = {
  label: 'Local share and agreement',
  question: 'What do local share and agreement mean?',
  title: 'Local share',
  body: 'is the share of reviewed tickets that Nano answered on its own, after passing the trust rules. Agreement is how often the triage Ratchet showed matched the agent’s final answer: the category and the order ID, product, customer and amount. A copied ticket counts as matching; a correction counts as not.',
};

// ---- D3: the count record ----

// "1 reviewed ticket", "412 reviewed tickets".
export function reviewedTitle(n: number): string {
  return plural(n, 'reviewed ticket', 'reviewed tickets');
}

// "3 confirmed · 1 corrected · 8 copied": a part may read 0, because the total is stated.
export function finalizationLine(parts: { confirmed: number; corrected: number; copied: number }) {
  return `${formatCount(parts.confirmed)} confirmed · ${formatCount(parts.corrected)} corrected · ${formatCount(parts.copied)} copied`;
}

export const WHO_ANSWERED = 'Who answered';
export const WHERE_TEXT_WENT = 'Where the text went';

// One arm's line (D3): the count (lg 600) with its label and percent; below 10 reviewed tickets the
// count is a fraction and there is no percent; a zero reads "{Label}: observed 0 in {reviewed}".
export type ArmLine =
  | { kind: 'count'; count: string; label: string; share: string | null }
  | { kind: 'zero'; text: string };

export const ARM_LABELS = {
  onDevice: 'answered on device',
  cloud: 'answered in the cloud',
  neverLeft: 'never left the device',
  sent: 'sent to the cloud',
} as const;

function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function armLine(a: number, reviewed: number, label: string): ArmLine {
  if (a === 0) return { kind: 'zero', text: `${capitalized(label)}: ${observedZero(reviewed)}` };
  if (reviewed < SMALL_N)
    return { kind: 'count', count: fraction(a, reviewed), label, share: null };
  return { kind: 'count', count: formatCount(a), label, share: pct(a, reviewed) };
}

// The device arm's sub-line: "{v} on its own · {u} unverified" (a part may read 0).
export function onItsOwnLine(
  onItsOwn: number,
  unverified: number,
): { own: string; unverified: string } {
  return {
    own: `${formatCount(onItsOwn)} on its own`,
    unverified: `${formatCount(unverified)} unverified`,
  };
}

// "{x} reviewed without an answer", only when nonzero.
export function noAnswerLine(none: number): string | null {
  return none === 0 ? null : `${formatCount(none)} reviewed without an answer`;
}

// "After review: 2 cloud checks came back different · 1 urgency raised · 3 sent to the cloud
// later", with zero parts left out, and null when every part is 0.
export function afterReviewLine(after: { differed: number; urgRaised: number; sent: number }) {
  const parts: string[] = [];
  if (after.differed > 0) {
    parts.push(
      plural(after.differed, 'cloud check came back different', 'cloud checks came back different'),
    );
  }
  if (after.urgRaised > 0)
    parts.push(plural(after.urgRaised, 'urgency raised', 'urgencies raised'));
  if (after.sent > 0) parts.push(`${formatCount(after.sent)} sent to the cloud later`);
  return parts.length === 0 ? null : `After review: ${parts.join(' · ')}`;
}

export const PRIVACY_LINK = 'What Ratchet stores where';

// ---- D4: the timeline ----

export const TIMELINE_TITLE = 'Local share and agreement';
export const LEGEND_LOCAL = 'Local share';
export const LEGEND_AGREE = 'Agreement';
export const LEGEND_BAND = 'Shaded: each day’s likely range';
export const LEGEND_SIZE = 'Marker size: tickets that hour: 1–4 · 5–9 · 10–19 · 20+';
export const X_AXIS_TITLE = 'Reviewed tickets, oldest to newest';
export const SHOW_TABLE = 'Show as table';
export const HIDE_TABLE = 'Hide table';
export const HOURS_CAPTION = 'Local share and agreement by hour';
export const HOURS_COLUMNS = ['Hour', 'Reviewed', 'Local share', 'Agreement'] as const;
export const SHOW_MORE = 'Show 50 more';
export const TABLE_PAGE = 50;

type Rate = { a: number; n: number };

// "40% on Nov 16 (12 of 30)"; "3 of 5 on Nov 16" below 10; "observed 0 in 30 on Nov 16".
function rateOnDay(rate: Rate, day: string): string {
  if (rate.a === 0) return `${observedZero(rate.n)} on ${day}`;
  if (rate.n < SMALL_N) return `${fraction(rate.a, rate.n)} on ${day}`;
  return `${pct(rate.a, rate.n)} on ${day} (${fraction(rate.a, rate.n)})`;
}

export type SummaryDay = { day: string; localShare: Rate; agreement: Rate };

// D4's summary, the timeline's text alternative: from the first day with reviewed tickets to the
// last, then agreement over all of them; with one such day, that day's two rates.
export function timelineSummary(days: readonly SummaryDay[], agreement: Rate): string {
  const first = days[0];
  const last = days.at(-1);
  if (first === undefined || last === undefined) return '';
  if (first === last) {
    return `On ${first.day}, local share was ${rateText(first.localShare.a, first.localShare.n)} and agreement ${rateText(first.agreement.a, first.agreement.n)}.`;
  }
  return `Local share went from ${rateOnDay(first.localShare, first.day)} to ${rateOnDay(last.localShare, last.day)}. Agreement was ${rateText(agreement.a, agreement.n)} over all reviewed tickets.`;
}

// One series in a tooltip (§10.1, §10.3): "61% local share (11 of 18)"; "local share 3 of 4" below
// 10; "local share: observed 0 in 4" for a zero.
export function seriesRate(name: string, rate: Rate): string {
  if (rate.a === 0) return `${name}: ${observedZero(rate.n)}`;
  if (rate.n < SMALL_N) return `${name} ${fraction(rate.a, rate.n)}`;
  return `${pct(rate.a, rate.n)} ${name} (${fraction(rate.a, rate.n)})`;
}

// The tooltip's lines for one hour: its name, its two rates, and its day's.
export function hourTooltip(
  hour: string,
  rates: { localShare: Rate; agreement: Rate },
  day: { localShare: Rate; agreement: Rate },
): { head: string; local: string; agreement: string; day: string } {
  return {
    head: hour,
    local: seriesRate('local share', rates.localShare),
    agreement: seriesRate('agreement', rates.agreement),
    day: `That day: ${seriesRate('local share', day.localShare)} · ${seriesRate('agreement', day.agreement)}`,
  };
}

// ---- D9: the empty dashboard, and §16's announcement ----

export function emptyTitle(range: number): string {
  return `No reviewed tickets in the last ${range} days`;
}
export const EMPTY_BODY = 'Counts appear after you confirm, correct or copy a ticket.';
export const EMPTY_SANDBOX = 'This is your sandbox, so only your own tickets count here.';
export const OPEN_WORKSPACE = 'Open the Workspace';
export const TRY_SAMPLE = 'Try a sample ticket';

// Said once on the first data and on a range change, never on live updates (§16).
export function dashboardAnnouncement(
  reviewed: number,
  range: number,
  onDevice: number,
  neverLeft: number,
): string {
  return `Dashboard: ${reviewedTitle(reviewed)} in the last ${range} days. ${formatCount(onDevice)} answered on device; ${formatCount(neverLeft)} never left the device.`;
}

// ---- D5: by task (DASH-01) ----

export const FOREST_TITLE = 'By task';
export const FOREST_COLUMNS = ['Who answered', 'Agreement', 'Local share'] as const;

export type ForestGroup = 'triage' | 'urgency' | 'drafts';

// Each group's heading, its note, and what its n = 0 means (each group counts something different).
export const FOREST_GROUPS: Readonly<
  Record<ForestGroup, { name: string; note: string; none: string }>
> = {
  triage: {
    name: 'Triage',
    note: 'Category and key fields. A copied ticket counts as matching.',
    none: 'no tickets yet',
  },
  urgency: {
    name: 'Urgency',
    note: 'Only tickets where an agent confirmed or changed the urgency.',
    none: 'no confirmed or changed urgencies yet',
  },
  drafts: {
    name: 'Drafts',
    note: 'Copied drafts. A draft matches when it was copied with light edits.',
    none: 'no copied drafts yet',
  },
};

export const ROW_LABELS = {
  all: 'All answers',
  nanoV: 'Nano on its own',
  nanoU: 'Nano, unverified',
  cloud: 'Gemini in the cloud',
  allDrafts: 'All copied drafts',
  draftDevice: 'Drafted on device',
  draftCloud: 'Drafted in the cloud',
} as const;

// D5's rows, assembled: the three fixed groups, each with its summary row first (an ink diamond)
// and its rows by who answered or drafted (device or cloud squares), with what each says.
export type ForestRow = {
  label: string;
  rate: Ratio;
  arm: 'summary' | 'device' | 'cloud';
  agreement: string;
  // Summary rows only.
  localShare: string | null;
};
export type ForestGroupRows = {
  group: ForestGroup;
  name: string;
  note: string;
  rows: readonly ForestRow[];
  // Under Drafts: the regenerated drafts, when any.
  after: string | null;
};

export function forestGroups(range: RangeAggregate): ForestGroupRows[] {
  const row = (
    group: ForestGroup,
    label: string,
    rate: Ratio,
    arm: ForestRow['arm'],
    localShare: string | null = null,
  ): ForestRow => ({
    label,
    rate,
    arm,
    agreement: agreementCell(group, rate.a, rate.n),
    localShare,
  });
  const { triage, urgency, drafts } = range;
  const head = (group: ForestGroup) => ({ group, ...FOREST_GROUPS[group] });
  return [
    {
      ...head('triage'),
      rows: [
        row(
          'triage',
          ROW_LABELS.all,
          triage.all,
          'summary',
          triageLocalShare(range.localShare.a, range.reviewed),
        ),
        row('triage', ROW_LABELS.nanoV, triage.nanoV, 'device'),
        row('triage', ROW_LABELS.nanoU, triage.nanoU, 'device'),
        row('triage', ROW_LABELS.cloud, triage.cloud, 'cloud'),
      ],
      after: null,
    },
    {
      ...head('urgency'),
      rows: [
        row('urgency', ROW_LABELS.all, urgency.all, 'summary', URGENCY_LOCAL_SHARE),
        row('urgency', ROW_LABELS.nanoV, urgency.nanoV, 'device'),
        row('urgency', ROW_LABELS.nanoU, urgency.nanoU, 'device'),
        row('urgency', ROW_LABELS.cloud, urgency.cloud, 'cloud'),
      ],
      after: null,
    },
    {
      ...head('drafts'),
      rows: [
        row(
          'drafts',
          ROW_LABELS.allDrafts,
          drafts.all,
          'summary',
          draftsLocalShare(drafts.shownOnDevice.a, drafts.shownOnDevice.n),
        ),
        row('drafts', ROW_LABELS.draftDevice, drafts.device, 'device'),
        row('drafts', ROW_LABELS.draftCloud, drafts.cloud, 'cloud'),
      ],
      after: regeneratedLine(drafts.regenerated),
    },
  ];
}

// A row's agreement: its group's n = 0 wording, else the share with its n.
export function agreementCell(group: ForestGroup, a: number, n: number): string {
  return n === 0 ? FOREST_GROUPS[group].none : rateText(a, n);
}

// A local-share cell with nothing to count (no answer of that kind yet), as §19 E4 words it.
export const NOT_ANSWERED_HERE = 'not answered on this device yet';

// The Triage summary row's local share: answers Nano gave on its own, of reviewed tickets.
export function triageLocalShare(onItsOwn: number, reviewed: number): string {
  return reviewed === 0 ? NOT_ANSWERED_HERE : rateText(onItsOwn, reviewed);
}

export const URGENCY_LOCAL_SHARE = 'same as triage';

// The Drafts summary row's local share: drafted on device, of the drafts shown.
export function draftsLocalShare(onDevice: number, shown: number): string {
  if (shown === 0) return NOT_ANSWERED_HERE;
  if (onDevice === 0) return `drafted on device: ${observedZero(shown)}`;
  if (shown < SMALL_N) return `${fraction(onDevice, shown)} drafted on device`;
  return `${pct(onDevice, shown)} drafted on device (${fraction(onDevice, shown)})`;
}

// "{r} drafts regenerated in the cloud", only when any were.
export function regeneratedLine(regenerated: number): string | null {
  if (regenerated === 0) return null;
  return `${plural(regenerated, 'draft regenerated', 'drafts regenerated')} in the cloud`;
}

// The agreement whisker's tooltip (§10.4): "96% agreement · likely 93–97% (395 of 412)"; below 10
// the fraction alone; a zero from 10 keeps its likely range.
export function whiskerTip(a: number, n: number): string {
  if (n === 0) return '';
  if (a === 0) {
    const zero = `agreement: ${observedZero(n)}`;
    if (n < SMALL_N) return zero;
    const [lo, hi] = wilson(0, n);
    return `${zero} · ${likelyRange(lo, hi)}`;
  }
  if (n < SMALL_N) return `agreement ${fraction(a, n)}`;
  const [lo, hi] = wilson(a, n);
  return `${pct(a, n)} agreement · ${likelyRange(lo, hi)} (${fraction(a, n)})`;
}

export const AGREEMENT_RANGE_HELP: GlossaryEntry = {
  label: 'Agreement range',
  question: 'What is the agreement range?',
  title: 'Agreement range.',
  body: 'The line shows where the true rate likely is, with 95% confidence. It’s wide when few tickets were reviewed and narrows as more are. The marker grows with the number of tickets.',
};

// {ratio} is the policy's draft edit threshold, as a whole percent.
export function lightEditsHelp(ratio: number): GlossaryEntry {
  return {
    label: 'Light edits',
    question: 'What are light edits?',
    title: 'Light edits.',
    body: `The agent changed ${Math.round(ratio * 100)}% of the draft’s words or fewer before copying it.`,
  };
}

// ---- D6: the tiles (DASH-02, D-25, D-26) ----

export type TileText = { title: string; value: string; line: string };

// "about $12.40", or "less than $0.01" as it stands: an estimate under a cent is already a bound.
function approx(micro: number): string {
  const text = usd(micro);
  return text.startsWith('less than') ? text : `about ${text}`;
}

// Calls avoided, with its estimated savings; a negative count is "Extra cloud calls" with its own
// sentence, never a bare minus sign; zero says the counts are the same.
export function callsTile(avoided: number, savedMicro: number): TileText {
  if (avoided > 0) {
    return {
      title: 'Cloud calls avoided',
      value: formatCount(avoided),
      line: `${approx(savedMicro)} saved, estimated at list price`,
    };
  }
  if (avoided < 0) {
    return {
      title: 'Extra cloud calls',
      value: formatCount(-avoided),
      line: `more than a cloud-only setup would have made, ${approx(-savedMicro)} more, estimated at list price. Double-checks and urgency checks add calls while Nano practices.`,
    };
  }
  return {
    title: 'Cloud calls avoided',
    value: '0',
    line: 'the same number of cloud calls as a cloud-only setup',
  };
}

// The spend estimate: never a bill, always "at list price".
export function spendTile(costMicro: number, calls: number, reviewed: number): TileText {
  const title = 'Estimated cloud spend';
  if (calls === 0) {
    return { title, value: '$0', line: `observed 0 cloud calls in ${reviewedTitle(reviewed)}` };
  }
  const perTicket = usd(Math.round(costMicro / Math.max(1, reviewed)));
  return {
    title,
    value: usd(costMicro),
    line: `for ${plural(calls, 'cloud call', 'cloud calls')} at list price · ${perTicket} per reviewed ticket`,
  };
}

export const LATENCY_TITLE = 'Time to category';
export const TIER_NAMES = { device: 'On device', cloud: 'In the cloud' } as const;
export const BUCKET_LABELS = [
  'under 1 s',
  '1–2 s',
  '2–3 s',
  '3–4 s',
  '4–5 s',
  '5–6 s',
  '6–8 s',
  '8–12 s',
  '12 s or more',
] as const;
// The edges the histogram labels under its slots: after the first, the sixth and the eighth.
export const EDGE_LABELS = [
  { after: 0, text: '1 s' },
  { after: 5, text: '6 s' },
  { after: 7, text: '12 s' },
] as const;
export const LATENCY_CAPTION = 'Time to category by tier';
export const LATENCY_COLUMNS = ['Time to category', 'On device', 'In the cloud'] as const;

// A bucket's upper edge as the time it reads: "6 s"; the top bucket has none: "over 12 s".
function edgeText(ms: number): string {
  return ms === Number.POSITIVE_INFINITY ? 'over 12 s' : `${formatCount(ms / 1000)} s`;
}

// A tier's line (D6): "half within {p50} · 19 in 20 within {p95} (n={n})" at the buckets'
// resolution; with the top bucket "… · more than 1 in 20 took over 12 s"; below 10 answers the count
// and the slowest bucket; none: "observed 0 … answers in {reviewed}". This tile sits far from the
// count record's title, so {reviewed} carries its noun, as the spend tile's does: "in 12 reviewed
// tickets" (04-UI-SPEC Amendment 3). The n of a tier's own line is that tier's answers with a
// recorded time, and the line says "n=" or "{n} tickets" for it.
export function latencyLine(
  counts: readonly number[],
  tier: 'device' | 'cloud',
  reviewed: number,
): string {
  const n = counts.reduce((sum, count) => sum + count, 0);
  if (n === 0) {
    const answers = tier === 'device' ? 'on-device answers' : 'cloud answers';
    return `observed 0 ${answers} in ${reviewedTitle(reviewed)}`;
  }
  if (n < SMALL_N) {
    const slowest = bucketQuantile(counts, 1) ?? Number.POSITIVE_INFINITY;
    const top = slowest === Number.POSITIVE_INFINITY;
    if (n === 1) return top ? '1 ticket, over 12 s' : `1 ticket, within ${edgeText(slowest)}`;
    const tickets = plural(n, 'ticket', 'tickets');
    return top
      ? `${tickets}, the slowest over 12 s`
      : `${tickets}, the slowest within ${edgeText(slowest)}`;
  }
  const p50 = bucketQuantile(counts, 0.5) ?? Number.POSITIVE_INFINITY;
  const p95 = bucketQuantile(counts, 0.95) ?? Number.POSITIVE_INFINITY;
  if (p50 === Number.POSITIVE_INFINITY) return `half took over 12 s (n=${formatCount(n)})`;
  const tail =
    p95 === Number.POSITIVE_INFINITY
      ? 'more than 1 in 20 took over 12 s'
      : `19 in 20 within ${edgeText(p95)}`;
  return `half within ${edgeText(p50)} · ${tail} (n=${formatCount(n)})`;
}

// The histogram's tooltip (§10.5): "5–6 s: 48 of 236 (20%)"; "5–6 s: 2 of 4" below 10.
export function bucketTip(bucket: number, count: number, n: number): string {
  const label = BUCKET_LABELS[bucket] ?? '';
  if (count === 0) return `${label}: ${observedZero(n)}`;
  if (n < SMALL_N) return `${label}: ${fraction(count, n)}`;
  return `${label}: ${fraction(count, n)} (${pct(count, n)})`;
}

// A bucket's cell in the table view.
export function bucketCell(count: number, n: number): string {
  return n === 0 ? 'observed 0' : rateText(count, n);
}

export const LIST_PRICE_HELP: GlossaryEntry = {
  label: 'Estimated at list price',
  question: 'What does estimated at list price mean?',
  title: 'Estimated at list price.',
  body: 'Ratchet estimates each cloud call from typical token counts for that kind of call, scaled by ticket length, at Google’s list price for the model on the day of the call. It isn’t your bill. A cloud-only setup sends every ticket’s triage and draft to the cloud.',
};

export const TIME_TO_CATEGORY_HELP: GlossaryEntry = {
  label: 'Time to category',
  question: 'What is time to category?',
  title: 'Time to category.',
  body: 'From the moment a ticket arrives to the moment its category shows, for the tier whose answer was shown. Ratchet counts it in steps of 1, 2, 3, 4, 5, 6, 8 and 12 seconds, so times read as ‘within’.',
};

// ---- D7: by day ----

export const DAY_LOG_TITLE = 'By day';
export const DAY_LOG_NOTE = 'Newest first. Days follow this computer’s time zone.';
export const DAY_COLUMNS = ['Day', 'Reviewed', 'On device', 'Never left', 'Agreement'] as const;
export const SO_FAR = 'so far';

// A count beside the row's n in "Reviewed" [UIR]: "observed 0" for a zero, "{a} of {n}" below 10.
export function countCell(a: number, n: number): string {
  if (a === 0) return 'observed 0';
  if (n < SMALL_N) return fraction(a, n);
  return formatCount(a);
}

// A day's agreement: its percent, with its n in "Reviewed".
export function dayAgreementCell(a: number, n: number): string {
  if (a === 0) return 'observed 0';
  if (n < SMALL_N) return fraction(a, n);
  return pct(a, n);
}

// A narrow row's line 2: "{r} reviewed · {d} on device · {nl} never left · agreement {pct}".
export function dayFacts(day: {
  reviewed: number;
  onDevice: number;
  neverLeft: number;
  agreement: number;
}): string {
  const { reviewed } = day;
  const count = (a: number, label: string) =>
    a === 0
      ? `observed 0 ${label}`
      : reviewed < SMALL_N
        ? `${fraction(a, reviewed)} ${label}`
        : `${formatCount(a)} ${label}`;
  const agreement =
    day.agreement === 0
      ? 'agreement: observed 0'
      : reviewed < SMALL_N
        ? `agreement ${fraction(day.agreement, reviewed)}`
        : `agreement ${pct(day.agreement, reviewed)}`;
  return `${formatCount(reviewed)} reviewed · ${count(day.onDevice, 'on device')} · ${count(day.neverLeft, 'never left')} · ${agreement}`;
}

// "Nov 18 – 19: no reviewed tickets", "Wed, Nov 18: no reviewed tickets".
export function noReviewedTickets(days: string): string {
  return `${days}: no reviewed tickets`;
}

// "Today, Nov 22: no reviewed tickets yet".
export function noReviewedTicketsYet(today: string): string {
  return `${today}: no reviewed tickets yet`;
}

// ---- D2: the Dashboard's own notices (§15) ----

export type NoticeText = { first: string; rest: string };

export const KILL_SWITCH_NOTICE: NoticeText = {
  first: 'On-device answers are paused by Ratchet for everyone.',
  rest: 'The cloud answers every ticket and Nano keeps practicing, so local share stays at 0 until they’re back.',
};

// E20.
export const COUNTS_DROPPED: NoticeText = {
  first: 'Some counts from more than 29 days ago couldn’t be sent and were dropped.',
  rest: 'Newer counts are unaffected.',
};
