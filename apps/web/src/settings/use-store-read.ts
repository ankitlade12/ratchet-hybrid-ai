// A Settings card's read from IndexedDB (UI-SPEC §13, §18 loading and E11): skeleton rows until
// the store answers, and in their place, once 5 s have passed without an answer (a read that
// failed, or one still waiting), the E11 read failure. A later read that fails keeps what the card
// already shows. Only an error's code reaches the console.
import { useEffect, useRef, useState } from 'preact/hooks';
import { parseHint, type WorkspaceRuntime } from '../app/runtime.ts';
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

// A number that moves whenever the bank or trust may have changed: this page's own bank and trust
// events, and the bank hints from every other Ratchet tab and panel (D-18). The second value moves
// it by hand, after this page's own clear or exclusion.
export function useSettingsChanges(runtime: WorkspaceRuntime | null): [number, () => void] {
  const [changes, setChanges] = useState(0);
  const changed = () => setChanges((n) => n + 1);
  useEffect(() => {
    if (runtime === null) return;
    const stop = runtime.onEvent((event) => {
      if (event.type === 'bank.changed' || event.type === 'trust.updated') changed();
    });
    const hints = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ratchet');
    hints?.addEventListener('message', (event) => {
      const type = parseHint(event.data)?.type;
      if (type === 'bank-changed' || type === 'bank-cleared') changed();
    });
    return () => {
      stop();
      hints?.close();
    };
  }, [runtime]);
  return [changes, changed];
}
