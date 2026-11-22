// The one policy schema (D-24): every Remote Config default, bound and allowlist lives here, and
// the template, the app's clamp and (from Phase 4) the rules' bounds are all read from it.
// Pure data plus clampParam, with no Firebase dependency.

type NumberSpec = {
  readonly kind: 'number';
  readonly default: number;
  readonly min: number;
  readonly max: number;
  readonly integer: boolean;
};
type EnumSpec = {
  readonly kind: 'enum';
  readonly default: string;
  readonly allowed: readonly string[];
};
type BooleanSpec = { readonly kind: 'boolean'; readonly default: boolean };
export type ParamSpec = NumberSpec | EnumSpec | BooleanSpec;

// The PRD's Numbers table and D-25, in schema order. Keys are Remote Config parameter names.
export const POLICY = {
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
  // The frozen prompt set (02-17 lock, packages/router/prompts.lock.json version). day0 stays
  // allowed so the deployed template's value reads as valid until the next approved deploy.
  prompt_version: { kind: 'enum', default: 'p2-2026-11-16', allowed: ['day0', 'p2-2026-11-16'] },
  local_routing_kill_switch: { kind: 'boolean', default: false },
} as const satisfies Record<string, ParamSpec>;

export type PolicyKey = keyof typeof POLICY;

// Object.keys widens to string[]; POLICY is a closed literal, so its own keys are exactly PolicyKey.
export const POLICY_KEYS: readonly PolicyKey[] = Object.keys(POLICY) as PolicyKey[];

// Fixed by the PRD (2 disagreements in a category's last 10), so never a Remote Config parameter.
export const DEMOTION = { disagreements: 2, lastN: 10 } as const;

type SpecValue<S> = S extends { readonly kind: 'number' }
  ? number
  : S extends { readonly kind: 'enum'; readonly allowed: readonly (infer A)[] }
    ? A
    : S extends { readonly kind: 'boolean' }
      ? boolean
      : never;
export type PolicyValue<K extends PolicyKey> = SpecValue<(typeof POLICY)[K]>;
export type ClampSource = 'remote' | 'clamped' | 'default';
export type ClampResult<K extends PolicyKey = PolicyKey> = {
  readonly value: PolicyValue<K>;
  readonly source: ClampSource;
};

type Clamped = { readonly value: number | string | boolean; readonly source: ClampSource };

const PLAIN_DECIMAL = /^-?(\d+(\.\d+)?|\.\d+)$/;

// Reads the raw string Remote Config hands over (getValue(key).asString() in Phase 3), never
// getNumber(): a missing value arrives from getNumber() as 0, and clamping 0 would give τ 0.80,
// looser than the 0.90 default (Pitfall 9). Never throws: a value that is not valid for its
// parameter gives the bundled default, and a number out of range gives the nearest bound.
// The overload gives callers the value type of the key they pass; the spec stored under that key
// is what decides it.
export function clampParam<K extends PolicyKey>(key: K, raw: string | undefined): ClampResult<K>;
export function clampParam(key: PolicyKey, raw: string | undefined): Clamped {
  return clampSpec(POLICY[key], raw);
}

function clampSpec(spec: ParamSpec, raw: string | undefined): Clamped {
  const fallback: Clamped = { value: spec.default, source: 'default' };
  if (spec.kind === 'number') return clampNumber(spec, raw) ?? fallback;
  if (spec.kind === 'enum') {
    return raw !== undefined && spec.allowed.includes(raw)
      ? { value: raw, source: 'remote' }
      : fallback;
  }
  return raw === 'true' || raw === 'false' ? { value: raw === 'true', source: 'remote' } : fallback;
}

// null when the string is not a plain decimal, or not whole for an integer parameter.
function clampNumber(spec: NumberSpec, raw: string | undefined): Clamped | null {
  const text = raw?.trim() ?? '';
  if (!PLAIN_DECIMAL.test(text)) return null;
  const n = Number(text);
  if (spec.integer && !Number.isInteger(n)) return null;
  if (n < spec.min) return { value: spec.min, source: 'clamped' };
  if (n > spec.max) return { value: spec.max, source: 'clamped' };
  return { value: n, source: 'remote' };
}
