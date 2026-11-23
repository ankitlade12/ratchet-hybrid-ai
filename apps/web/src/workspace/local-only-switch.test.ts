// The Local only switch's helper (UI-SPEC W14, §9.10; D-23): what the switch does, why it can't be
// turned on, and, while a Local only ticket is current, that the ticket stays so (plan 03-13).
import { describe, expect, test } from 'vitest';
import { localOnlyHelper } from './local-only-switch.tsx';

describe('the switch’s helper (W14)', () => {
  test('on and off, before any ticket', () => {
    expect(localOnlyHelper(true, 'available')).toBe(
      'On: new tickets stay on this device. No cloud answers, checks or drafts.',
    );
    expect(localOnlyHelper(false, 'available')).toBe('Off: tickets can use the cloud.');
  });

  // The default on over a ticket that can still use the cloud (code review B WR-02).
  test('on while the current ticket can still use the cloud, it says so', () => {
    expect(localOnlyHelper(true, 'available', false)).toBe(
      'On: new tickets stay on this device. This ticket can still use the cloud.',
    );
  });

  test('turned off while the current ticket is Local only, the ticket stays so', () => {
    expect(localOnlyHelper(false, 'available', true)).toBe(
      'This ticket stays Local only. New tickets can use the cloud.',
    );
    expect(localOnlyHelper(true, 'available', true)).toBe(
      'On: new tickets stay on this device. No cloud answers, checks or drafts.',
    );
  });

  test('why it can’t be turned on comes first, since the control is disabled', () => {
    expect(localOnlyHelper(false, 'unavailable', true)).toBe(
      'Local only needs on-device AI, which this browser can’t run.',
    );
    // It can always be turned off.
    expect(localOnlyHelper(true, 'unavailable')).toBe(
      'On: new tickets stay on this device. No cloud answers, checks or drafts.',
    );
  });
});
