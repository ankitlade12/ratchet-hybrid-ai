// The lab's honest states when there is nothing to replay (05-UI-SPEC §11 L8, §16 E22 to E24): the
// replay data isn't published, a file didn't match its manifest, or it couldn't be fetched. Each is
// a card that teaches what the lab is, says why nothing shows and gives the next step. No playing
// line and no controls sit beside it: nothing plays. Its words are lab-text.ts's.
import { STATE_COPY, unreachableCopy } from './lab-text.ts';

export type StateKind = 'not-published' | 'mismatch' | 'unreachable';

export type StateCardProps = {
  kind: StateKind;
  // Whether the browser is online: the unreachable card waits for a connection offline.
  online: boolean;
  // Where "Open the Workspace" goes, keeping the panel hint.
  workspaceHref: string;
  // Fetches the replay data again, bypassing the cache.
  onRetry(): void;
};

export function StateCard({ kind, online, workspaceHref, onRetry }: StateCardProps) {
  const id = `lab-state-${kind}`;
  if (kind === 'not-published') {
    const copy = STATE_COPY['not-published'];
    return (
      <section class="card lab-state-card" role="status" aria-labelledby={id}>
        <h2 id={id} class="card-title">
          {copy.title}
        </h2>
        <p class="lab-state-body">{copy.body}</p>
        <p class="lab-state-body">{copy.meanwhile}</p>
        <a class="button button-secondary lab-state-action" href={workspaceHref}>
          {copy.action}
        </a>
      </section>
    );
  }
  // A file that didn't match is an alert: nothing ran. Unreachable is a status: it will be fetched
  // again, by the reader's click, or once on reconnecting.
  const copy = kind === 'mismatch' ? STATE_COPY.mismatch : unreachableCopy(online);
  return (
    <section
      class="card lab-state-card"
      role={kind === 'mismatch' ? 'alert' : 'status'}
      aria-labelledby={id}
    >
      <h2 id={id} class="card-title">
        {copy.title}
      </h2>
      <p class="lab-state-body">{copy.body}</p>
      {copy.action !== null && (
        <button type="button" class="button button-secondary lab-state-action" onClick={onRetry}>
          {copy.action}
        </button>
      )}
    </section>
  );
}
