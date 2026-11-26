// The lab's words (05-UI-SPEC §11 L1, §19.4). Every phrasing function is pure and tested in Node;
// the TSX only draws what these return. Every value in the playing line comes from the recording
// night's verified stamps, never from a constant, so the line can't say what wasn't recorded.
import { POLICY_LABELS, RUN_LABELS, type StampsFile } from '@ratchet/router';

export const LAB_TITLE = 'Replay lab';

export const LAB_DESCRIPTION =
  'Ratchet’s router replays recorded tickets here, or runs held-out ones live, on stores of its own. Nothing here touches your tickets or example bank.';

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
