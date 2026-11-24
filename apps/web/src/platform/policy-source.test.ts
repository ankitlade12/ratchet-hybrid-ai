import { LAB_POLICY, POLICY_KEYS, type PolicyKey } from '@ratchet/router';
import { describe, expect, test, vi } from 'vitest';
import {
  bundledPolicy,
  createRemoteConfigPolicy,
  type PolicyPeers,
  policyRevision,
  type RemoteConfigSeams,
  resolvePolicy,
  type TeamPolicyReader,
  withTeacher,
  withTeamPolicy,
} from './policy-source.ts';
import { type PolicyTeam, readTeamPolicy, type TeamPolicyMeta } from './team-policy.ts';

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
// The real-time stream says nothing unless a test drives it (realtime(), below).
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
    activate: async () => false,
    onConfigUpdate: () => () => {},
  };
}

type ConfigObserver = Parameters<RemoteConfigSeams['onConfigUpdate']>[0];

// Remote Config with a real-time stream the test drives, as @firebase/remote-config 0.10 behaves
// (RESEARCH Pitfall 5): the stream fetches new values and stores them without activating them, then
// calls `next`; only activate() makes them current. While the page is hidden the SDK closes the
// stream, so values published meanwhile wait, fetched or not, until `next` once it is visible.
function realtime(initial: Partial<Record<PolicyKey, string>> = {}) {
  const active: Partial<Record<PolicyKey, string>> = { ...initial };
  let fetched: Partial<Record<PolicyKey, string>> = {};
  const observers: ConfigObserver[] = [];
  const activated = vi.fn(async () => {
    const changed = Object.keys(fetched).length > 0;
    Object.assign(active, fetched);
    fetched = {};
    return changed;
  });
  const remote: RemoteConfigSeams = {
    getValue(key) {
      const value = active[key];
      return value === undefined
        ? { asString: () => '', getSource: () => 'static' }
        : { asString: () => value, getSource: () => 'remote' };
    },
    ensureInitialized: async () => {},
    fetchAndActivate: async () => false,
    activate: activated,
    onConfigUpdate(observer) {
      observers.push(observer);
      return () => {
        observers.splice(observers.indexOf(observer), 1);
      };
    },
  };
  return {
    seams: remote,
    observers,
    activated,
    // A publish the stream hasn't announced yet: fetched, not active.
    publish(values: Partial<Record<PolicyKey, string>>) {
      fetched = { ...fetched, ...values };
    },
    // The stream announces the update.
    next() {
      const keys = new Set(Object.keys(fetched));
      for (const observer of [...observers]) observer.next({ getUpdatedKeys: () => keys });
    },
    push(values: Partial<Record<PolicyKey, string>>) {
      this.publish(values);
      this.next();
    },
    fail(error: unknown) {
      for (const observer of [...observers]) observer.error(error as never);
    },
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

// A team policy layer in place of the real one: the document it holds, read as the layer reads it,
// and its listeners told whenever the test changes it.
function teamReader(team: PolicyTeam | null = null) {
  let doc: Record<string, number | string> | null = null;
  let meta: TeamPolicyMeta | null = null;
  const listeners = new Set<() => void>();
  const reader: TeamPolicyReader = {
    values: () => readTeamPolicy(doc),
    meta: () => meta,
    team: () => team,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    reader,
    set(next: Record<string, number | string> | null, by = 'leadUid') {
      doc = next;
      meta = next === null ? null : { updatedBy: by, updatedAt: 1_795_000_000_000 };
      for (const listener of [...listeners]) listener();
    },
  };
}

const SANDBOX_TEAM: PolicyTeam = {
  teamId: 'leadUid',
  name: 'Sandbox',
  sandbox: true,
  role: 'lead',
};

describe('the team policy between Remote Config and the clamp (D-29, D-31)', () => {
  test('the team’s three values take the place of Remote Config’s; every other key keeps Remote Config’s', async () => {
    const remote = await createRemoteConfigPolicy(
      seams({
        trust_tau: ['0.85', 'remote'],
        shadow_rate: ['0.25', 'remote'],
        cloud_deadline_ms: ['9000', 'remote'],
      }),
    );
    const team = teamReader(SANDBOX_TEAM);
    const policy = withTeamPolicy(remote, team.reader);
    expect(policy.snapshot()).toEqual(remote.snapshot());
    expect(policy.sources()).toEqual(remote.sources());
    expect(policy.teamPolicy()).toBeNull();

    team.set({ tau: 0.95, shadowRate: 1 / 3, window: 300 });
    expect(policy.snapshot()).toMatchObject({
      tau: 0.95,
      shadowRate: 1 / 3,
      window: 300,
      cloudDeadlineMs: 9000,
      bankMinSize: 3,
    });
    expect(policy.sources()).toMatchObject({
      trust_tau: 'team',
      shadow_rate: 'team',
      trust_window: 'team',
      cloud_deadline_ms: 'remote',
      bank_min_size: 'default',
    });
    // Ratchet's own values stay beneath, for the form's “Ratchet’s default” (D-32).
    expect(policy.defaults()).toMatchObject({ tau: 0.85, shadowRate: 0.25, window: 200 });
    expect(policy.teamPolicy()).toEqual({
      team: SANDBOX_TEAM,
      updatedBy: 'leadUid',
      updatedAt: 1_795_000_000_000,
    });
  });

  test('a team value past a bound is held there, whatever the document holds (T-04-15)', () => {
    const team = teamReader(SANDBOX_TEAM);
    const policy = withTeamPolicy(bundledPolicy(), team.reader);
    team.set({ tau: 0.99, shadowRate: 0.9, window: 9000 });
    expect(policy.snapshot()).toMatchObject({ tau: 0.97, shadowRate: 0.5, window: 500 });
    expect(policy.sources()).toMatchObject({
      trust_tau: 'clamped',
      shadow_rate: 'clamped',
      trust_window: 'clamped',
    });
    // A value that isn't one of its parameter's reads as missing: the bundled default applies.
    team.set({ tau: 'high', shadowRate: 0.2, window: 120.5 });
    expect(policy.snapshot()).toMatchObject({ tau: 0.9, shadowRate: 0.2, window: 200 });
    expect(policy.sources()).toMatchObject({
      trust_tau: 'default',
      shadow_rate: 'team',
      trust_window: 'default',
    });
  });

  test('the kill switch stays Remote Config’s: a team document can’t set it', async () => {
    const remote = await createRemoteConfigPolicy(
      seams({ local_routing_kill_switch: ['true', 'remote'] }),
    );
    const team = teamReader(SANDBOX_TEAM);
    const policy = withTeamPolicy(remote, team.reader);
    team.set({ tau: 0.8, shadowRate: 0.05, window: 50, killSwitch: 0 });
    expect(policy.snapshot().killSwitch).toBe(true);
    expect(policy.sources().local_routing_kill_switch).toBe('remote');
  });

  test('its listeners hear a team change and a Remote Config change, and the revision signal moves', async () => {
    const table: Partial<Record<PolicyKey, [string, string]>> = {};
    let activate: (changed: boolean) => void = () => {};
    const remote = await createRemoteConfigPolicy(
      seams(table, {
        fetchAndActivate: () =>
          new Promise((resolve) => {
            activate = resolve;
          }),
      }),
    );
    const team = teamReader(SANDBOX_TEAM);
    const policy = withTeacher(withTeamPolicy(remote, team.reader), 'gemini-3.8-flash');
    const heard = vi.fn();
    policy.subscribe(heard);
    const revision = policyRevision(policy);
    expect(policyRevision(policy)).toBe(revision);

    team.set({ tau: 0.95, shadowRate: 0.2, window: 200 });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(revision.value).toBe(1);
    expect(policy.snapshot().tau).toBe(0.95);

    table.shadow_rate = ['0.1', 'remote'];
    activate(true);
    await remote.refreshed;
    // The team still sets the double-checks; Ratchet's default beneath it moved.
    expect(heard).toHaveBeenCalledTimes(2);
    expect(policy.snapshot().shadowRate).toBe(0.2);
    expect(policy.defaults().shadowRate).toBe(0.1);
    expect(policy.teamPolicy()?.team).toEqual(SANDBOX_TEAM);
  });

  test('a fetch that changes nothing tells nobody', async () => {
    const remote = await createRemoteConfigPolicy(
      seams({ trust_tau: ['0.85', 'remote'] }, { fetchAndActivate: async () => true }),
    );
    const heard = vi.fn();
    remote.subscribe(heard);
    await remote.refreshed;
    expect(heard).not.toHaveBeenCalled();
  });

  test('the bundled policy never changes and has no team policy', () => {
    const policy = bundledPolicy();
    expect(policy.defaults()).toEqual(policy.snapshot());
    expect(policy.teamPolicy()).toBeNull();
    expect(() => policy.subscribe(() => {})()).not.toThrow();
  });
});

describe('real-time Remote Config (D-30, Pitfall 5)', () => {
  test('a `next` activates the update once, then re-resolves, then tells the listeners', async () => {
    const rc = realtime();
    const policy = await createRemoteConfigPolicy(rc.seams);
    // One listener on the stream for the page's life.
    expect(rc.observers).toHaveLength(1);
    const heard: boolean[] = [];
    policy.subscribe(() => heard.push(policy.snapshot().killSwitch));
    rc.push({ local_routing_kill_switch: 'true' });
    // Fetched is not active: nothing changes before activate() settles.
    expect(policy.snapshot().killSwitch).toBe(false);
    await vi.waitFor(() => expect(heard).toEqual([true]));
    expect(rc.activated).toHaveBeenCalledTimes(1);
    expect(policy.sources().local_routing_kill_switch).toBe('remote');
    // A value turned back off arrives the same way.
    rc.push({ local_routing_kill_switch: 'false' });
    await vi.waitFor(() => expect(heard).toEqual([true, false]));
    expect(rc.activated).toHaveBeenCalledTimes(2);
  });

  test('every value still goes through clampParam: a pushed trust needed past its bound is held there', async () => {
    const rc = realtime();
    const policy = await createRemoteConfigPolicy(rc.seams);
    rc.push({ trust_tau: '0.99', cloud_deadline_ms: 'soon' });
    await vi.waitFor(() => expect(policy.snapshot().tau).toBe(0.97));
    expect(policy.sources()).toMatchObject({ trust_tau: 'clamped', cloud_deadline_ms: 'default' });
    expect(policy.snapshot().cloudDeadlineMs).toBe(8000);
  });

  test('an update published while the page was hidden applies once it is visible and the stream says so', async () => {
    const rc = realtime({ trust_tau: '0.85' });
    const policy = await createRemoteConfigPolicy(rc.seams);
    // Hidden: the SDK closed the stream, so the publish reaches nobody yet.
    rc.publish({ trust_tau: '0.92', shadow_rate: '0.1' });
    await Promise.resolve();
    expect(policy.snapshot().tau).toBe(0.85);
    // Visible again: the stream reconnects, fetches and calls `next` once.
    rc.next();
    await vi.waitFor(() => expect(policy.snapshot()).toMatchObject({ tau: 0.92, shadowRate: 0.1 }));
    expect(rc.activated).toHaveBeenCalledTimes(1);
  });

  test('a failed update keeps the last values and logs only its code (FETCH_THROTTLE, UI-SPEC §19 E18)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const rc = realtime({ trust_tau: '0.85' });
      const policy = await createRemoteConfigPolicy(rc.seams);
      const heard = vi.fn();
      policy.subscribe(heard);
      rc.fail(
        Object.assign(new Error('throttled: kettle text from a response'), {
          code: 'remoteconfig/fetch-throttle',
        }),
      );
      rc.activated.mockRejectedValueOnce(
        Object.assign(new Error('kettle'), { code: 'remoteconfig/storage-get' }),
      );
      rc.push({ trust_tau: '0.92' });
      await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(2));
      expect(policy.snapshot().tau).toBe(0.85);
      expect(heard).not.toHaveBeenCalled();
      const lines = logged.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(lines).toContain('remoteconfig/fetch-throttle');
      expect(lines).toContain('remoteconfig/storage-get');
      expect(lines).not.toContain('kettle');
    } finally {
      logged.mockRestore();
    }
  });
});

