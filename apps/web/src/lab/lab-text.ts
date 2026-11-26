// The lab's words (05-UI-SPEC §11 L1, §19.4). Every phrasing function is pure and tested in Node;
// the TSX only draws what these return. Every value in the playing line comes from the recording
// night's verified stamps, never from a constant, so the line can't say what wasn't recorded.
import type { StampsFile } from '@ratchet/router';

export const LAB_TITLE = 'Replay lab';

export const LAB_DESCRIPTION =
  'Ratchet’s router replays recorded tickets here, or runs held-out ones live, on stores of its own. Nothing here touches your tickets or example bank.';

// The playing line (D-11, AF-17): what plays is always said, in the first words of the line.
export const PLAYING_LEAD = 'Recorded outputs, replayed';
export const PLAYING_LOADING = 'Loading the recorded replay…';

// The lead arm and its order, as the head and the sheets name them (the shared names arrive with the
// router's names module, which then owns them).
export const LEAD_ARM = { name: 'Ratchet', run: 'Arrival order' } as const;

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
