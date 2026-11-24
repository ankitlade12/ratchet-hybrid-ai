import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The craft floor's side-stripe refusal (finish review W2; UI-SPEC amendment A2): no card, notice,
// chip, list row or strip item marks its state with a coloured side stripe wider than a hairline.
// States are marked by a 1px outline or rule in the mark colour, a dashed outline while pending,
// and their words. The check reads every stylesheet the web app ships, as text.

const SRC = fileURLToPath(new URL('../../apps/web/src/', import.meta.url));

function stylesheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return stylesheets(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
}

type Rule = { file: string; selector: string; body: string };

// Every innermost rule: a selector and its declarations, at-rule wrappers left out.
function rules(path: string): Rule[] {
  const file = relative(SRC, path);
  const text = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    file,
    selector: (match[1] ?? '').trim(),
    body: match[2] ?? '',
  }));
}

// The widths in px that a rule's border-left, -right, -inline-start or -inline-end declarations
// set; a spacing token counts as its 4px or more.
function sideWidths(body: string): number[] {
  const widths: number[] = [];
  const pattern = /border-(?:left|right|inline-start|inline-end)(?:-width)?\s*:\s*([^;]+);?/g;
  for (const match of body.matchAll(pattern)) {
    const value = match[1] ?? '';
    const px = /(\d+(?:\.\d+)?)px/.exec(value);
    if (px !== null) widths.push(Number(px[1]));
    if (/var\(--space-\d\)/.test(value)) widths.push(4);
  }
  return widths;
}

const ALL = stylesheets(SRC).flatMap(rules);

describe('the craft floor: no coloured side stripe above 1px', () => {
  it('reads the stylesheets the web app ships', () => {
    expect(new Set(ALL.map((rule) => rule.file)).size).toBeGreaterThan(10);
    expect(ALL.length).toBeGreaterThan(100);
  });

  it('sets no side border wider than a hairline', () => {
    const wide = ALL.filter((rule) => sideWidths(rule.body).some((width) => width > 1)).map(
      (rule) => `${rule.file}: ${rule.selector}`,
    );
    expect(wide).toEqual([]);
  });

  it('draws no full-height bar at a start or end edge with a pseudo-element', () => {
    const bars = ALL.filter((rule) => {
      if (!/::?(before|after)\s*$/.test(rule.selector)) return false;
      const edge = /inset-inline-(start|end)\s*:\s*0|(left|right)\s*:\s*0/.test(rule.body);
      const full = /inset-block\s*:\s*0|(top|bottom)\s*:\s*0/.test(rule.body);
      const thin = /\bwidth\s*:\s*(var\(--space-1\)|[2-9]px)/.test(rule.body);
      return edge && full && thin;
    }).map((rule) => `${rule.file}: ${rule.selector}`);
    expect(bars).toEqual([]);
  });
});

// The measure of small reading text is set in font-size units. `ch` counts this face's zero, which is
// wider than its average letter, so "65ch" and "72ch" set 86 to 96 characters a line at 13px and 15px
// (GSD UI audit item 3; UI-SPEC amendment A18 measured the editor the same way). 34 sizes hold about
// 72 characters of Public Sans a line, 31 about 65. Each cap here reads the rule that sets it.
const CAPS: readonly [file: string, selector: string, declaration: string][] = [
  ['workspace/receipt.css', '.explainer-block', 'max-width: calc(34 * var(--text-sm))'],
  ['workspace/draft-card.css', '.draft-explainer p', 'max-width: calc(34 * var(--text-sm))'],
  ['settings/settings.css', '.settings-line', 'max-width: calc(31 * var(--text-sm))'],
  ['settings/settings.css', '.bank-row-snippet', 'max-width: calc(31 * var(--text-sm))'],
  ['settings/settings.css', '.policy-row-text', 'max-width: calc(31 * var(--text-sm))'],
  ['workspace/on-device-card.css', '.on-device-body', 'max-width: calc(31 * var(--text-sm))'],
  ['dashboard/charts.css', '.timeline-summary', 'max-width: calc(34 * var(--text-sm))'],
  ['dashboard/dashboard.css', '.dashboard-line', 'max-width: calc(34 * var(--text-sm))'],
  ['privacy/privacy.css', '.privacy-lede', 'max-width: calc(34 * var(--text-md))'],
  ['privacy/privacy.css', '.privacy-sources', 'max-width: calc(34 * var(--text-sm))'],
  [
    'privacy/privacy.css',
    '.privacy-prose',
    'grid-template-columns: minmax(0, calc(34 * var(--text-md)))',
  ],
  ['styles/app.css', '.notice p', 'max-inline-size: 34em'],
  ['styles/app.css', '.inline-confirm-question', 'max-width: calc(34 * var(--text-sm))'],
];

