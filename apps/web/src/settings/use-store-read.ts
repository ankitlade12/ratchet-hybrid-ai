// A Settings card's read from IndexedDB (UI-SPEC §13, §18 loading and E11): skeleton rows until
// the store answers, and in their place, once 5 s have passed without an answer (a read that
// failed, or one still waiting), the E11 read failure. A later read that fails keeps what the card
// already shows. Only an error's code reaches the console.
import { useEffect, useRef, useState } from 'preact/hooks';
import { reportFailure } from '../platform/errors.ts';

export const READ_FAILS_AFTER_MS = 5_000;

export type StoreRead<T> = { value: T | null; failed: boolean };

// `read` runs once it is there and again whenever `refresh` changes; null means the store isn't
// there yet (the runtime is still starting).
export function useStoreRead<T>(
  where: string,
  read: (() => Promise<T>) | null,
  refresh: unknown,
): StoreRead<T> {
  const [value, setValue] = useState<T | null>(null);
  const [late, setLate] = useState(false);
  const latest = useRef(read);
  latest.current = read;

  useEffect(() => {
    const timer = setTimeout(() => setLate(true), READ_FAILS_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  const ready = read !== null;
  useEffect(() => {
    const run = latest.current;
    if (run === null) return;
    let current = true;
    run().then(
      (next) => {
        if (current) setValue(next);
      },
      (error: unknown) => reportFailure(where, error),
    );
    return () => {
      current = false;
    };
  }, [ready, refresh]);

  return { value, failed: value === null && late };
}
