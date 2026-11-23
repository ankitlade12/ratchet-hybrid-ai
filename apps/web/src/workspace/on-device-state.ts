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

// Contract stub (03-08 Task 1 RED).
export function onDeviceState(_input: OnDeviceInput): OnDeviceState {
  return { id: 'O1', inWorkspace: false };
}

// Contract stub (03-08 Task 1 RED).
export function downloadPercent(_progress: number | null): number {
  return -1;
}
