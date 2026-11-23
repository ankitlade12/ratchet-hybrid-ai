// RED contract stub for plan 03-07 Task 2: the shape the tests pin, with no behavior yet.
export const APP_CHECK_TIMEOUT_MS = 5_000;

export type AppCheckWatchOptions = {
  bootedOffline: boolean;
  getToken: () => Promise<unknown>;
  onStuck: () => void;
  onRecovered?: () => void;
  timeoutMs?: number;
  target?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
};

export function watchAppCheckAfterOfflineBoot(_options: AppCheckWatchOptions): () => void {
  return () => {};
}
