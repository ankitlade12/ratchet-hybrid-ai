// The status strip (UI-SPEC §7, W1, §23, §15.3): a <header> that starts with the lockup, then the
// on-device state, then only what is present. Its own width picks the form:
// - narrow (the side panel): row 1 is the plain lockup, the on-device state and "Settings"; row 2
//   holds the other states and appears only when one is present;
// - from 900px (a tab): one row, the lockup linking to the Workspace, the "Ratchet" nav with
//   aria-current, a flexible gap, then every state.
// Both forms share one DOM order, so the tab order follows what is shown. Fixture mode
// (interactive false) draws the same strip from its props with no focusable control, for the
// front door's docked example panel. Fixture-safe: no Firebase or router import.
import { Lockup } from '../brand/lockup.tsx';
import { type StripItem, type StripSurface, settingsHref } from './strip-items.ts';
import './status-strip.css';

// Plan 04-01 adds the dashboard and plan 04-03 the team page, which the nav doesn't list yet (plan
// 04-03 Task 3's Menu does): there no link is current, and the panel's text button goes back to the
// Workspace.
export type StripPage = 'workspace' | 'settings' | 'dashboard' | 'team';

// What the strip's buttons ask for: "Update ready" opens the update notice (E6), and "Cloud
// blocked" moves focus to the notice that explains it.
export type StripHandlers = {
  onOpenUpdate?(): void;
  onFocusNotice?(notice: 'app-check' | 'app-check-stuck'): void;
};

export type StatusStripProps = StripHandlers & {
  items: readonly StripItem[];
  // The page the strip is on: the nav marks it, and the panel's text button goes to the other.
  page?: StripPage;
  surface?: StripSurface;
  interactive?: boolean;
};

type PageLink = { page: StripPage; text: string; href: string };

function pageLinks(surface: StripSurface): { workspace: PageLink; settings: PageLink } {
  return {
    workspace: {
      page: 'workspace',
      text: 'Workspace',
      href: surface === 'panel' ? '/app?surface=panel' : '/app',
    },
    settings: { page: 'settings', text: 'Settings', href: settingsHref(surface) },
  };
}

function itemClass(item: StripItem): string {
  return `strip-state is-${item.tone}${item.marked ? ' is-marked' : ''}`;
}

function Item({
  item,
  interactive,
  handlers,
}: {
  item: StripItem;
  interactive: boolean;
  handlers: StripHandlers;
}) {
  const body = (
    <>
      {item.dot && <span class="strip-dot" aria-hidden="true" />}
      {item.text}
    </>
  );
  const action = item.action;
  if (!interactive || action === null) return <span class={itemClass(item)}>{body}</span>;
  switch (action.kind) {
    case 'link':
      return (
        <a class={`${itemClass(item)} strip-link`} href={action.href} aria-label={action.label}>
          {body}
        </a>
      );
    case 'open-update':
      return (
        <button
          type="button"
          class={`text-button ${itemClass(item)}`}
          onClick={() => handlers.onOpenUpdate?.()}
        >
          {body}
        </button>
      );
    case 'focus-notice':
      return (
        <button
          type="button"
          class={`text-button ${itemClass(item)}`}
          onClick={() => handlers.onFocusNotice?.(action.notice)}
        >
          {body}
        </button>
      );
  }
}

export function StatusStrip({
  items,
  page = 'workspace',
  surface = 'tab',
  interactive = true,
  ...handlers
}: StatusStripProps) {
  const onDevice = items.find((item) => item.id === 'on-device');
  const more = items.filter((item) => item.id !== 'on-device');
  const links = pageLinks(surface);
  const other = page === 'workspace' ? links.settings : links.workspace;
  return (
    <header class="status-strip">
      <div class="strip-inner">
        <div class="strip-main">
          <div class="strip-start">
            {interactive ? (
              <>
                <Lockup class="strip-lockup-plain" />
                <Lockup class="strip-lockup-link" href={links.workspace.href} />
                <nav class="strip-nav" aria-label="Ratchet">
                  {[links.workspace, links.settings].map((link) => (
                    <a
                      key={link.page}
                      href={link.href}
                      aria-current={link.page === page ? 'page' : undefined}
                    >
                      {link.text}
                    </a>
                  ))}
                </nav>
              </>
            ) : (
              <Lockup />
            )}
          </div>
          <div class="strip-end">
            {onDevice !== undefined && (
              <Item item={onDevice} interactive={interactive} handlers={handlers} />
            )}
            {interactive ? (
              <a class="text-button strip-page" href={other.href}>
                {other.text}
              </a>
            ) : (
              <span class="text-button strip-page is-static">{other.text}</span>
            )}
          </div>
        </div>
        {more.length > 0 && (
          <ul class="strip-more">
            {more.map((item) => (
              <li key={item.id}>
                <Item item={item} interactive={interactive} handlers={handlers} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </header>
  );
}
