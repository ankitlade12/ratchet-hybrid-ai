// UI-SPEC E12: what a lazy route shows when its chunk fails to load (offline with a stale service
// worker, or a deploy mid-session) instead of a blank page. Plain markup with no Firebase import, so
// it ships in the entry chunk and needs nothing else to load.
export function ChunkFailed() {
  return (
    <main>
      <p role="alert">
        Ratchet couldn’t load this page. Your tickets are safe on this device. Reload Ratchet to try
        again.
      </p>
      <button type="button" onClick={() => location.reload()}>
        Reload Ratchet
      </button>
    </main>
  );
}
