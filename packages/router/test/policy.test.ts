import { describe, expect, it } from 'vitest';
import {
  type ClampResult,
  clampParam,
  DEMOTION,
  POLICY,
  POLICY_KEYS,
  type PolicyKey,
} from '../src/index.ts';

// The PRD's Numbers table and D-25, restated as the spec the schema must hold.
const SPEC = {
  trust_tau: { kind: 'number', default: 0.9, min: 0.8, max: 0.97, integer: false },
  trust_window: { kind: 'number', default: 200, min: 50, max: 500, integer: true },
  shadow_rate: { kind: 'number', default: 0.2, min: 0.05, max: 0.5, integer: false },
  bank_min_size: { kind: 'number', default: 3, min: 3, max: 10, integer: true },
  cloud_deadline_ms: { kind: 'number', default: 8000, min: 3000, max: 20000, integer: true },
  draft_heavy_edit_ratio: { kind: 'number', default: 0.3, min: 0.1, max: 0.5, integer: false },
  cloud_model_id: {
    kind: 'enum',
    default: 'gemini-3.8-flash',
    allowed: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  },
  cloud_thinking_level: { kind: 'enum', default: 'LOW', allowed: ['LOW'] },
  prompt_version: { kind: 'enum', default: 'p2-2026-11-16', allowed: ['p2-2026-11-16'] },
  local_routing_kill_switch: { kind: 'boolean', default: false },
} satisfies Record<PolicyKey, unknown>;
const SPEC_KEYS = Object.keys(SPEC) as PolicyKey[];

describe('the policy schema', () => {
  it('has exactly the 10 Day-0 parameters, in schema order', () => {
    expect(POLICY_KEYS).toEqual(SPEC_KEYS);
    expect(Object.keys(POLICY)).toEqual(SPEC_KEYS);
  });

  for (const key of SPEC_KEYS) {
    it(`holds the PRD and D-25 values for ${key}`, () => {
      expect(POLICY[key]).toStrictEqual(SPEC[key]);
    });
  }

  it('keeps every numeric default inside its bounds, and whole where the parameter is', () => {
    for (const key of POLICY_KEYS) {
      const spec = POLICY[key];
      if (spec.kind !== 'number') continue;
      expect(spec.min <= spec.default && spec.default <= spec.max, key).toBe(true);
      if (spec.integer) {
        expect([spec.min, spec.default, spec.max].every(Number.isInteger), key).toBe(true);
      }
    }
  });

  it('keeps every enum default on its allowlist', () => {
    for (const key of POLICY_KEYS) {
      const spec = POLICY[key];
      if (spec.kind === 'enum') expect(spec.allowed, key).toContain(spec.default);
    }
  });

  it('fixes demotion at 2 disagreements in the last 10', () => {
    expect(DEMOTION).toStrictEqual({ disagreements: 2, lastN: 10 });
  });
});

// Remote Config hands the app a raw string (getValue(key).asString() in Phase 3), never a parsed
// number: a missing value would arrive from getNumber() as 0, and clamping 0 gives τ 0.80, looser
// than the 0.90 default (Pitfall 9).
type Case = { name: string; key: PolicyKey; raw: string | undefined; expected: ClampResult };

const NUMBER_CASES: Case[] = [
  {
    name: 'trust_tau: a missing value gives the default, not the 0.8 floor',
    key: 'trust_tau',
    raw: undefined,
    expected: { value: 0.9, source: 'default' },
  },
  {
    name: 'trust_tau: an empty string gives the default, not the 0.8 floor',
    key: 'trust_tau',
    raw: '',
    expected: { value: 0.9, source: 'default' },
  },
  {
    name: 'trust_tau: text that is not a number gives the default',
    key: 'trust_tau',
    raw: 'abc',
    expected: { value: 0.9, source: 'default' },
  },
  {
    name: 'trust_tau: Infinity is not a plain decimal, so it gives the default',
    key: 'trust_tau',
    raw: 'Infinity',
    expected: { value: 0.9, source: 'default' },
  },
  {
    name: 'trust_tau: an exponent is not a plain decimal, so it gives the default',
    key: 'trust_tau',
    raw: '9e-1',
    expected: { value: 0.9, source: 'default' },
  },
  {
    name: 'trust_tau: 0.5 clamps up to the 0.8 floor',
    key: 'trust_tau',
    raw: '0.5',
    expected: { value: 0.8, source: 'clamped' },
  },
  {
    name: 'trust_tau: a negative number clamps up to the 0.8 floor',
    key: 'trust_tau',
    raw: '-0.5',
    expected: { value: 0.8, source: 'clamped' },
  },
  {
    name: 'trust_tau: 0.99 clamps down to the 0.97 ceiling',
    key: 'trust_tau',
    raw: '0.99',
    expected: { value: 0.97, source: 'clamped' },
  },
  {
    name: 'trust_tau: 0.92 is in range, so it is used as sent',
    key: 'trust_tau',
    raw: '0.92',
    expected: { value: 0.92, source: 'remote' },
  },
  {
    name: 'trust_tau: surrounding whitespace is trimmed before parsing',
    key: 'trust_tau',
    raw: ' 0.92\n',
    expected: { value: 0.92, source: 'remote' },
  },
  {
    name: 'trust_window: 1000 clamps down to the 500 ceiling',
    key: 'trust_window',
    raw: '1000',
    expected: { value: 500, source: 'clamped' },
  },
  {
    name: 'trust_window: 20.5 is not whole, so it gives the default',
    key: 'trust_window',
    raw: '20.5',
    expected: { value: 200, source: 'default' },
  },
  {
    name: 'trust_window: hex is not a plain decimal, so it gives the default',
    key: 'trust_window',
    raw: '0x10',
    expected: { value: 200, source: 'default' },
  },
  {
    name: 'trust_window: 250.0 parses to a whole number, so it is used as sent',
    key: 'trust_window',
    raw: '250.0',
    expected: { value: 250, source: 'remote' },
  },
  {
    name: 'cloud_deadline_ms: 2500 clamps up to the 3000 floor',
    key: 'cloud_deadline_ms',
    raw: '2500',
    expected: { value: 3000, source: 'clamped' },
  },
];

