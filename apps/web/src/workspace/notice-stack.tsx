// The notice stack (UI-SPEC W2, §9.7, §15.4): notices.ts decides which notices show and in what
// order; this draws them. A critical notice is an alert and the rest are status, each with its fact
// in 600, an optional second line and one action at most: "Reload Ratchet" or "Dismiss notice".
// Nothing here reloads a page by itself: every action waits for a click and goes to onAction. A
// notice that asks for a live-region announcement gets one, once, when it appears (E1 and E7 to E9
// assertive; E2 and E3 polite). Fixture mode (interactive false) draws the same notices with no
// focusable control and announces nothing. Fixture-safe: no Firebase or router import.
import { useEffect, useRef } from 'preact/hooks';
import { announce } from './live-regions.tsx';
import type { Notice, NoticeId } from './notices.ts';
import './notice-stack.css';

export type NoticeStackProps = {
  notices: readonly Notice[];
  interactive?: boolean;
  // The notice's action was clicked.
  onAction?(notice: Notice): void;
  class?: string;
};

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
  const label = dismiss ? 'Dismiss notice' : 'Reload Ratchet';
  const className = dismiss ? 'text-button' : 'button button-secondary';
  if (!interactive) return <span class={`${className} is-static`}>{label}</span>;
  return (
    <button type="button" class={className} onClick={() => onAction?.(notice)}>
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
      announce(notice.first, { assertive: notice.announce === 'assertive' });
    }
    shown.current = new Set(notices.map((notice) => notice.id));
  }, [notices, interactive]);

  if (notices.length === 0) return null;
  return (
    <div class={extra === undefined ? 'notice-stack' : `notice-stack ${extra}`}>
      {notices.map((notice) => (
        <div
          key={notice.id}
          class={`notice notice-${notice.tone}`}
          role={notice.tone === 'critical' ? 'alert' : 'status'}
          data-notice={notice.id}
          // "Cloud blocked" and "Update ready" move focus here, so it can take focus from script.
          tabIndex={interactive ? -1 : undefined}
        >
          <p>
            <strong class="notice-first">{notice.first}</strong>
            {notice.rest === null ? null : ` ${notice.rest}`}
          </p>
          {notice.note !== null && <p class="notice-note">{notice.note}</p>}
          <ActionControl notice={notice} interactive={interactive} onAction={onAction} />
        </div>
      ))}
    </div>
  );
}
