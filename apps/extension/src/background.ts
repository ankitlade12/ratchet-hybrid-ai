// RED stub (plan 01-09): the contract's names and types with the spike's behavior in the bodies,
// so the failing tests fail on their assertions. The GREEN commit replaces it.

export type ShellApi = {
  runtime: { onInstalled: { addListener(listener: () => void): void } };
  sidePanel: { setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void> };
};

// Spike behavior: it talks to the global chrome and ignores the injected api.
export function registerShell(_api: ShellApi): void {
  globalThis.chrome?.runtime.onInstalled.addListener(() => {
    globalThis.chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  });
}

// Spike behavior: it registers wherever a chrome object exists, not only in an extension.
if ('chrome' in globalThis) registerShell(globalThis.chrome);
