// The on-device card's measured lines in Settings (UI-SPEC §12 O2): the last warm-up, and the live
// time to category (the user's decision of 2026-11-22), which shows only once Nano has answered.
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { categoryTimeLine, OnDeviceCard, type OnDeviceCardProps } from './on-device-card.tsx';

function card(over: Partial<OnDeviceCardProps>): string {
  return renderToString(
    h(OnDeviceCard, { id: 'O2', progress: null, where: 'settings', onEnable: () => {}, ...over }),
  );
}

describe('the time to category (meta latency:category)', () => {
  test('the median and its count, in the warm-up line’s seconds', () => {
    expect(categoryTimeLine({ medianMs: 6_990, n: 12 })).toBe(
      'Time to category: 7.0 s median over the last 12 on-device answers.',
    );
    expect(categoryTimeLine({ medianMs: 3_450, n: 50 })).toBe(
      'Time to category: 3.5 s median over the last 50 on-device answers.',
    );
    expect(categoryTimeLine({ medianMs: 2_600, n: 1 })).toBe(
      'Time to category: 2.6 s on the last on-device answer.',
    );
  });

  test('Settings shows it under the last warm-up while on-device AI is ready', () => {
    const html = card({
      warmUp: { coldMs: 15_200, warmMs: 900 },
      categoryTime: { medianMs: 6_990, n: 12 },
    });
    const warm = html.indexOf('Last warm-up: 15.2 s cold, 0.9 s warm.');
    const time = html.indexOf('Time to category: 7.0 s median over the last 12 on-device answers.');
    expect(warm).toBeGreaterThan(-1);
    expect(time).toBeGreaterThan(warm);
  });

  test('hidden before any on-device answer, and outside the ready state', () => {
    expect(card({ categoryTime: null })).not.toContain('Time to category');
    expect(card({ categoryTime: { medianMs: 0, n: 0 } })).not.toContain('Time to category');
    expect(card({ id: 'O8', categoryTime: { medianMs: 6_990, n: 12 } })).not.toContain(
      'Time to category',
    );
  });
});
