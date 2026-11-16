import {
  type BridgeMessage,
  HOSTED_MATCH_PATTERN,
  HOSTED_ORIGIN,
  PROTOCOL_VERSION,
  type ShellFacts,
} from '@ratchet/bridge';
import type { ChromeLike, SessionChanges } from './chrome-like.ts';

// RED stub: the contract's names and types, with spike 002's panel.js behavior in the bodies.

type Session = ChromeLike['storage']['session'];
type FrameWindow = { postMessage(message: unknown, targetOrigin: string): void };

export type PanelDeps = {
  frameWindow: FrameWindow;
  post: (target: FrameWindow, message: BridgeMessage, targetOrigin: typeof HOSTED_ORIGIN) => void;
  storage: Pick<Session, 'get' | 'remove'>;
  collectFacts: () => Promise<ShellFacts>;
  onReady: () => void;
};

export function createPanelController({ frameWindow, post, storage }: PanelDeps) {
  async function sendSelection(): Promise<void> {
    const { handoff } = await storage.get('handoff');
    if (handoff) {
      post(
        frameWindow,
        { v: PROTOCOL_VERSION, type: 'ratchet/handoff', ...handoff },
        HOSTED_ORIGIN,
      );
    }
  }
  return {
    // The spike checks the origin only, takes any message type, and never clears the text.
    async onMessage(event: { origin: string; source: unknown; data: unknown }): Promise<void> {
      if (event.origin !== HOSTED_ORIGIN) return;
      await sendSelection();
    },
    async onStorageChanged(changes: SessionChanges): Promise<void> {
      if (changes.handoff) await sendSelection();
    },
  };
}

type FactsApi = {
  runtime: Pick<ChromeLike['runtime'], 'id'>;
  commands: Pick<ChromeLike['commands'], 'getAll'>;
  storage: { session: Pick<Session, 'get'> };
  permissions: Pick<ChromeLike['permissions'], 'contains'>;
};

export function createCollectFacts(
  api: FactsApi,
  _load: { panelLoadedAt: number; hostPermission: Promise<boolean> },
): () => Promise<ShellFacts> {
  // The spike's relay measured the host permission and the time when it reported.
  return async () => ({
    extensionId: api.runtime.id,
    hostPermission: await api.permissions.contains({ origins: [HOSTED_MATCH_PATTERN] }),
    panelLoadedAt: Date.now(),
    shortcut: '',
    opens: [],
    onOpenedCount: 0,
    panelLoads: 0,
  });
}
