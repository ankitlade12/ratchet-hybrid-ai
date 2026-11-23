// The side panel's handoff into the Workspace (UI-SPEC W17, WORK-01, research P9). In the panel only
// (surfaceOf reads the frame tree, never the ?surface= hint), and once per page, after the runtime
// and its ticket store exist: it listens to the shell, then tells the shell it is ready, because
// ready means listening. Never on the front door. Each handoff becomes a new ticket with the text
// exactly as the page sent it, labeled "From a page", and triages at once: the agent's gesture on
// the page already asked for it. Only listenToShell's parse delivers a handoff (EXTENSION_ORIGIN,
// the parent window, MAX_HANDOFF_TEXT), and each id becomes one ticket at most (T-03-14).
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
  stop(): void;
};

const started = new WeakMap<object, ShellBridge>();

export function startShellBridge(
  win: ListeningWindow,
  runtime: ShellBridgeRuntime,
  options: ShellBridgeOptions,
): ShellBridge {
  const running = started.get(win);
  if (running !== undefined) return running;
  const shortcut = signal<string | null>(null);
  if (surfaceOf(win) !== 'panel') return { shortcut, stop() {} };

  function onHandoff(message: HandoffMessage): void {
    const current = runtime.view.value;
    // A reopened panel already shows this handoff's ticket: the shell sends a handoff again until
    // it sees the ack, and a new page's listener has never delivered it.
    if (current?.source.kind === 'handoff' && current.source.id === message.id) return;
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
    },
  });
  announceReady(win);
  const bridge: ShellBridge = {
    shortcut,
    stop() {
      unlisten();
      started.delete(win);
    },
  };
  started.set(win, bridge);
  return bridge;
}
