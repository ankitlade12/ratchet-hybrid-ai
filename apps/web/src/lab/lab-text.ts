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

// The sentences of the bases paragraph this plan's data can fill: what the savings are priced at (the
// recording night's date) and what the lead arm's trust test scores. The comparison's own numbers
// arrive with the other arms.
export function basesSentences(pricedAt: string | null): string[] {
  const day = dayOf(pricedAt);
  return [
    ...(day === null
      ? []
      : [`Savings are estimated at list price on ${day.month} ${day.day}, ${day.year}.`]),
    'Ratchet scores Nano only on tickets whose similar past tickets agree on a category.',
  ];
}
