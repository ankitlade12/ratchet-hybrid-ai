import type { Clock } from '../ports.ts';

export function createRealClock(): Clock {
  return {
    // Bank/trust timestamps and job deadlines persist across reloads and shared tab contexts.
    now: () => performance.timeOrigin + performance.now(),
    sleep(ms, signal) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      const end = performance.now() + (Number.isFinite(ms) && ms > 0 ? ms : 0);
      return new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout>;
        const abort = () => {
          clearTimeout(timer);
          reject(signal?.reason);
        };
        const finish = () => {
          const remaining = end - performance.now();
          if (remaining > 0) timer = setTimeout(finish, remaining);
          else {
            signal?.removeEventListener('abort', abort);
            resolve();
          }
        };
        signal?.addEventListener('abort', abort, { once: true });
        timer = setTimeout(finish, Math.max(0, end - performance.now()));
      });
    },
  };
}
