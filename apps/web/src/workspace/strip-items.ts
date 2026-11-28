// The status strip's items (UI-SPEC W1, W13; D-25, ONB-01): the on-device state first, then only
// what is present, in W1's order, each with W1's words, tone and action. Pure: the strip renders
// the list, and the front door's docked example panel renders one from a fixture view. A download
// reads with its percent while this page follows it, without one while another context runs it,
// then as unpacking (§18); a warm-up reads as warming until it settles (D-16). Fixture-safe: only
// types come from app/.
import type { ShellView } from '../app/shell-state.ts';
import { plural } from './format.ts';

// secondary: ink-secondary; ink; caution: caution ink; critical: critical ink.
export type StripTone = 'secondary' | 'ink' | 'caution' | 'critical';

export type StripAction =
  | { kind: 'link'; href: string; label: string }
  | { kind: 'open-update' }
  | { kind: 'focus-notice'; notice: 'app-check' | 'app-check-stuck' };

export type StripItem = {
  id:
    | 'on-device'
    | 'kill-switch'
    | 'connectivity'
    | 'pending'
    | 'back-online'
    | 'cloud-blocked'
    | 'cloud-busy'
    | 'cloud-paused'
    | 'update';
  text: string;
  tone: StripTone;
  // The state needs a mark (W1: paused, offline, cloud blocked): the strip outlines its words in
  // the tone's mark colour, as a printed tag is outlined (finish verdict 1; UI-SPEC A17).
  marked: boolean;
  // The device dot before the text: "On-device AI ready" only.
  dot: boolean;
  action: StripAction | null;
};

// Which ?surface= hint internal links keep (UI-SPEC §7): the panel's, or none.
export type StripSurface = 'panel' | 'tab';

// W13's moments, said once in the polite live region on each change of connectivity: offline with
// or without usable Nano, and back online with the checks that waited ("Back online." when none
// did). The strip shows the back-online words for 4 s too.
export function offlineMessage(withNano: boolean): string {
  return withNano
    ? 'Offline. Nano answers on this device; checks wait for connection.'
    : 'Offline. New tickets wait on this device until you reconnect.';
}

// D-33's moments, said once each way in the polite region when the kill switch turns on or off
// (04-UI-SPEC §16).
export function killSwitchMessage(on: boolean): string {
  return on
    ? 'On-device answers are paused by Ratchet. The cloud answers every ticket; Nano keeps practicing.'
    : 'On-device answers are back on.';
}

export function backOnlineMessage(waiting: number): string {
  return waiting === 0
    ? 'Back online.'
    : `Back online · running ${plural(waiting, 'waiting check', 'waiting checks')}`;
}

// The ?surface= hint a page was opened with, from its query: the panel's, or none (§7). Layout and
// links only; what the page is comes from its frame tree (platform/embed.ts).
export function surfaceHint(search: string): StripSurface {
  return new URLSearchParams(search).get('surface') === 'panel' ? 'panel' : 'tab';
}

// /app/settings, with the panel hint kept, and an optional #section.
export function settingsHref(surface: StripSurface, hash = ''): string {
  return `/app/settings${surface === 'panel' ? '?surface=panel' : ''}${hash}`;
}

// The pages a strip can be on (Phase 4 adds the dashboard, the team page and, with 04-07, privacy;
// Phase 5 the replay lab).
export type StripPage = 'workspace' | 'dashboard' | 'team' | 'settings' | 'privacy' | 'lab';

export type NavLink = { page: StripPage; text: string; href: string; current: boolean };

// Every page, in the Menu's order (04-UI-SPEC §7.2; 05-UI-SPEC §7.2 puts the replay lab before
// Settings).
const PAGES: readonly { page: StripPage; text: string; path: string }[] = [
  { page: 'workspace', text: 'Workspace', path: '/app' },
  { page: 'dashboard', text: 'Dashboard', path: '/app/dashboard' },
  { page: 'team', text: 'Team', path: '/app/team' },
  { page: 'lab', text: 'Replay lab', path: '/app/lab' },
  { page: 'settings', text: 'Settings', path: '/app/settings' },
  { page: 'privacy', text: 'Privacy', path: '/app/privacy' },
];

// The panel's "Menu": all six pages, keeping the panel hint, the current one marked.
export function menuLinks(page: StripPage, surface: StripSurface): NavLink[] {
  return PAGES.map((entry) => ({
    page: entry.page,
    text: entry.text,
    href: surface === 'panel' ? `${entry.path}?surface=panel` : entry.path,
    current: entry.page === page,
  }));
}

// The tab's nav: Workspace, Dashboard, Team, Replay lab and Settings. Privacy is linked from
// Settings, the dashboard and the team page instead (D-35 names only Dashboard and Team for the
// strip; 05-UI-SPEC §7.2 adds the replay lab).
export function navLinks(page: StripPage, surface: StripSurface): NavLink[] {
  return menuLinks(page, surface).filter((link) => link.page !== 'privacy');
}

const ON_DEVICE: Readonly<
  Record<ShellView['onDevice']['availability'], { text: string; tone: StripTone }>
> = {
  checking: { text: 'Checking on-device AI…', tone: 'secondary' },
  available: { text: 'On-device AI ready', tone: 'ink' },
  downloadable: { text: 'On-device AI not downloaded', tone: 'secondary' },
  // Another context's download, which this page doesn't follow: no percent (W1).
  downloading: { text: 'Downloading on-device AI', tone: 'ink' },
  unavailable: { text: 'On-device AI not available here', tone: 'secondary' },
};

