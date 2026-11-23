import { LAB_POLICY, POLICY_KEYS, type PolicyKey } from '@ratchet/router';
import { describe, expect, test, vi } from 'vitest';
import {
  bundledPolicy,
  createRemoteConfigPolicy,
  type RemoteConfigSeams,
  resolvePolicy,
  withTeacher,
} from './policy-source.ts';

const ALL_DEFAULT = Object.fromEntries(POLICY_KEYS.map((key) => [key, 'default']));

describe('resolvePolicy', () => {
  test('with every value missing it equals the bundled defaults, every source default', () => {
    const { policy, sources } = resolvePolicy(() => undefined);
    expect(policy).toEqual(LAB_POLICY);
    expect(sources).toEqual(ALL_DEFAULT);
    expect(Object.keys(sources)).toEqual([...POLICY_KEYS]);
  });

  test('a remote value in range is used, with source remote', () => {
    const { policy, sources } = resolvePolicy((key) => (key === 'trust_tau' ? '0.85' : undefined));
    expect(policy.tau).toBe(0.85);
    expect(sources.trust_tau).toBe('remote');
  });

  test('a remote value out of range clamps, with source clamped', () => {
    const { policy, sources } = resolvePolicy((key) =>
      key === 'trust_tau' ? '0.99' : key === 'cloud_deadline_ms' ? '100' : undefined,
    );
    expect(policy.tau).toBe(0.97);
    expect(policy.cloudDeadlineMs).toBe(3000);
    expect(sources.trust_tau).toBe('clamped');
    expect(sources.cloud_deadline_ms).toBe('clamped');
  });

  test('a malformed value gives the default, with source default', () => {
    const { policy, sources } = resolvePolicy((key) =>
      key === 'local_routing_kill_switch' ? 'yes' : undefined,
    );
    expect(policy.killSwitch).toBe(false);
    expect(sources.local_routing_kill_switch).toBe('default');
  });

  test('bundledPolicy reads nothing and tags every key default', () => {
    const policy = bundledPolicy();
    expect(policy.snapshot()).toEqual(LAB_POLICY);
    expect(policy.sources()).toEqual(ALL_DEFAULT);
  });
});

// Narrow Remote Config seams over a plain table: each value with the source Remote Config reports.
function seams(
  table: Partial<Record<PolicyKey, [value: string, source: string]>>,
  calls: Partial<{
    ensureInitialized: () => Promise<void>;
    fetchAndActivate: () => Promise<boolean>;
  }> = {},
): RemoteConfigSeams {
  return {
    getValue(key) {
      const [value, source] = table[key] ?? ['', 'static'];
      return { asString: () => value, getSource: () => source };
    },
    ensureInitialized: calls.ensureInitialized ?? (async () => {}),
    fetchAndActivate: calls.fetchAndActivate ?? (async () => false),
  };
}

describe('createRemoteConfigPolicy', () => {
  test('a value Remote Config set remotely is clamped and tagged remote', async () => {
    const policy = await createRemoteConfigPolicy(
      seams({ trust_tau: ['0.85', 'remote'], shadow_rate: ['0.9', 'remote'] }),
    );
    expect(policy.snapshot().tau).toBe(0.85);
    expect(policy.snapshot().shadowRate).toBe(0.5);
    expect(policy.sources()).toMatchObject({ trust_tau: 'remote', shadow_rate: 'clamped' });
  });

  test('a value whose Remote Config source is not remote reads as missing', async () => {
    const policy = await createRemoteConfigPolicy(
      seams({ trust_tau: ['0.85', 'default'], trust_window: ['300', 'static'] }),
    );
    expect(policy.snapshot()).toEqual(LAB_POLICY);
    expect(policy.sources()).toEqual(ALL_DEFAULT);
  });

  test('boot never waits more than 2 s for Remote Config to load its cached values', async () => {
    vi.useFakeTimers();
    try {
      const pending = createRemoteConfigPolicy(
        seams(
          { trust_tau: ['0.85', 'remote'] },
          { ensureInitialized: () => new Promise(() => {}) },
        ),
      );
      await vi.advanceTimersByTimeAsync(2000);
      const policy = await pending;
      expect(policy.snapshot().tau).toBe(0.85);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a background fetch that reports a change re-resolves the policy', async () => {
    const table: Partial<Record<PolicyKey, [string, string]>> = {};
    let activate: (changed: boolean) => void = () => {};
    const policy = await createRemoteConfigPolicy(
      seams(table, {
        fetchAndActivate: () =>
          new Promise((resolve) => {
            activate = resolve;
          }),
      }),
    );
    expect(policy.snapshot().tau).toBe(0.9);
    table.trust_tau = ['0.92', 'remote'];
    activate(true);
    await policy.refreshed;
    expect(policy.snapshot().tau).toBe(0.92);
    expect(policy.sources().trust_tau).toBe('remote');
  });

  // Code review WR-06: a page routes with the teacher it booted with, because the version keys its
  // trust is kept under were built from that one (a changed teacher restarts trust at the next
  // boot, with its notice); every other value follows Remote Config as it lands.
  test('withTeacher keeps the boot-time teacher while every other value follows the policy', async () => {
    const table: Partial<Record<PolicyKey, [string, string]>> = {};
    let activate: (changed: boolean) => void = () => {};
    const live = await createRemoteConfigPolicy(
      seams(table, {
        fetchAndActivate: () =>
          new Promise((resolve) => {
            activate = resolve;
          }),
      }),
    );
    const booted = live.snapshot().cloudModelId;
    const pinned = withTeacher(live, booted);
    table.trust_tau = ['0.92', 'remote'];
    table.cloud_model_id = ['gemini-3.5-flash-lite', 'remote'];
    activate(true);
    await live.refreshed;
    expect(live.snapshot().cloudModelId).toBe('gemini-3.5-flash-lite');
    expect(pinned.snapshot()).toEqual({ ...live.snapshot(), cloudModelId: booted });
    expect(pinned.snapshot().tau).toBe(0.92);
    expect(pinned.sources()).toEqual(live.sources());
  });

  test('a failed fetch keeps the current values and logs only the error code', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failure = Object.assign(new Error('kettle text from a response'), {
        code: 'remoteconfig/fetch-timeout',
      });
      const policy = await createRemoteConfigPolicy(
        seams(
          { trust_tau: ['0.85', 'remote'] },
          { fetchAndActivate: () => Promise.reject(failure) },
        ),
      );
      await policy.refreshed;
      expect(policy.snapshot().tau).toBe(0.85);
      const lines = logged.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(lines).toContain('remoteconfig/fetch-timeout');
      expect(lines).not.toContain('kettle');
    } finally {
      logged.mockRestore();
    }
  });
});
