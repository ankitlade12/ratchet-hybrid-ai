// The side panel's site-access notice, from its two inputs (05-UI-SPEC §14, D-32): the shell's fact
// that Chrome withheld Ratchet's site, read from the page's shell bridge, and the agent's dismissal,
// kept in this panel's own storage (pref:hideSiteAccess). The Workspace and Settings are the two
// pages that show the notice, so both take their inputs here; notices.ts decides the notice.
import type { IDBPDatabase } from 'idb';
import { useEffect, useState } from 'preact/hooks';
import type { RatchetDB } from '../adapters/idb-schema.ts';
import { PREF_HIDE_SITE_ACCESS, readPref, writePref } from '../app/prefs.ts';
import type { ShellBridge } from '../app/shell-bridge.ts';
import { reportFailure } from '../platform/errors.ts';
import { siteAccessOf } from './notices.ts';

export type SiteAccess = {
  siteAccess: 'withheld' | null;
  siteAccessDismissed: boolean;
  // "Dismiss notice": hides the notice at once and remembers it in this panel's own storage.
  dismissSiteAccess(): void;
};

export function useSiteAccess(
  runtime: { db: Pick<IDBPDatabase<RatchetDB>, 'get' | 'put'> } | null,
  bridge: Pick<ShellBridge, 'hostPermission'> | null,
): SiteAccess {
  // Null until this panel's own pref has been read, and the notice waits for it, so a dismissed
  // notice never shows for a moment on each open.
  const [hidden, setHidden] = useState<boolean | null>(null);
  const db = runtime?.db ?? null;
  useEffect(() => {
    if (db === null) return;
    let live = true;
    readPref(db, PREF_HIDE_SITE_ACCESS).then(
      (value) => {
        if (live) setHidden(value);
      },
      (error: unknown) => {
        reportFailure('site access read', error);
        // A pref that can't be read can't have hidden the notice.
        if (live) setHidden(false);
      },
    );
    return () => {
      live = false;
    };
  }, [db]);

  return {
    siteAccess: siteAccessOf(bridge?.hostPermission.value ?? null),
    siteAccessDismissed: hidden !== false,
    dismissSiteAccess() {
      setHidden(true);
      if (db === null) return;
      writePref(db, PREF_HIDE_SITE_ACCESS, true).catch((error: unknown) =>
        reportFailure('site access dismissal', error),
      );
    },
  };
}
