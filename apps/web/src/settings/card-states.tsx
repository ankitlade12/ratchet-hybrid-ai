// What a Settings card shows before its store answers (UI-SPEC §13, §18 loading; §14 E11): three
// skeleton rows, never a spinner, and in their place after 5 s without an answer, the E11 read
// failure with "Reload Ratchet".
import { READ_FAILED } from './settings-text.ts';

export function SkeletonRows() {
  return (
    <div class="settings-skeleton" aria-hidden="true">
      <span class="skeleton-line" />
      <span class="skeleton-line" />
      <span class="skeleton-line" />
    </div>
  );
}

export function ReadFailed() {
  return (
    <div class="notice notice-caution" role="status">
      <p>{READ_FAILED}</p>
      <button type="button" class="button button-secondary" onClick={() => location.reload()}>
        Reload Ratchet
      </button>
    </div>
  );
}
