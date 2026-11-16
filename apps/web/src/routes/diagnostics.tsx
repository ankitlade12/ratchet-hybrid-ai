function navigationType(): string {
  const entry = performance.getEntriesByType('navigation')[0];
  return entry instanceof PerformanceNavigationTiming ? entry.type : 'unknown';
}

export function Diagnostics() {
  return (
    <main>
      <h1>Ratchet diagnostics</h1>
      <p>Navigation: {navigationType()}</p>
    </main>
  );
}
