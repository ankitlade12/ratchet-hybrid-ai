// The side panel's handoff into the Workspace (UI-SPEC W17, WORK-01, research P9). In the panel only
// (surfaceOf reads the frame tree, never the ?surface= hint), and once per page, after the runtime
// and its ticket store exist: it listens to the shell, then tells the shell it is ready, because
// ready means listening. Never on the front door. Each handoff becomes a new ticket with the text
// exactly as the page sent it, labeled "From a page", and triages at once: the agent's gesture on
// the page already asked for it. Only listenToShell's parse delivers a handoff (EXTENSION_ORIGIN,
// the parent window, MAX_HANDOFF_TEXT), and each id becomes one ticket at most (T-03-14). A handoff
// is the agent's own gesture on the page, so it brings the Workspace forward when the panel shows
// Settings, where the bridge still listens (code review B WR-11). The two shell facts the app uses
// are kept as signals: the shortcut for the hint line, and whether the shell has Ratchet's site
// access, which the withheld-access notice reads (D-32).
import { type Signal, signal } from '@preact/signals';
import type { HandoffMessage } from '@ratchet/bridge';
import {
  announceReady,
  type ListeningWindow,
  listenToShell,
  surfaceOf,
} from '../platform/embed.ts';
import { reportFailure } from '../platform/errors.ts';
import type { WorkspaceRuntime } from './runtime.ts';

export type ShellBridgeRuntime = Pick<WorkspaceRuntime, 'view' | 'startTicket'>;

// The route the page shows and how it moves, the parts of window a handoff reads to bring the
// Workspace forward; a test passes a stand-in.
export type WorkspaceWindow = {
  location: { pathname: string; search: string };
  history: Pick<History, 'pushState'>;
  dispatchEvent(event: Event): boolean;
};

// The Workspace, with the page's query (the panel's hint) kept. preact-iso keeps one document for
// the Workspace and Settings and reads the location again on popstate.
function showWorkspace(win: WorkspaceWindow): void {
  if (win.location.pathname === '/app') return;
  win.history.pushState(null, '', `/app${win.location.search}`);
  win.dispatchEvent(new Event('popstate'));
}

export type ShellBridgeOptions = {
  // The new ticket's Local only flag: the Workspace's one function for every entry point (D-23).
  newTicketLocalOnly(): boolean;
  // A handoff became the current ticket; `replaced` when another ticket was current (W2's notice).
  onTicket?(replaced: boolean): void;
  // The page sent no text (W17).
  onEmpty?(): void;
};

export type ShellBridge = {
  // The shell's shortcut for the panel's hint line, once its facts arrive; '' when it has none.
  shortcut: Signal<string | null>;
  // Whether Chrome gave the shell Ratchet's site access when this panel loaded (D-32): false is the
  // withheld state, whose notice says the panel keeps its own data. Null until the facts arrive,
  // and null outside the panel, where there is no shell to ask.
  hostPermission: Signal<boolean | null>;
  stop(): void;
};

const started = new WeakMap<object, ShellBridge>();

// The bridge this page already started, or null. The Workspace starts it, and Settings shares the
// Workspace's document in the panel, so Settings reads the facts that bridge took instead of
// starting a second listener (D-32).
export function runningShellBridge(win: object): ShellBridge | null {
  return started.get(win) ?? null;
}

export function startShellBridge(
  win: ListeningWindow & WorkspaceWindow,
  runtime: ShellBridgeRuntime,
  options: ShellBridgeOptions,
): ShellBridge {
  const running = started.get(win);
  if (running !== undefined) return running;
  const shortcut = signal<string | null>(null);
  const hostPermission = signal<boolean | null>(null);
  if (surfaceOf(win) !== 'panel') return { shortcut, hostPermission, stop() {} };

  function onHandoff(message: HandoffMessage): void {
    const current = runtime.view.value;
    // A reopened panel already shows this handoff's ticket: the shell sends a handoff again until
    // it sees the ack, and a new page's listener has never delivered it.
    if (current?.source.kind === 'handoff' && current.source.id === message.id) return;
    showWorkspace(win);
    if (message.text.trim() === '') {
      options.onEmpty?.();
      return;
    }
    runtime
      .startTicket({
        text: message.text,
        source: { kind: 'handoff', id: message.id },
        localOnly: options.newTicketLocalOnly(),
      })
      .catch((error: unknown) => reportFailure('handoff', error));
    options.onTicket?.(current !== null);
  }

  const unlisten = listenToShell(win, {
    onHandoff,
    onShellFacts: (facts) => {
      shortcut.value = facts.shortcut;
      hostPermission.value = facts.hostPermission;
    },
  });
  announceReady(win);
  const bridge: ShellBridge = {
    shortcut,
    hostPermission,
    stop() {
      unlisten();
      started.delete(win);
    },
  };
  started.set(win, bridge);
  return bridge;
}