// The side panel and a tab share one IndexedDB (D-18), so one Remote Config store. The page that
// handles an update first activates it; the SDK then tells the other pages nothing (it compares the
// stored template version), or their activate() finds the update already active and leaves their
// in-memory values stale. Seen live on 2026-11-24: the kill switch reached the tab, never the panel.
describe('Remote Config across this browser’s pages (D-18, D-33)', () => {
  // BroadcastChannel's delivery: every other page, never the sender, a task later.
  function browser() {
    const pages = new Set<{ id: number; listener: (data: unknown) => void }>();
    let ids = 0;
    const deliver = (data: unknown, from: number | null) => {
      for (const page of pages) {
        if (page.id !== from) setTimeout(() => page.listener(structuredClone(data)), 0);
      }
    };
    return {
      page(): PolicyPeers {
        const id = ids++;
        return {
          post: (values) => deliver(values, id),
          listen(listener) {
            const page = { id, listener };
            pages.add(page);
            return () => pages.delete(page);
          },
        };
      },
      // A message from anywhere on the origin, well formed or not.
      raw: (data: unknown) => deliver(data, null),
    };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  test('the page that activates an update tells the others; one that finds it already active keeps what it was told', async () => {
    const chrome = browser();
    const tabRc = realtime();
    const panelRc = realtime();
    const tab = await createRemoteConfigPolicy(tabRc.seams, { peers: chrome.page() });
    const panel = await createRemoteConfigPolicy(panelRc.seams, { peers: chrome.page() });
    const heard = vi.fn();
    panel.subscribe(heard);
    tabRc.push({ local_routing_kill_switch: 'true' });
    await vi.waitFor(() => expect(panel.snapshot().killSwitch).toBe(true));
    expect(panel.sources().local_routing_kill_switch).toBe('remote');
    expect(heard).toHaveBeenCalledTimes(1);
    // The panel's own stream announces the same update, but the shared store has it active already:
    // its activate() does nothing and its own values are stale. It never goes back to them.
    panelRc.activated.mockResolvedValueOnce(false);
    panelRc.next();
    await vi.waitFor(() => expect(panelRc.activated).toHaveBeenCalledTimes(1));
    await settle();
    expect(panel.snapshot().killSwitch).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
    // The restore, handled first by the panel this time, reaches the tab the same way.
    panelRc.push({ local_routing_kill_switch: 'false' });
    await vi.waitFor(() => expect(tab.snapshot().killSwitch).toBe(false));
    expect(panel.snapshot().killSwitch).toBe(false);
  });

  test('a boot fetch that activates newer values tells the other pages too', async () => {
    const chrome = browser();
    const open = await createRemoteConfigPolicy(realtime().seams, { peers: chrome.page() });
    const rc = realtime();
    rc.publish({ local_routing_kill_switch: 'true' });
    rc.seams.fetchAndActivate = () => rc.activated();
    const opening = await createRemoteConfigPolicy(rc.seams, { peers: chrome.page() });
    await opening.refreshed;
    await vi.waitFor(() => expect(open.snapshot().killSwitch).toBe(true));
  });

  test('what a page is told goes through clampParam; a message that is not all policy strings is ignored whole', async () => {
    const chrome = browser();
    const policy = await createRemoteConfigPolicy(realtime({ trust_tau: '0.85' }).seams, {
      peers: chrome.page(),
    });
    const heard = vi.fn();
    policy.subscribe(heard);
    for (const data of [
      null,
      'true',
      ['true'],
      { trust_tau: 0.99 },
      { trust_tau: '0.92', kettle: 'x' },
    ]) {
      chrome.raw(data);
    }
    await settle();
    expect(policy.snapshot().tau).toBe(0.85);
    expect(heard).not.toHaveBeenCalled();
    chrome.raw({ trust_tau: '0.99' });
    await vi.waitFor(() => expect(policy.snapshot().tau).toBe(0.97));
    expect(policy.sources()).toMatchObject({ trust_tau: 'clamped' });
  });
});
