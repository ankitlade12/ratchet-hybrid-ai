import { type ParamSpec, POLICY, type PolicyKey } from './policy.ts';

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

// RED stub: the research's hand-written template, kept in step with the schema by hand. GREEN
// derives every parameter from the policy it is given.
export function buildTemplate(
  _policy: Readonly<Record<PolicyKey, ParamSpec>> = POLICY,
): RemoteConfigTemplate {
  return {
    parameters: {
      trust_tau: {
        defaultValue: { value: '0.9' },
        valueType: 'NUMBER',
        description:
          'Trust bound τ. Default 0.90. Bounds 0.80–0.97; out-of-range values are clamped by the app.',
      },
      trust_window: {
        defaultValue: { value: '200' },
        valueType: 'NUMBER',
        description: 'Gated outcomes in the trust window. Default 200. Bounds 50–500.',
      },
      shadow_rate: {
        defaultValue: { value: '0.2' },
        valueType: 'NUMBER',
        description: 'Shadow-check rate p. Default 0.20. Bounds 0.05–0.50.',
      },
      bank_min_size: {
        defaultValue: { value: '3' },
        valueType: 'NUMBER',
        description: 'Minimum bank size. Default 3. Bounds 3–10.',
      },
      cloud_deadline_ms: {
        defaultValue: { value: '8000' },
        valueType: 'NUMBER',
        description: 'Cloud deadline in ms. Default 8000. Bounds 3000–20000.',
      },
      draft_heavy_edit_ratio: {
        defaultValue: { value: '0.3' },
        valueType: 'NUMBER',
        description: 'Draft heavy-edit ratio. Default 0.30. Bounds 0.1–0.5.',
      },
      cloud_model_id: {
        defaultValue: { value: 'gemini-3.8-flash' },
        valueType: 'STRING',
        description: 'Cloud model ID. Must be on the bundled allowlist.',
      },
      cloud_thinking_level: {
        defaultValue: { value: 'LOW' },
        valueType: 'STRING',
        description: 'Cloud thinking level. Bundled allowlist: LOW.',
      },
      prompt_version: {
        defaultValue: { value: '<bundled>' },
        valueType: 'STRING',
        description: 'Prompt set version. Bundled versions only.',
      },
      local_routing_kill_switch: {
        defaultValue: { value: 'false' },
        valueType: 'BOOLEAN',
        description: 'true stops all local routing. Default false.',
      },
    },
  };
}
