import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildRulesBlock,
  CAPS,
  COUNTER_SCHEMA_VERSION,
  extractRulesBlock,
  HOUR_DETAIL_KEYS,
  HOURS_KEYS,
  POLICY,
  RULES_BLOCK_BEGIN,
  RULES_BLOCK_END,
  RULES_CHUNK_KEYS,
  RULES_MAX_DOC_KEYS,
  replaceRulesBlock,
} from '../src/index.ts';

// firestore.rules' generated block (D-16, research Pattern 1) is written by
// packages/router/scripts/gen-rules.ts from the counter schema and POLICY and never edited by hand:
// this parity test fails when the committed block and the generator disagree, as template.test.ts
// does for the Remote Config template, and the firestore predeploy runs the rules suite.
const RULES = readFileSync(new URL('../../../firestore.rules', import.meta.url), 'utf8');

// Each generated function: its name, its parameters and its body.
function functions(block: string): { name: string; args: string; body: string }[] {
  return [...block.matchAll(/function (\w+)\(([^)]*)\) \{\n([\s\S]*?)\n {4}\}/g)].map((m) => ({
    name: m[1] ?? '',
    args: m[2] ?? '',
    body: m[3] ?? '',
  }));
}

// The keys a chunk function checks, in order: one `n.<key> is int` per key.
const checkedKeys = (body: string) => [...body.matchAll(/n\.(\w+) is int/g)].map((m) => m[1]);

// The keys a hasOnly list names, `v` first.
function hasOnly(body: string): string[] {
  const list = /hasOnly\(\[([^\]]*)\]\)/.exec(body)?.[1] ?? '';
  return [...list.matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

describe('the committed generated block', () => {
  it('equals buildRulesBlock(), character for character', () => {
    expect(extractRulesBlock(RULES)).toBe(buildRulesBlock());
  });

  it('appears exactly once, between one BEGIN and one END marker', () => {
    expect(RULES.split(RULES_BLOCK_BEGIN)).toHaveLength(2);
    expect(RULES.split(RULES_BLOCK_END)).toHaveLength(2);
  });
});

describe('the generated functions (the rules budget, Pitfall 1)', () => {
  const all = functions(buildRulesBlock());
  const chunks = all.filter((f) => /^[hd][cu]\d+$/.test(f.name));

  it('check at most 8 keys each', () => {
    expect(RULES_CHUNK_KEYS).toBe(8);
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(checkedKeys(chunk.body).length, chunk.name).toBeGreaterThan(0);
      expect(checkedKeys(chunk.body).length, chunk.name).toBeLessThanOrEqual(RULES_CHUNK_KEYS);
    }
  });

  it('keep each hour document at 30 keys at most: hours 29, hourDetail 26', () => {
    expect(RULES_MAX_DOC_KEYS).toBe(30);
    expect(HOURS_KEYS).toHaveLength(29);
    expect(HOUR_DETAIL_KEYS).toHaveLength(26);
    for (const [create, update, keys] of [
      ['hoursCreateOk', 'hoursUpdateOk', HOURS_KEYS],
      ['detailCreateOk', 'detailUpdateOk', HOUR_DETAIL_KEYS],
    ] as const) {
      const created = all.find((f) => f.name === create);
      const updated = all.find((f) => f.name === update);
      expect(hasOnly(created?.body ?? '')).toEqual(['v', ...keys]);
      expect(hasOnly(updated?.body ?? '')).toEqual(['v', ...keys]);
      expect(hasOnly(created?.body ?? '').length - 1).toBeLessThanOrEqual(RULES_MAX_DOC_KEYS);
      // A create needs every key (dense writes); both need schema version 1.
      expect(created?.body).toContain(
        `n.keys().hasAll(['v', ${keys.map((k) => `'${k}'`).join(', ')}])`,
      );
      expect(created?.body).toContain(`n.v == ${COUNTER_SCHEMA_VERSION}`);
      expect(updated?.body).toContain(`n.v == ${COUNTER_SCHEMA_VERSION}`);
      expect(updated?.body).not.toContain('hasAll');
    }
  });

  it('check every key once on create and once on update, each against its cap', () => {
    for (const [prefix, keys] of [
      ['h', HOURS_KEYS],
      ['d', HOUR_DETAIL_KEYS],
    ] as const) {
      const create = chunks.filter((f) => f.name.startsWith(`${prefix}c`));
      const update = chunks.filter((f) => f.name.startsWith(`${prefix}u`));
      expect(create.flatMap((f) => checkedKeys(f.body))).toEqual([...keys]);
      expect(update.flatMap((f) => checkedKeys(f.body))).toEqual([...keys]);
      for (const key of keys) {
        const cap = CAPS[key];
        expect(create.map((f) => f.body).join('\n')).toContain(
          `n.${key} is int && n.${key} >= 0 && n.${key} <= ${cap}`,
        );
        expect(update.map((f) => f.body).join('\n')).toContain(
          `n.${key} is int && n.${key} >= o.${key} && n.${key} - o.${key} <= ${cap}`,
        );
      }
    }
  });

  it('bound the team policy by POLICY: trust needed, double-checks and a whole-number basis', () => {
    const policy = all.find((f) => f.name === 'policyOk')?.body ?? '';
    expect(hasOnly(policy)).toEqual(['tau', 'shadowRate', 'window', 'updatedBy', 'updatedAt']);
    const { trust_tau: tau, shadow_rate: rate, trust_window: window } = POLICY;
    expect(policy).toContain(`p.tau is number && p.tau >= ${tau.min} && p.tau <= ${tau.max}`);
    expect(policy).toContain(
      `p.shadowRate is number && p.shadowRate >= ${rate.min} && p.shadowRate <= ${rate.max}`,
    );
    expect(policy).toContain(
      `p.window is int && p.window >= ${window.min} && p.window <= ${window.max}`,
    );
    expect(policy).toContain('p.updatedBy == request.auth.uid');
    expect(policy).toContain('p.updatedAt == request.time');
  });
});

describe('extractRulesBlock and replaceRulesBlock', () => {
  const file = (block: string) => `rules_version = '2';\nservice x {\n${block}\n}\n`;

  it('read the block a file holds, and put a new one in its place', () => {
    const block = buildRulesBlock();
    const text = file(`    ${RULES_BLOCK_BEGIN}\n    // old\n    ${RULES_BLOCK_END}`);
    const replaced = replaceRulesBlock(text, block);
    expect(extractRulesBlock(replaced)).toBe(block);
    expect(replaced.startsWith("rules_version = '2';\nservice x {\n")).toBe(true);
    expect(replaced.endsWith('\n}\n')).toBe(true);
  });

  it('refuse a file with no block, two blocks or markers out of order', () => {
    const begin = `    ${RULES_BLOCK_BEGIN}`;
    const end = `    ${RULES_BLOCK_END}`;
    for (const text of [
      file(''),
      file(`${begin}\n${end}\n${begin}\n${end}`),
      file(`${end}\n${begin}`),
    ]) {
      expect(extractRulesBlock(text)).toBeNull();
      expect(() => replaceRulesBlock(text, buildRulesBlock())).toThrow();
    }
  });
});
