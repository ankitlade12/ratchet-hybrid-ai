// The on-device state a page of this tab or panel has learned, for a page that learns nothing itself
// (04-UI-SPEC Amendment 7). The privacy page is static: it boots no runtime and never probes Nano, so
// it can't know the state. Every other page owns a runtime, and the page's shell (page-shell.ts)
// publishes here what that runtime knows; the privacy page reads it, so after any in-app arrival its
// strip says the same thing the page before it said, in the same place, with the Menu where it was.
// After a cold load there is nothing to read and the strip says nothing, never a guess. No Firebase
// or router import: the privacy chunk reads this module (tests/repo/metrics-isolation.test.ts).
import { signal } from '@preact/signals';
import type { OnDeviceShell } from './shell-state.ts';

// A state is worth showing once a runtime has looked: a probe's answer, a kill-switch pause, a
// download or a warm-up. Before that the shell reads "checking" only because nothing has looked yet,
// and a page that never looks must not print it as though something were checking.
export function seenFrom(facts: OnDeviceShell): OnDeviceShell | null {
  const looked =
    facts.availability !== 'checking' ||
    facts.paused ||
    facts.download !== undefined ||
    facts.warming === true;
  return looked ? facts : null;
}

// What the last page to look published, or null when none has in this page load.
export const onDeviceSeen = signal<OnDeviceShell | null>(null);
