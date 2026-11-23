import { describe, expect, test } from 'vitest';
import {
  DONE_SHOWS_MS,
  downloadPercent,
  type OnDeviceInput,
  onDeviceState,
} from './on-device-state.ts';

// On-device AI's honest state (UI-SPEC §12; ONB-01, D-26, D-27): which of O1 to O11 this browser is
// in, and whether the Workspace shows its card.
const NOW = 1_000_000;
const BASE: OnDeviceInput = {
  availability: 'downloadable',
  progress: null,
  owner: null,
  startedHere: false,
  wasAvailable: false,
  hiddenInWorkspace: false,
  error: false,
  doneAt: null,
  now: NOW,
};

function state(over: Partial<OnDeviceInput>) {
  return onDeviceState({ ...BASE, ...over });
}

describe('the on-device states (UI-SPEC §12, ONB-01)', () => {
  test('downloadable gives O4, the consent card, in the Workspace', () => {
    expect(state({})).toEqual({ id: 'O4', inWorkspace: true });
  });

  test('a download this page started, at 42%, is O5', () => {
    expect(state({ startedHere: true, progress: 0.42 })).toEqual({ id: 'O5', inWorkspace: true });
    expect(state({ availability: 'downloading', startedHere: true, progress: 0.42 })).toEqual({
      id: 'O5',
      inWorkspace: true,
    });
  });

  test('started here, before the monitor reports anything, is O5 too', () => {
    expect(state({ startedHere: true, progress: null })).toMatchObject({ id: 'O5' });
  });

  test('progress at exactly 1 while availability still reads downloadable is O6, never ready (edge ONB-01 adjacency)', () => {
    expect(state({ startedHere: true, progress: 1 })).toEqual({ id: 'O6', inWorkspace: true });
    expect(state({ availability: 'downloading', startedHere: true, progress: 1 })).toMatchObject({
      id: 'O6',
    });
  });

  test('available after a download this page started is O11 for 6 s, then O2', () => {
    expect(state({ availability: 'available', doneAt: NOW })).toEqual({
      id: 'O11',
      inWorkspace: true,
    });
    expect(state({ availability: 'available', doneAt: NOW - DONE_SHOWS_MS + 1 })).toMatchObject({
      id: 'O11',
    });
    expect(state({ availability: 'available', doneAt: NOW - DONE_SHOWS_MS })).toEqual({
      id: 'O2',
      inWorkspace: false,
    });
  });

  test('available with no download here is O2, which the Workspace leaves to the strip', () => {
    expect(state({ availability: 'available' })).toEqual({ id: 'O2', inWorkspace: false });
  });

  test('downloading with no owner here is O7, downloading elsewhere', () => {
    expect(state({ availability: 'downloading' })).toEqual({ id: 'O7', inWorkspace: true });
  });

  test('unavailable is O8, which the Workspace shows only as its empty-state line', () => {
    expect(state({ availability: 'unavailable' })).toEqual({ id: 'O8', inWorkspace: false });
  });

  test('downloadable after it was available on this device is O9, removed', () => {
    expect(state({ wasAvailable: true })).toEqual({ id: 'O9', inWorkspace: true });
  });

  test('a rejected download is O10, stopped', () => {
    expect(state({ error: true })).toEqual({ id: 'O10', inWorkspace: true });
  });

  test('while the first probe runs it is O1, which only the strip shows', () => {
    expect(state({ availability: 'checking' })).toEqual({ id: 'O1', inWorkspace: false });
  });
});

describe('download progress as a whole percent (§12, §17.4)', () => {
  test('floors the monitor’s 0 to 1 value, so it never reads 100% before the download is done', () => {
    expect(downloadPercent(0.42)).toBe(42);
    expect(downloadPercent(0.29)).toBe(29);
    expect(downloadPercent(0.999)).toBe(99);
    expect(downloadPercent(0)).toBe(0);
  });

  test('no value yet reads 0%', () => {
    expect(downloadPercent(null)).toBe(0);
  });
});
