import {
  type BridgeMessage,
  HOSTED_ORIGIN,
  MAX_OPEN_OUTCOMES,
  PROTOCOL_VERSION,
  parse,
  type ShellFacts,
} from '@ratchet/bridge';
import type { ChromeLike, SessionChanges, SessionItems } from './chrome-like.ts';

// The side panel's message logic, kept apart from the DOM so tests can drive it. The app's ready
// releases the pending handoff and the shell facts, the app's ack clears the selected text, and
// later changes to the handoff, the open log or the counters are passed on (D-13, D-15, D-16).

type Session = ChromeLike['storage']['session'];
type FrameWindow = { postMessage(message: unknown, targetOrigin: string): void };

export type PanelDeps = {
  // The iframe's own window: the only source the panel accepts and the only window it posts to.
  frameWindow: FrameWindow;
  // The bridge's post. This type admits the hosted origin only, so '*' can never be passed.
  post: (target: FrameWindow, message: BridgeMessage, targetOrigin: typeof HOSTED_ORIGIN) => void;
  storage: Pick<Session, 'get' | 'remove'>;
  collectFacts: () => Promise<ShellFacts>;
  onReady: () => void;
};

// The storage.session keys the shell facts are built from.
const FACT_KEYS = ['day0Opens', 'day0OnOpened', 'day0PanelLoads'] as const;

export function createPanelController({
  frameWindow,
  post,
  storage,
  collectFacts,
  onReady,
}: PanelDeps) {
  let ready = false;

  const send = (message: BridgeMessage) => post(frameWindow, message, HOSTED_ORIGIN);
  const sendHandoff = ({ id, text, at, via }: SessionItems['handoff']) =>
    send({ v: PROTOCOL_VERSION, type: 'ratchet/handoff', id, text, at, via });
  const sendFacts = async () =>
    send({ v: PROTOCOL_VERSION, type: 'ratchet/shell-facts', facts: await collectFacts() });

  return {
    async onMessage(event: { origin: string; source: unknown; data: unknown }): Promise<void> {
      // Only the hosted origin, only this panel's own iframe, and only ready or ack (C-04).
      const message = parse(event, {
        origin: HOSTED_ORIGIN,
        source: frameWindow,
        types: ['ratchet/ready', 'ratchet/ack'],
      });
      if (message?.type === 'ratchet/ready') {
        ready = true;
        onReady();
        const { handoff } = await storage.get('handoff');
        if (handoff !== undefined) sendHandoff(handoff);
        await sendFacts();
      } else if (message?.type === 'ratchet/ack') {
        // The text stays until the app confirms this very handoff (C-09). Delivery is
        // at-least-once, and the app dedupes by id.
        const { handoff } = await storage.get('handoff');
        if (handoff?.id === message.id) await storage.remove('handoff');
      }
    },

    async onStorageChanged(changes: SessionChanges): Promise<void> {
      // Before ready nothing goes out, because ready itself posts everything pending.
      if (!ready) return;
      const handoff = changes.handoff?.newValue;
      if (handoff !== undefined) sendHandoff(handoff);
      if (handoff !== undefined || FACT_KEYS.some((key) => changes[key] !== undefined)) {
        await sendFacts();
      }
    },
  };
}

// The manifest command whose shortcut the facts report, background.ts's COMMAND_ID. The panel
// page cannot import the worker module, which registers the shell when it loads in the extension.
const COMMAND = 'triage-selection';

type FactsApi = {
  runtime: Pick<ChromeLike['runtime'], 'id'>;
  commands: Pick<ChromeLike['commands'], 'getAll'>;
  storage: { session: Pick<Session, 'get'> };
};

// The page's own facts arrive measured once at load, so a page kept open across a Site access
// change keeps reporting the run it was loaded in (D-15). The facts carry no ticket text.
export function createCollectFacts(
  api: FactsApi,
  load: { panelLoadedAt: number; hostPermission: Promise<boolean> },
): () => Promise<ShellFacts> {
  return async () => {
    const [hostPermission, commands, stored] = await Promise.all([
      load.hostPermission,
      api.commands.getAll(),
      api.storage.session.get([...FACT_KEYS]),
    ]);
    return {
      extensionId: api.runtime.id,
      hostPermission,
      panelLoadedAt: load.panelLoadedAt,
      shortcut: commands.find(({ name }) => name === COMMAND)?.shortcut ?? '',
      opens: (stored.day0Opens ?? []).slice(-MAX_OPEN_OUTCOMES),
      onOpenedCount: stored.day0OnOpened ?? 0,
      panelLoads: stored.day0PanelLoads ?? 0,
    };
  };
}

// The app has this long after the panel page loads to report ready before the page says it didn't
// load (D-34, E36).
export const READY_TIMEOUT_MS = 45_000;

export type ReadyWatchDeps = {
  timeoutMs: number;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
  show(): void;
  hide(): void;
  reloadFrame(): void;
};

// RED stub (05-03 Task 2): replaced by the real watch in the next commit.
export function createReadyWatch(_deps: ReadyWatchDeps) {
  return { ready(): void {}, retry(): void {} };
}
