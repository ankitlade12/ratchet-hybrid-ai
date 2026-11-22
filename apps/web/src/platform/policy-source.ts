import {
  type ClampSource,
  clampParam,
  type EffectivePolicy,
  POLICY_KEYS,
  type PolicyKey,
  type PolicySource,
  type PolicyValue,
} from '@ratchet/router';

// A policy source that also says where each value came from: set remotely, clamped to its bounds,
// or the bundled default (D-04). Settings shows the tags; the router reads only snapshot().
export type ClampedPolicySource = PolicySource & { sources(): Record<PolicyKey, ClampSource> };
export type ResolvedPolicy = {
  policy: EffectivePolicy;
  sources: Record<PolicyKey, ClampSource>;
};
// The raw string for one key, or undefined when it is missing.
export type PolicyRead = (key: PolicyKey) => string | undefined;

// Every POLICY_KEYS entry through clampParam, into the EffectivePolicy fields of the lab's mapping
// (LAB_POLICY in packages/router/src/lab/lab-root.ts), keeping each key's ClampSource. clampParam
// never throws: an invalid value gives the bundled default, an out-of-range number its bound.
export function resolvePolicy(read: PolicyRead): ResolvedPolicy {
  const sources: Partial<Record<PolicyKey, ClampSource>> = {};
  const value = <K extends PolicyKey>(key: K): PolicyValue<K> => {
    const clamped = clampParam(key, read(key));
    sources[key] = clamped.source;
    return clamped.value;
  };
  const policy: EffectivePolicy = Object.freeze({
    tau: value('trust_tau'),
    window: value('trust_window'),
    shadowRate: value('shadow_rate'),
    bankMinSize: value('bank_min_size'),
    cloudDeadlineMs: value('cloud_deadline_ms'),
    draftHeavyEditRatio: value('draft_heavy_edit_ratio'),
    cloudModelId: value('cloud_model_id'),
    thinkingLevel: value('cloud_thinking_level'),
    promptVersion: value('prompt_version'),
    killSwitch: value('local_routing_kill_switch'),
  });
  const complete: Partial<Record<PolicyKey, ClampSource>> = {};
  for (const key of POLICY_KEYS) {
    const source = sources[key];
    if (source === undefined) throw new TypeError(`resolvePolicy: ${key} has no field`);
    complete[key] = source;
  }
  return { policy, sources: complete as Record<PolicyKey, ClampSource> };
}

// The clamped bundled defaults: what Remote Config falls back to, read with nothing set.
export function bundledPolicy(): ClampedPolicySource {
  const { policy, sources } = resolvePolicy(() => undefined);
  return { snapshot: () => policy, sources: () => ({ ...sources }) };
}

// RED stub (plan 03-02 Task 2): the Remote Config source arrives in GREEN.
export type RemoteConfigSeams = {
  getValue(key: PolicyKey): { asString(): string; getSource(): string };
  ensureInitialized(): Promise<void>;
  fetchAndActivate(): Promise<boolean>;
};
export async function createRemoteConfigPolicy(
  _seams: RemoteConfigSeams,
): Promise<ClampedPolicySource & { refreshed: Promise<void> }> {
  return { ...bundledPolicy(), refreshed: Promise.resolve() };
}