describe('the craft floor: small reading text is measured in font-size units', () => {
  it.each(CAPS)('%s %s sets %s', (file, selector, declaration) => {
    const rule = ALL.find((each) => each.file === file && each.selector.includes(selector));
    expect(rule, `${file} ${selector}`).toBeDefined();
    expect(rule?.body.replace(/\s+/g, ' ')).toContain(declaration);
    expect(rule?.body).not.toMatch(/\d\s*ch\b/);
  });

  // Phase 4's own surfaces and the shared controls. Four Phase 3 rules (the front door's entry text,
  // Local only's helper, the ticket text and the teaching card) still set a measure in ch; the GSD UI
  // audit's item 3 did not name them, so they wait for the next Workspace pass (deferred-items.md).
  it('leaves no rule of the dashboard, team, privacy and shared UI that sets a measure in ch', () => {
    const own = /^(?:dashboard|team|privacy|ui|styles)\//;
    const inCh = ALL.filter(
      (rule) =>
        own.test(rule.file) &&
        /font-size\s*:\s*var\(--text-(?:sm|md)\)/.test(rule.body) &&
        /(?:max-(?:width|inline-size)|minmax\(0,)\s*:?\s*\d+ch\b/.test(rule.body),
    ).map((rule) => `${rule.file}: ${rule.selector}`);
    expect(inCh).toEqual([]);
  });
});

// A dialog has an edge of its own: over the dimmed page in the dark theme its box would otherwise
// lose its boundary (GSD UI audit item 6). The picker and the popovers carry the same outline, and
// the sign-out dialog is the clear-bank dialog's twin (04-UI-SPEC T11).
describe('the craft floor: the dialogs have an edge', () => {
  it.each([
    ['settings/settings.css', '.clear-dialog'],
    ['team/team-page.css', '.team-dialog'],
  ])('%s %s draws the 1px outline round the box', (file, selector) => {
    const rule = ALL.find((each) => each.file === file && each.selector === selector);
    expect(rule?.body).toMatch(/border\s*:\s*var\(--rule-outline\)/);
    expect(rule?.body).not.toMatch(/border\s*:\s*0/);
  });
});

// A failed chunk never loads its own stylesheet, so what its screen needs is in the entry chunk's.
describe('the entry chunk carries the critical notice’s ink', () => {
  it('sets the first sentence in critical ink in styles/app.css, not in a lazy stylesheet', () => {
    const where = (file: string) =>
      ALL.filter(
        (rule) => rule.file === file && rule.selector === '.notice-critical .notice-first',
      );
    expect(where('styles/app.css')).toHaveLength(1);
    expect(where('workspace/notice-stack.css')).toHaveLength(0);
  });
});

// Dates, names and codes keep their shape when a column or a row is narrow (finish round 1 of 04-06,
// SS4-03, SS4-26 and SS4-43): a day label breaks after its comma, a text button's wrapped name starts
// at the row's edge, and a checkbox label that carries an invite code balances its lines.
describe('the craft floor: text keeps its shape where it wraps', () => {
  const rule = (file: string, selector: string) =>
    ALL.find((each) => each.file === file && each.selector.includes(selector));

  it('breaks a day label after its comma, never inside the date', () => {
    expect(rule('dashboard/charts.css', '.day-log-table td:first-child')?.body).toMatch(
      /text-wrap\s*:\s*balance/,
    );
  });

  it('starts a wrapped text button at the row’s edge, not its middle', () => {
    expect(rule('styles/app.css', '.text-button')?.body).toMatch(/text-align\s*:\s*start/);
  });

  it('balances a checkbox label', () => {
    expect(rule('ui/controls.css', '.checkbox label')?.body).toMatch(/text-wrap\s*:\s*balance/);
  });
});
