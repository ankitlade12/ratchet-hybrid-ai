// On-device AI's honest state (UI-SPEC §12, O1 to O11; ONB-01, D-26, D-27), pure: what this
// browser can do now, from the last availability probe, this page's download and what other pages
// recorded. The OnDeviceCard and the status strip both read it. Fixture-safe: types only.
import type { Availability } from '@ratchet/router';

export type OnDeviceId =
  | 'O1'
  | 'O2'
  | 'O3'
  | 'O4'
  | 'O5'
  | 'O6'
  | 'O7'
  | 'O8'
  | 'O9'
  | 'O10'
  | 'O11';

// download:owner in meta: which surface started a download, and when (D-27).
export type DownloadOwner = { surface: string; at: number };

// What the runtime knows besides availability; the card and the strip read it as one value.
export type OnDeviceFacts = {
  // The download monitor's last value, 0 to 1, while this page follows a download; else null.
  progress: number | null;
  owner: DownloadOwner | null;
  // This page started or attached to a download that hasn't settled yet.
  startedHere: boolean;
  // A probe on this device once read available (ondevice:wasAvailable).
  wasAvailable: boolean;
  // "Keep using the cloud" (pref:hideConsent).
  hiddenInWorkspace: boolean;
  // This page's last download stopped.
  error: boolean;
  // When this page's download ended with the model available.
  doneAt: number | null;
};

export type OnDeviceInput = OnDeviceFacts & {
  availability: Availability | 'checking';
  now: number;
};

export type OnDeviceState = { id: OnDeviceId; inWorkspace: boolean };

// O11 shows for 6 s after a download ends (§12).
export const DONE_SHOWS_MS = 6_000;

// §12's last column: the states the Workspace shows a card for. O8 is one line in the empty state
// (W3), and O1 to O3 belong to the strip.
const IN_WORKSPACE: Readonly<Record<OnDeviceId, boolean>> = {
  O1: false,
  O2: false,
  O3: false,
  O4: true,
  O5: true,
  O6: true,
  O7: true,
  O8: false,
  O9: true,
  O10: true,
  O11: true,
};

export function onDeviceState(input: OnDeviceInput): OnDeviceState {
  const id = stateId(input);
  return { id, inWorkspace: IN_WORKSPACE[id] };
}

function stateId(input: OnDeviceInput): OnDeviceId {
  switch (input.availability) {
    case 'checking':
      return 'O1';
    case 'unavailable':
      return 'O8';
    case 'available':
      return input.doneAt !== null && input.now - input.doneAt < DONE_SHOWS_MS ? 'O11' : 'O2';
    default:
      break;
  }
  // Downloadable or downloading. This page's own download shows its progress; at 1, before Chrome
  // reports the model available, Chrome is still unpacking it.
  if (input.startedHere) return input.progress !== null && input.progress >= 1 ? 'O6' : 'O5';
  if (input.availability === 'downloading') return 'O7';
  if (input.error) return 'O10';
  return input.wasAvailable ? 'O9' : 'O4';
}

// The monitor's 0 to 1 value as a whole percent, floored, so it never reads 100% before the
// download is done (§17.4); 0 before the first value. The offset keeps a value that is exactly a
// whole percent in decimal (0.29) from flooring one below it.
export function downloadPercent(progress: number | null): number {
  if (progress === null || !Number.isFinite(progress)) return 0;
  return Math.min(99, Math.max(0, Math.floor(progress * 100 + 1e-9)));
}
