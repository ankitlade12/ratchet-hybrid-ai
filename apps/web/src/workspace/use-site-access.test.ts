// The site-access notice's two inputs (05-UI-SPEC §14, D-32), as the Workspace and Settings take
// them: the shell bridge's hostPermission fact and the panel's own dismissal. Rendered to a string,
// which runs a component's first render and none of its effects, so what is pinned here is what the
// agent can see before the panel's own preference has been read.
import { signal } from '@preact/signals';
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, test } from 'vitest';
import type { ShellBridge } from '../app/shell-bridge.ts';
import { type SiteAccess, useSiteAccess } from './use-site-access.ts';

const bridgeWith = (hostPermission: boolean | null): Pick<ShellBridge, 'hostPermission'> => ({
  hostPermission: signal(hostPermission),
});

// A database that answers nothing yet: the first render never reads it.
const RUNTIME = { db: { get: () => new Promise<never>(() => {}), put: async () => 'key' } };

function firstRender(
  bridge: Pick<ShellBridge, 'hostPermission'> | null,
  runtime: Parameters<typeof useSiteAccess>[0] = RUNTIME as never,
): Pick<SiteAccess, 'siteAccess' | 'siteAccessDismissed'> {
  const seen: SiteAccess[] = [];
  function Probe() {
    seen.push(useSiteAccess(runtime, bridge));
    return null;
  }
  renderToString(h(Probe, {}));
  const first = seen[0];
  if (first === undefined) throw new Error('the probe did not render');
  return { siteAccess: first.siteAccess, siteAccessDismissed: first.siteAccessDismissed };
}

describe('useSiteAccess', () => {
  test('withheld only when the shell’s fact is false; true, no facts yet and no bridge say nothing', () => {
    expect(firstRender(bridgeWith(false)).siteAccess).toBe('withheld');
    expect(firstRender(bridgeWith(true)).siteAccess).toBeNull();
    expect(firstRender(bridgeWith(null)).siteAccess).toBeNull();
    expect(firstRender(null).siteAccess).toBeNull();
  });

  test('keeps the notice hidden until the panel’s own preference has been read, so a dismissed notice never flashes', () => {
    expect(firstRender(bridgeWith(false))).toEqual({
      siteAccess: 'withheld',
      siteAccessDismissed: true,
    });
  });

  test('before the runtime has a database, there is nothing to read and the notice waits', () => {
    expect(firstRender(bridgeWith(false), null)).toEqual({
      siteAccess: 'withheld',
      siteAccessDismissed: true,
    });
  });
});
