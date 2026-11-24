// The notice stack (UI-SPEC W2, §9.7, §15.4): notices.ts decides which notices show and in what
// order; this draws them. A critical notice is an alert and the rest are status, each with its fact
// in 600, an optional second line and one action at most: "Reload Ratchet" or "Dismiss notice".
// Phase 4's E13 and E21 add "Try again", which reads "Trying…" while the retry runs.
// Nothing here reloads a page by itself: every action waits for a click and goes to onAction. A
// notice that asks for a live-region announcement gets one, once, when it appears (E2, E3 and a
// version change's re-proving notice, polite). A critical notice (E1, E7 to E9) is an alert, which a
// screen reader speaks as it is inserted, so it is never said a second time in the assertive region
// (code review B WR-08: §9.7's role and §15.4's announcement collided). A re-proving notice (W18)
// carries its "Re-proving trust" help after the first sentence, and the ones past the first two
// wait behind the text button "{n} more notices". Fixture mode (interactive false) draws the same
// notices with no focusable control and announces nothing. Fixture-safe: no Firebase or router
// import.
import { useEffect, useRef } from 'preact/hooks';
import { announce } from './live-regions.tsx';
import type { Notice, NoticeId } from './notices.ts';
import { TermHelp } from './term-help.tsx';
import './notice-stack.css';

export type NoticeStackProps = {
  notices: readonly Notice[];
  interactive?: boolean;
  // The notice's action was clicked.
  onAction?(notice: Notice): void;
  class?: string;
};

// The first sentence in 600, with its term help kept on the sentence's last line beside its last
// word (§9.13), as receipt lines keep theirs.
function FirstSentence({ notice, interactive }: { notice: Notice; interactive: boolean }) {
  if (notice.help === undefined) return <strong class="notice-first">{notice.first}</strong>;
  const cut = notice.first.lastIndexOf(' ') + 1;
  return (
    <strong class="notice-first">
      {notice.first.slice(0, cut)}
      <span class="notice-keep">
        {notice.first.slice(cut)}
        <TermHelp term={notice.help} interactive={interactive} />
      </span>
    </strong>
  );
}

function ActionControl({
  notice,
  interactive,
  onAction,
}: {
  notice: Notice;
  interactive: boolean;
  onAction: NoticeStackProps['onAction'];
}) {
  if (notice.action === null) return null;
  const dismiss = notice.action === 'dismiss';
  const busy = notice.busy === true;
  // E13 and E21 retry (Phase 4): "Try again", "Trying…" while it runs.
  const label = dismiss
    ? 'Dismiss notice'
    : notice.action === 'retry'
      ? busy
        ? 'Trying…'
        : 'Try again'
      : 'Reload Ratchet';
  const className = dismiss ? 'text-button' : 'button button-secondary';
  if (!interactive) return <span class={`${className} is-static`}>{label}</span>;
  return (
    <button
      type="button"
      class={className}
      aria-busy={busy ? 'true' : undefined}
      onClick={() => {
        if (!busy) onAction?.(notice);
      }}
    >
      {label}
    </button>
  );
}

export function NoticeStack({
  notices,
  interactive = true,
  onAction,
  class: extra,
}: NoticeStackProps) {
  // The notices shown last time: one that appears is announced, and one that goes and comes back
  // is announced again.
  const shown = useRef<ReadonlySet<NoticeId>>(new Set());
  useEffect(() => {
    if (!interactive) return;
    for (const notice of notices) {
      if (notice.announce === null || shown.current.has(notice.id)) continue;
      announce(notice.first);
    }
    shown.current = new Set(notices.map((notice) => notice.id));
  }, [notices, interactive]);

  if (notices.length === 0) return null;
  return (
    <div class={extra === undefined ? 'notice-stack' : `notice-stack ${extra}`}>
      {notices.map((notice) =>
        notice.action === 'expand' ? (
          // "{n} more notices" is a disclosure, not a notice of its own (§9.7).
          <p key={notice.id} class="notice-more">
            {interactive ? (
              <button type="button" class="text-button" onClick={() => onAction?.(notice)}>
                {notice.first}
              </button>
            ) : (
              <span class="text-button is-static">{notice.first}</span>
            )}
          </p>
        ) : (
          <div
            key={notice.id}
            class={`notice notice-${notice.tone}`}
            role={notice.tone === 'critical' ? 'alert' : 'status'}
            data-notice={notice.id}
            // "Cloud blocked" and "Update ready" move focus here, so it can take focus from script.
            tabIndex={interactive ? -1 : undefined}
          >
            <p>
              <FirstSentence notice={notice} interactive={interactive} />
              {notice.rest === null ? null : ` ${notice.rest}`}
            </p>
            {notice.note !== null && <p class="notice-note">{notice.note}</p>}
            <ActionControl notice={notice} interactive={interactive} onAction={onAction} />
          </div>
        ),
      )}
    </div>
  );
}
