import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// T-01-18: the cloud scripts find the billing account and the alerts-only budget at run time, so
// the public repo names no account identifier beyond the public Firebase project. A budget ID is
// UUID-shaped, as is an API key's UID; a billing account ID is three groups of six hex digits.
// A finding names the file and line only: a real ID must not reach the test output either.

const root = new URL('../../', import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, root), 'utf8');

const ID_SHAPES: [name: string, shape: RegExp][] = [
  ['UUID-shaped', /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i],
  ['billing-account-shaped', /[0-9a-f]{6}-[0-9a-f]{6}-[0-9a-f]{6}/i],
];

// The cloud scripts and their tests by name, so a rename fails the existence check instead of
// shrinking the scan, plus every shared helper in scripts/lib/, whatever it is called.
const CLOUD_FILES = [
  'scripts/spend-cap.ts',
  'scripts/ai-monitoring.ts',
  'scripts/key-referrers.ts',
  'tests/repo/cloud-config.test.ts',
  'tests/repo/cloud.test.ts',
  'tests/repo/key-referrers.test.ts',
];
const LIB_FILES = readdirSync(new URL('scripts/lib/', root))
  .filter((name) => name.endsWith('.ts'))
  .map((name) => `scripts/lib/${name}`);

// `line <n>: <shape>` for each line of the text that holds an ID-shaped string.
function idShapedLines(text: string): string[] {
  return text.split('\n').flatMap((line, index) => {
    const shapes = ID_SHAPES.filter(([, shape]) => shape.test(line));
    return shapes.map(([name]) => `line ${index + 1}: ${name}`);
  });
}

describe('no cloud account IDs in the cloud scripts', () => {
  it('scans files that exist, including at least one shared helper', () => {
    expect(CLOUD_FILES.filter((file) => !existsSync(new URL(file, root)))).toEqual([]);
    expect(LIB_FILES).not.toEqual([]);
  });

  it('flags a planted budget ID or billing account ID in either case, not the public service ID', () => {
    // Built at run time, so this file holds no ID-shaped string of its own.
    const budgetId = [8, 4, 4, 4, 12].map((length) => 'c'.repeat(length)).join('-');
    const account = ['F', 'F', 'F'].map((digit) => digit.repeat(6)).join('-');
    const text = [
      `budgets/${budgetId}`,
      budgetId.toUpperCase(),
      `billingAccounts/${account}`,
      account.toLowerCase(),
      'services/AEFD-7695-64FA',
    ].join('\n');
    expect(idShapedLines(text)).toEqual([
      'line 1: UUID-shaped',
      'line 2: UUID-shaped',
      'line 3: billing-account-shaped',
      'line 4: billing-account-shaped',
    ]);
  });

  it.each([...CLOUD_FILES, ...LIB_FILES])('%s holds no budget or billing account ID', (file) => {
    expect(idShapedLines(readText(file))).toEqual([]);
  });
});
