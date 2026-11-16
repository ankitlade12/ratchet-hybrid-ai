// The extension's service worker.

// The two chrome APIs the shell uses, narrowed so tests can pass a stand-in.
export type ShellApi = {
  runtime: { onInstalled: { addListener(listener: () => void): void } };
  sidePanel: { setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void> };
};

export function registerShell(api: ShellApi): void {
  api.runtime.onInstalled.addListener(() => {
    // The toolbar button opens the side panel.
    api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  });
}

// Register only inside the extension. Node (the tests) has no chrome global, and an ordinary
// page's chrome object has no runtime.id.
if (globalThis.chrome?.runtime?.id) registerShell(chrome);
