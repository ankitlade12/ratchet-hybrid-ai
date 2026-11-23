import {
  type ClampSource,
  clampParam,
  type EffectivePolicy,
  POLICY_KEYS,
  type PolicyKey,
  type PolicySource,
  type PolicyValue,
} from '@ratchet/router';
import { reportFailure } from './errors.ts';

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

// The policy a page routes with (code review WR-06): every value as the source has it now, except
// the teacher model, which stays the one the page booted with. The version keys its trust is kept
// under were built from that teacher, so a teacher Remote Config changes later takes over at the
// next boot, where the changed key restarts trust with its notice (TRUST-03, D-17).
export function withTeacher(
  policy: ClampedPolicySource,
  cloudModelId: string,
): ClampedPolicySource {
  return {
    snapshot: () => ({ ...policy.snapshot(), cloudModelId }),
    sources: () => policy.sources(),
  };
}

// The narrow Remote Config calls the policy source needs (firebase/remote-config's getValue,
// ensureInitialized and fetchAndActivate on one instance), so it is tested without Firebase.
export type RemoteConfigSeams = {
  getValue(key: PolicyKey): { asString(): string; getSource(): string };
  ensureInitialized(): Promise<void>;
  fetchAndActivate(): Promise<boolean>;
};
export type RemoteConfigPolicyOptions = {
  // How long boot waits for Remote Config to load its cached values (default 2 s).
  initTimeoutMs?: number;
  onError?: (error: unknown) => void;
};
export type RemoteConfigPolicy = ClampedPolicySource & {
  // Settles when the background fetch has, after any re-resolve it caused.
  refreshed: Promise<void>;
};

// Remote Config in front of the bundled defaults (D-04, research P6). Every key goes through
// clampParam, and a value whose source is not remote reads as missing, so a bundled default is
// never tagged as set remotely. Boot waits at most 2 s for the cached values, then resolves; a
// background fetchAndActivate re-resolves when it reports a change. Failures keep the current
// values and log the error's code only.
export async function createRemoteConfigPolicy(
  seams: RemoteConfigSeams,
  options: RemoteConfigPolicyOptions = {},
): Promise<RemoteConfigPolicy> {
  const onError = options.onError ?? ((error: unknown) => reportFailure('Remote Config', error));
  const read = (): ResolvedPolicy =>
    resolvePolicy((key) => {
      const value = seams.getValue(key);
      return value.getSource() === 'remote' ? value.asString() : undefined;
    });
  let initialized = false;
  const init = Promise.resolve()
    .then(() => seams.ensureInitialized())
    .then(
      () => {
        initialized = true;
      },
      (error: unknown) => {
        initialized = true;
        onError(error);
      },
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, options.initTimeoutMs ?? 2000);
  });
  await Promise.race([init, timeout]);
  clearTimeout(timer);
  let current = read();
  // Cached values that loaded after the wait still apply once they arrive.
  if (!initialized) {
    void init.then(() => {
      current = read();
    });
  }
  const refreshed = Promise.resolve()
    .then(() => seams.fetchAndActivate())
    .then((changed) => {
      if (changed) current = read();
    }, onError);
  return {
    snapshot: () => current.policy,
    sources: () => ({ ...current.sources }),
    refreshed,
  };
}
