// RED contract stub for plan 03-07 Task 1: the shape the tests pin, with no behavior yet.
import { type ReadonlySignal, signal } from '@preact/signals';
import type { Availability, Clock, Router, TicketEvent } from '@ratchet/router';
import type { IdbJobQueue } from '../adapters/job-queue.ts';

export type PendingCounts = { queued: number; retryWaiting: number };
export type OnDeviceShell = { availability: Availability | 'checking'; paused: boolean };

export type ShellView = {
  online: boolean;
  pending: PendingCounts;
  onDevice: OnDeviceShell;
};

export type HintSource = {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
};

export type ShellRuntime = {
  onEvent(listener: (event: TicketEvent) => void): () => void;
  availability: ReadonlySignal<Availability | 'checking'>;
  clock: Clock;
  jobs: Pick<IdbJobQueue, 'counts' | 'earliestNotBefore'>;
  router: Pick<Router, 'health'>;
};

export type ShellDeps = {
  online: ReadonlySignal<boolean>;
  clock: Clock;
  hints?: HintSource | null;
};

export type ShellState = {
  online: ReadonlySignal<boolean>;
  pending: ReadonlySignal<PendingCounts>;
  onDevice: ReadonlySignal<OnDeviceShell>;
  attach(runtime: ShellRuntime): void;
  stop(): void;
};

export function createShellState(_deps: ShellDeps): ShellState {
  return {
    online: signal(true),
    pending: signal({ queued: 0, retryWaiting: 0 }),
    onDevice: signal({ availability: 'checking', paused: false }),
    attach() {},
    stop() {},
  };
}
