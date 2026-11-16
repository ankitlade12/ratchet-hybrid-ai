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
  prompt_version: { kind: 'enum', default: 'day0', allowed: ['day0'] },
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

// RED stub: the contract's names, types and data, with the typed-getter behavior the plan rules
// out (getNumber, asString and asBoolean on the fetched value). GREEN replaces clampParam.
export function clampParam<K extends PolicyKey>(key: K, raw: string | undefined): ClampResult<K> {
  const spec: ParamSpec = POLICY[key];
  const text = raw ?? '';
  if (spec.kind === 'number') {
    const parsed = Number(text);
    const n = Number.isNaN(parsed) ? 0 : parsed;
    const value = Math.min(spec.max, Math.max(spec.min, n));
    return { value, source: value === n ? 'remote' : 'clamped' } as ClampResult<K>;
  }
  if (spec.kind === 'enum') return { value: text, source: 'remote' } as ClampResult<K>;
  const truthy = ['1', 'true', 't', 'yes', 'y', 'on'];
  return { value: truthy.includes(text.toLowerCase()), source: 'remote' } as ClampResult<K>;
}
