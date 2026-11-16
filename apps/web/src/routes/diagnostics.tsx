import { useEffect } from 'preact/hooks';
import { announceReady, surfaceOf } from '../platform/embed.ts';

function navigationType(): string {
  const entry = performance.getEntriesByType('navigation')[0];
  return entry instanceof PerformanceNavigationTiming ? entry.type : 'unknown';
}

export function Diagnostics() {
  useEffect(() => {
    announceReady(window);
  }, []);
  return (
    <main>
      <h1>Ratchet diagnostics</h1>
      <p>
        Surface: {surfaceOf(window)}. Navigation: {navigationType()}.
      </p>
    </main>
  );
}
