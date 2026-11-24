// UI-SPEC E12: what a lazy route shows when its chunk fails to load (offline with a stale service
// worker, or a deploy mid-session) instead of a blank page. It is drawn like every other page: the
// status strip (fixture form: the lockup, no link or button that needs the failed chunk) over the
// critical notice's field, outline and ink. The failed chunk's own stylesheet never loads, so
// everything here comes from the entry chunk's: no Firebase import, and nothing else to load.
import { StatusStrip } from '../workspace/status-strip.tsx';

export function ChunkFailed() {
  const surface = new URLSearchParams(location.search).get('surface') === 'panel' ? 'panel' : 'tab';
  return (
    <>
      <StatusStrip items={[]} surface={surface} interactive={false} />
      <main class="workspace">
        <div class="notice notice-critical" role="alert">
          <p>
            <strong class="notice-first">Ratchet couldn’t load this page.</strong> Your tickets are
            safe on this device. Reload Ratchet to try again.
          </p>
          <button type="button" class="button button-secondary" onClick={() => location.reload()}>
            Reload Ratchet
          </button>
        </div>
      </main>
    </>
  );
}