// A download the shell reports, whatever availability reads meanwhile.
function downloadState(
  download: ShellView['onDevice']['download'],
): { text: string; tone: StripTone } | null {
  if (download === undefined) return null;
  if (download.phase === 'unpacking') return { text: 'Unpacking on-device AI…', tone: 'ink' };
  return {
    text:
      download.percent === null
        ? 'Downloading on-device AI'
        : `Downloading on-device AI: ${download.percent}%`,
    tone: 'ink',
  };
}

// While Nano warms up (O3, D-16) the strip says so in place of "On-device AI ready".
const WARMING: { text: string; tone: StripTone } = {
  text: 'Warming up on-device AI…',
  tone: 'secondary',
};

// The on-device state, a link to its settings named "{state}. Open on-device AI settings" (§15.3).
export function onDeviceItem(onDevice: ShellView['onDevice'], surface: StripSurface): StripItem {
  const warming = onDevice.warming === true;
  const state = onDevice.paused
    ? { text: 'On-device AI paused', tone: 'caution' as const }
    : (downloadState(onDevice.download) ?? (warming ? WARMING : ON_DEVICE[onDevice.availability]));
  return {
    id: 'on-device',
    text: state.text,
    tone: state.tone,
    marked: onDevice.paused,
    dot: !onDevice.paused && !warming && onDevice.availability === 'available',
    action: {
      kind: 'link',
      href: settingsHref(surface, '#on-device-ai'),
      label: `${state.text}. Open on-device AI settings`,
    },
  };
}

// Pending checks (D-25): offline every queued check waits for connection; online only the ones
// due later wait to retry, and the rest are running. Zero hides the item (§17.5).
function pendingItem({ online, pending }: ShellView): StripItem | null {
  if (!online && pending.queued > 0) {
    return {
      id: 'pending',
      text: plural(pending.queued, 'check waiting for connection', 'checks waiting for connection'),
      tone: 'caution',
      marked: false,
      dot: false,
      action: null,
    };
  }
  if (online && pending.retryWaiting > 0) {
    return {
      id: 'pending',
      text: plural(pending.retryWaiting, 'check waiting to retry', 'checks waiting to retry'),
      tone: 'secondary',
      marked: false,
      dot: false,
      action: null,
    };
  }
  return null;
}

// The kill switch (D-33, 04-UI-SPEC §14): while the resolved policy pauses on-device answers for
// everyone, an item in caution ink with no mark, as "Cloud paused", linking to Settings' "How Ratchet
// decides". It leads the panel's second row. Before Remote Config resolves, the bundled default (off)
// applies, so it never flashes; a fixture view carries no kill switch.
export const KILL_SWITCH_ITEM = 'On-device answers paused by Ratchet';

function killSwitchItem(surface: StripSurface): StripItem {
  return {
    id: 'kill-switch',
    text: KILL_SWITCH_ITEM,
    tone: 'caution',
    marked: false,
    dot: false,
    action: {
      kind: 'link',
      href: settingsHref(surface, '#how-ratchet-decides'),
      label: `${KILL_SWITCH_ITEM}. See how Ratchet decides in Settings`,
    },
  };
}

export function stripItems(state: ShellView, surface: StripSurface): StripItem[] {
  const items = [onDeviceItem(state.onDevice, surface)];
  if (state.killSwitch === true) items.push(killSwitchItem(surface));
  if (!state.online) {
    items.push({
      id: 'connectivity',
      text: 'Offline',
      tone: 'caution',
      marked: true,
      dot: false,
      action: null,
    });
  }
  const pending = pendingItem(state);
  if (pending !== null) items.push(pending);
  if (state.online && state.backOnline !== null && state.backOnline.count > 0) {
    items.push({
      id: 'back-online',
      text: backOnlineMessage(state.backOnline.count),
      tone: 'ink',
      marked: false,
      dot: false,
      action: null,
    });
  }
  items.push(...cloudItems(state));
  if (state.updateReady) {
    items.push({
      id: 'update',
      text: 'Update ready',
      tone: 'ink',
      marked: false,
      dot: false,
      action: { kind: 'open-update' },
    });
  }
  return items;
}

// "Cloud blocked" (W1, §14): App Check refused the cloud, or never loaded after an offline boot
// (D-44). The one place this is decided: the strip says it, and Regenerate is off for it.
export function cloudBlocked({ cloud, appCheckStuck }: Pick<ShellView, 'cloud' | 'appCheckStuck'>) {
  return cloud.appCheckBlocked || appCheckStuck;
}

// The cloud's state (W1, §14): blocked by App Check, including an App Check that never loaded after
// an offline boot (D-44), whose button moves focus to its notice; busy (429); paused (402).
function cloudItems(state: ShellView): StripItem[] {
  const { cloud } = state;
  const items: StripItem[] = [];
  if (cloudBlocked(state)) {
    items.push({
      id: 'cloud-blocked',
      text: 'Cloud blocked',
      tone: 'critical',
      marked: true,
      dot: false,
      action: {
        kind: 'focus-notice',
        notice: cloud.appCheckBlocked ? 'app-check' : 'app-check-stuck',
      },
    });
  }
  if (cloud.busy) {
    items.push({
      id: 'cloud-busy',
      text: 'Cloud busy',
      tone: 'caution',
      marked: false,
      dot: false,
      action: null,
    });
  }
  if (cloud.paused) {
    items.push({
      id: 'cloud-paused',
      text: 'Cloud paused',
      tone: 'caution',
      marked: false,
      dot: false,
      action: null,
    });
  }
  return items;
}
