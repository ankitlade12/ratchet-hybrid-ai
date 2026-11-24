// Every phrase and number format the dashboard prints (04-UI-SPEC §11, §16, §18.4, §18.5), pure and
// pinned by Node tests, so the copy review (D-42) reads it in one place. The honest-numbers rules:
// - every percentage carries its n, and below 10 a share reads as a fraction ("3 of 5"), never a
//   percent;
// - a zero reads "observed 0 in {n}", never "0%";
// - a percent is whole and rounded half up, never "100%" unless every one agreed, and "less than
//   1%" under half a percent;
// - dollars come from integer micro-USD, rounded to cents only here, and always say "estimated at
//   list price" where they appear.
// Team names are inserted by the components as text. Fixture-safe: no Firebase import.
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
