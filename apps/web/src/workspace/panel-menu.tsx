// The panel's "Menu" (04-UI-SPEC §7.2, §14, E17; 05-UI-SPEC §7.2): in Chrome's side panel a six-page
// nav can't sit in the strip, so row 1 ends with "Menu", a text button with a 12px chevron that opens
// a native popover="auto" holding <nav aria-label="Ratchet">: Workspace, Dashboard, Team, Replay lab,
// Settings and Privacy, the current page marked by aria-current, weight 600 and a check (never a side bar, the
// world's No Side Stripe Rule). Opening keeps focus on "Menu" and Tab enters the list; Esc, a click
// outside or a chosen link closes it, and Esc gives focus back to "Menu". Anchored below the button
// and aligned to its end, it flips above when there's no room below. Six static links: no loading
// state, and a route chunk that fails lands in E12. Never in fixture mode.
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { menuLinks, type StripPage, type StripSurface } from './strip-items.ts';

function Chevron() {
  return (
    <svg class="chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.75 4.5 6 7.75 9.25 4.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    </svg>
  );
}

function CheckGlyph() {
  return (
    <svg class="strip-menu-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M2 6.5 4.75 9.25 10 3.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="square"
      />
    </svg>
  );
}

// The strip's fixture form (the front door's docked example, the boot skeleton, the chunk-failed
// screen): the same "Menu" and chevron, drawn static, never a control.
export function StaticMenu() {
  return (
    <span class="text-button strip-menu strip-page is-static">
      Menu
      <Chevron />
    </span>
  );
}

export type PanelMenuProps = { page: StripPage; surface: StripSurface };

export function PanelMenu({ page, surface }: PanelMenuProps) {
  const id = useId();
  const popoverId = `${id}-menu`;
  // A dashed ident for CSS anchor positioning from the useId value.
  const anchor = `--menu-${id.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = popover.current;
    if (element === null) return;
    const onToggle = (event: Event) => {
      const opened = (event as ToggleEvent).newState === 'open';
      setOpen(opened);
      if (opened) return;
      // A dismiss that leaves focus nowhere, or inside the closed popover, gives it back to Menu.
      const active = document.activeElement;
      if (active === null || active === document.body || element.contains(active)) {
        button.current?.focus();
      }
    };
    element.addEventListener('toggle', onToggle);
    return () => element.removeEventListener('toggle', onToggle);
  }, []);

  return (
    <>
      <button
        ref={button}
        type="button"
        class="text-button strip-menu"
        popovertarget={popoverId}
        aria-expanded={open ? 'true' : 'false'}
        style={`anchor-name: ${anchor}`}
      >
        Menu
        <Chevron />
      </button>
      <div
        ref={popover}
        id={popoverId}
        popover="auto"
        class="strip-menu-popover"
        style={`position-anchor: ${anchor}`}
      >
        <nav aria-label="Ratchet">
          <ul class="strip-menu-list">
            {menuLinks(page, surface).map((link) => (
              <li key={link.page}>
                <a
                  href={link.href}
                  aria-current={link.current ? 'page' : undefined}
                  // Another page replaces this strip, menu and all, and its h1 takes focus; the
                  // current page's link only closes the menu, and focus goes back to "Menu".
                  onClick={() => {
                    if (link.current) popover.current?.hidePopover();
                  }}
                >
                  {link.text}
                  {link.current && <CheckGlyph />}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </>
  );
}
