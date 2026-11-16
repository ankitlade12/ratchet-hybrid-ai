import { type ParamSpec, POLICY, POLICY_KEYS, type PolicyKey } from './policy.ts';

// The Remote Config REST template shape, limited to what this repo deploys: parameters only, with
// no conditions and no parameter groups (a grouped parameter would appear only under the group).
export type RemoteConfigValueType = 'NUMBER' | 'STRING' | 'BOOLEAN' | 'JSON';
export type RemoteConfigParameter = {
  readonly defaultValue: { readonly value: string };
  readonly valueType: RemoteConfigValueType;
  readonly description: string;
};
export type RemoteConfigTemplate = {
  readonly parameters: Readonly<Record<string, RemoteConfigParameter>>;
};

// What each parameter is, in the console's words. Defaults, bounds and allowlists come from the
// schema, so a description can never state a stale value.
const LABELS: Readonly<Record<PolicyKey, string>> = {
  trust_tau: 'Trust bound τ',
  trust_window: 'Trust window, in gated outcomes',
  shadow_rate: 'Shadow-check rate p',
  bank_min_size: 'Minimum bank size, in examples',
  cloud_deadline_ms: 'Cloud deadline, in milliseconds',
  draft_heavy_edit_ratio: 'Draft heavy-edit ratio',
  cloud_model_id: 'Cloud model ID',
  cloud_thinking_level: 'Cloud thinking level',
  prompt_version: 'Prompt set version',
  local_routing_kill_switch: 'Local-routing kill switch; true turns off on-device routing',
};

// Pure: the template for the given policy, in schema order (D-24). Descriptions stay within
// Remote Config's 256-character limit, which template.test.ts checks.
export function buildTemplate(
  policy: Readonly<Record<PolicyKey, ParamSpec>> = POLICY,
): RemoteConfigTemplate {
  return {
    parameters: Object.fromEntries(
      POLICY_KEYS.map((key) => [key, toParameter(LABELS[key], policy[key])]),
    ),
  };
}

function toParameter(label: string, spec: ParamSpec): RemoteConfigParameter {
  const defaultValue = { value: String(spec.default) };
  switch (spec.kind) {
    case 'number': {
      const plain = spec.integer ? 'whole number' : 'decimal';
      return {
        defaultValue,
        valueType: 'NUMBER',
        description: `${label}. Default ${spec.default}. Bounds ${spec.min}–${spec.max}; the app clamps out-of-range values to the bundled bounds and uses the default for any value that is not a plain ${plain}.`,
      };
    }
    case 'enum':
      return {
        defaultValue,
        valueType: 'STRING',
        description: `${label}. Default ${spec.default}. Allowed: ${spec.allowed.join(', ')}; the app uses the default for any other value.`,
      };
    case 'boolean':
      return {
        defaultValue,
        valueType: 'BOOLEAN',
        description: `${label}. Default ${spec.default}. Only true or false; the app uses the default for any other value.`,
      };
  }
}
