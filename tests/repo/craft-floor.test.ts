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
