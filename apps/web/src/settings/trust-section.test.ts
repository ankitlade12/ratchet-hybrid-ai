// S2's "Trust basis" help names the window in force (UI-SPEC §9.13, §13): before the runtime has
// started, and for good when it can't, it reads the bundled policy's window, as How Ratchet decides
// does, never "your last 0 reviewed tickets" (code review B WR-14).
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import { POLICY } from '../../../../packages/router/src/policy.ts';
import { TrustSection } from './trust-section.tsx';

describe('Trust on this device before the runtime (S2)', () => {
  test('the Trust basis help reads the bundled window, never 0', () => {
    const html = renderToString(h(TrustSection, { runtime: null, changes: 0 }));
    const window = POLICY.trust_window.default;
    expect(html).toContain(`Based on your last ${window} reviewed tickets.`);
    expect(html).toContain(`Until you’ve reviewed ${window}, it uses every one so far.`);
    expect(html).not.toContain('your last 0 reviewed tickets');
  });
});