const ENUM_CASES: Case[] = [
  {
    name: 'cloud_model_id: an allowlisted model is used as sent',
    key: 'cloud_model_id',
    raw: 'gemini-3.5-flash-lite',
    expected: { value: 'gemini-3.5-flash-lite', source: 'remote' },
  },
  {
    name: 'cloud_model_id: a model off the allowlist gives the default',
    key: 'cloud_model_id',
    raw: 'gemini-1.0-pro',
    expected: { value: 'gemini-3.8-flash', source: 'default' },
  },
  {
    name: 'cloud_model_id: matching is exact, so another case gives the default',
    key: 'cloud_model_id',
    raw: 'GEMINI-3.8-FLASH',
    expected: { value: 'gemini-3.8-flash', source: 'default' },
  },
  {
    name: 'cloud_model_id: a missing value gives the default',
    key: 'cloud_model_id',
    raw: undefined,
    expected: { value: 'gemini-3.8-flash', source: 'default' },
  },
  {
    name: 'cloud_thinking_level: LOW is used as sent',
    key: 'cloud_thinking_level',
    raw: 'LOW',
    expected: { value: 'LOW', source: 'remote' },
  },
  {
    name: 'cloud_thinking_level: MINIMAL, which the teacher model rejects, gives the default',
    key: 'cloud_thinking_level',
    raw: 'MINIMAL',
    expected: { value: 'LOW', source: 'default' },
  },
  {
    name: 'prompt_version: the frozen version is used as sent',
    key: 'prompt_version',
    raw: 'p2-2026-11-16',
    expected: { value: 'p2-2026-11-16', source: 'remote' },
  },
  {
    name: 'prompt_version: day0, retired once the repo template went live (04-06), gives the default',
    key: 'prompt_version',
    raw: 'day0',
    expected: { value: 'p2-2026-11-16', source: 'default' },
  },
  {
    name: 'prompt_version: an unbundled version gives the default',
    key: 'prompt_version',
    raw: 'v2',
    expected: { value: 'p2-2026-11-16', source: 'default' },
  },
];

const BOOLEAN_CASES: Case[] = [
  {
    name: 'local_routing_kill_switch: true is used as sent',
    key: 'local_routing_kill_switch',
    raw: 'true',
    expected: { value: true, source: 'remote' },
  },
  {
    name: 'local_routing_kill_switch: false is used as sent',
    key: 'local_routing_kill_switch',
    raw: 'false',
    expected: { value: false, source: 'remote' },
  },
  {
    name: 'local_routing_kill_switch: TRUE is not exactly true, so it gives the default',
    key: 'local_routing_kill_switch',
    raw: 'TRUE',
    expected: { value: false, source: 'default' },
  },
  {
    name: 'local_routing_kill_switch: 1 is not exactly true, so it gives the default',
    key: 'local_routing_kill_switch',
    raw: '1',
    expected: { value: false, source: 'default' },
  },
  {
    name: 'local_routing_kill_switch: a missing value gives the default',
    key: 'local_routing_kill_switch',
    raw: undefined,
    expected: { value: false, source: 'default' },
  },
];

describe('clampParam on the raw Remote Config string', () => {
  for (const { name, key, raw, expected } of [...NUMBER_CASES, ...ENUM_CASES, ...BOOLEAN_CASES]) {
    it(name, () => {
      expect(clampParam(key, raw)).toStrictEqual(expected);
    });
  }

  // T-01-06: whatever the console holds, the value the app uses stays inside the bundled bounds and
  // allowlists, so a garbage value can never loosen τ below 0.80 or pick an unlisted model.
  const HOSTILE = [
    undefined,
    '',
    ' ',
    'abc',
    'NaN',
    'Infinity',
    '-Infinity',
    '1e3',
    '0x10',
    '-1',
    '0',
    '20.5',
    '1'.repeat(400),
    'true',
    'TRUE',
    'MINIMAL',
    'gemini-1.0-pro',
    '__proto__',
    '\u0000',
  ];

  it('never throws, and never leaves a value outside its bounds or allowlist', () => {
    for (const key of POLICY_KEYS) {
      const spec = POLICY[key];
      for (const raw of HOSTILE) {
        const { value } = clampParam(key, raw);
        const where = `${key} from ${JSON.stringify(raw)}`;
        if (spec.kind === 'number') {
          expect(value, where).toBeGreaterThanOrEqual(spec.min);
          expect(value, where).toBeLessThanOrEqual(spec.max);
          if (spec.integer) expect(Number.isInteger(value), where).toBe(true);
        } else if (spec.kind === 'enum') {
          expect(spec.allowed, where).toContain(value);
        } else {
          expect(typeof value, where).toBe('boolean');
        }
      }
    }
  });
});
