// The whisker's printed trust needed and the trust sentence's units (finish review W1; UI-SPEC
// amendment A1): the whisker prints τ at the top of its line, so the line reads as a threshold, and
// the sentence beside it is set as whole units that break only before a "·".
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { FRESH, PRACTICING, TRUSTED } from './test-views.ts';
import { trustNumbers } from './trust-numbers.ts';
import { GATE_LABEL_ROW, gateLabel, TrustWhisker, type WhiskerSize } from './trust-whisker.tsx';
import { TrustWords, trustUnits } from './trust-words.tsx';

function whisker(size: WhiskerSize, tau = 0.9, snapshot = TRUSTED): string {
  return renderToString(h(TrustWhisker, { numbers: trustNumbers(snapshot, tau, 200), tau, size }));
}

describe('the whisker prints the trust needed at its line', () => {
  test('the value is the policy’s τ with "needed", one decimal at most', () => {
    expect(gateLabel(0.9)).toBe('90% needed');
    expect(gateLabel(0.925)).toBe('92.5% needed');
    expect(gateLabel(0.97)).toBe('97% needed');
  });

  test('the value ends 4px left of the line’s top, in a row above the plot', () => {
    const html = whisker('receipt');
    expect(GATE_LABEL_ROW).toBe(10);
    expect(html).toContain(
      '<text class="whisker-gate-label" x="80%" dx="-4" y="10" text-anchor="end">90% needed</text>',
    );
    // The line runs the whole height: the label row and the 14px plot under it.
    expect(html).toContain('<line class="whisker-gate" x1="80%" x2="80%" y1="0" y2="24">');
    // The axis runs through the plot's middle, under the label row.
    expect(html).toContain('<line class="whisker-axis" x1="0" x2="100%" y1="17.5" y2="17.5">');
  });

  test('the line moves with τ, and stays dashed below it', () => {
    const practicing = whisker('settings', 0.95, PRACTICING);
    expect(practicing).toContain('x="90%" dx="-4" y="10" text-anchor="end">95% needed</text>');
    expect(practicing).toContain('y2="24" stroke-dasharray="2 2">');
    expect(whisker('settings', 0.9, FRESH)).toContain('class="whisker-clip"');
  });

  test('the receipt’s whisker fills its line; the meter is card wide; Settings is 160px', () => {
    expect(whisker('receipt')).toMatch(
      /^<svg class="whisker whisker-receipt is-trusted" width="100%" height="24"/,
    );
    expect(whisker('meter')).toMatch(
      /^<svg class="whisker whisker-meter is-trusted" width="100%" height="30"/,
    );
    expect(whisker('settings')).toMatch(
      /^<svg class="whisker whisker-settings is-trusted" width="160" height="24"/,
    );
  });
});

describe('the trust sentence is set as whole units', () => {
  test('the trust with its n, then each tag led by "· "', () => {
    const units = trustUnits('trusted 96% (n=180)', [
      { text: 'verified', tone: 'calm' },
      { text: 'double-check waits for connection', tone: 'calm' },
    ]);
    expect(units.map((unit) => `${unit.lead}${unit.text}`)).toEqual([
      'trusted 96% (n=180)',
      '· verified',
      '· double-check waits for connection',
    ]);
    // With no trust words, the first tag leads with no "·".
    expect(
      trustUnits('', [{ text: 'local, unverified', tone: 'caution' }]).map((unit) => unit.lead),
    ).toEqual(['']);
  });

  test('breakable spaces sit only between units, and the "?" rides in the last', () => {
    const html = renderToString(
      h(TrustWords, {
        text: 'trusted 96% (n=180)',
        tags: [{ text: 'verified', tone: 'calm' }],
        help: h('span', { class: 'help' }, '?'),
      }),
    );
    expect(html).toBe(
      '<span class="receipt-unit"><span aria-hidden="true">trusted 96% (n=180)</span></span> <span class="receipt-unit"><span aria-hidden="true">· <span class="receipt-tag">verified</span></span><span class="help">?</span></span>',
    );
  });

  test('a caution tag keeps its caution ink', () => {
    const html = renderToString(
      h(TrustWords, {
        text: 'practicing: 84% of 90% (n=13)',
        tags: [{ text: 'local, unverified', tone: 'caution' }],
        help: null,
      }),
    );
    expect(html).toContain('· <span class="receipt-tag is-caution">local, unverified</span>');
  });
});
