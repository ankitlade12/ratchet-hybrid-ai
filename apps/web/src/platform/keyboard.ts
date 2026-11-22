// The Workspace's modifier key and shortcut hints (UI-SPEC §15.1): Mod is ⌘ on macOS and Ctrl
// elsewhere, read from navigator.userAgentData.platform with a navigator.platform fallback.
type PlatformNavigator = { platform?: string; userAgentData?: { platform?: string } };

export type ShortcutAction = 'triage' | 'confirm' | 'copy';

const MAC_HINTS: Record<ShortcutAction, string> = { triage: '⌘↩', confirm: '⌥↩', copy: '⌘⇧↩' };
const OTHER_HINTS: Record<ShortcutAction, string> = {
  triage: 'Ctrl+Enter',
  confirm: 'Alt+Enter',
  copy: 'Ctrl+Shift+Enter',
};

export function isMac(nav: PlatformNavigator | undefined = globalThis.navigator): boolean {
  const platform = nav?.userAgentData?.platform || nav?.platform || '';
  return /^mac/i.test(platform);
}

export function shortcutHint(action: ShortcutAction, mac = isMac()): string {
  return (mac ? MAC_HINTS : OTHER_HINTS)[action];
}

// Whether a key event holds Mod: ⌘ on macOS, Ctrl elsewhere.
export function hasMod(event: { metaKey: boolean; ctrlKey: boolean }, mac = isMac()): boolean {
  return mac ? event.metaKey : event.ctrlKey;
}
