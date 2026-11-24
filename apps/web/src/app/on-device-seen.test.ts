import { describe, expect, test } from 'vitest';
import { onDeviceSeen, seenFrom } from './on-device-seen.ts';
import type { OnDeviceShell } from './shell-state.ts';

// What the privacy page may print about on-device AI (04-UI-SPEC Amendment 7): only what a runtime
// has looked at, never the shell's "checking" that only means nothing has looked yet.
describe('the on-device state a page that probes nothing may show', () => {
  test('"checking" with nothing looking is not a state, so it prints nothing', () => {
    expect(seenFrom({ availability: 'checking', paused: false })).toBeNull();
  });

  test('every answer a probe gives is a state', () => {
    for (const availability of [
      'available',
      'downloadable',
      'downloading',
      'unavailable',
    ] as const) {
      const facts: OnDeviceShell = { availability, paused: false };
      expect(seenFrom(facts)).toBe(facts);
    }
  });

  test('a pause, a download and a warm-up are states even while the probe reads "checking"', () => {
    const paused: OnDeviceShell = { availability: 'checking', paused: true };
    const downloading: OnDeviceShell = {
      availability: 'checking',
      paused: false,
      download: { phase: 'downloading', percent: 40 },
    };
    const warming: OnDeviceShell = { availability: 'checking', paused: false, warming: true };
    expect(seenFrom(paused)).toBe(paused);
    expect(seenFrom(downloading)).toBe(downloading);
    expect(seenFrom(warming)).toBe(warming);
  });

  test('a warming flag that is false does not make "checking" a state', () => {
    expect(seenFrom({ availability: 'checking', paused: false, warming: false })).toBeNull();
  });

  test('before any page has looked, nothing has been seen', () => {
    expect(onDeviceSeen.value).toBeNull();
  });
});
