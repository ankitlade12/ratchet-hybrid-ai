import { type Signal, signal } from '@preact/signals';
import type { ListeningWindow } from '../platform/embed.ts';
import type { WorkspaceRuntime } from './runtime.ts';

export type ShellBridgeRuntime = Pick<WorkspaceRuntime, 'view' | 'startTicket'>;

export type ShellBridgeOptions = {
  newTicketLocalOnly(): boolean;
  onTicket?(replaced: boolean): void;
  onEmpty?(): void;
};

export type ShellBridge = { shortcut: Signal<string | null>; stop(): void };

// RED stub (plan 03-05 Task 2).
export function startShellBridge(
  _win: ListeningWindow,
  _runtime: ShellBridgeRuntime,
  _options: ShellBridgeOptions,
): ShellBridge {
  return { shortcut: signal(null), stop() {} };
}
