// The mark and the lockup (D-29a; UI-SPEC §23, §15.3): the same lockup everywhere, the app's
// status strip and the front door's top bar. The mark draws inline from brand/mark.ts, the variant
// Ratchet ships, with the mark-tile and mark-teeth classes, so it follows the theme, and is hidden
// from assistive technology; the wordmark carries the name. As a link the lockup is named for
// where it goes: "Ratchet Workspace" for the app, "Ratchet home" for the front door. Fixture-safe:
// no imports beyond the mark's constants.
import { MARK_GLYPHS, MARK_TILE_RX, MARK_VARIANT, MARK_VIEWBOX } from './mark.ts';
import './lockup.css';

const GLYPH = MARK_GLYPHS[MARK_VARIANT];

export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg
      class="mark"
      width={size}
      height={size}
      viewBox={MARK_VIEWBOX}
      aria-hidden="true"
      focusable="false"
    >
      <rect class="mark-tile" width="32" height="32" rx={MARK_TILE_RX} />
      <path class="mark-teeth" d={GLYPH.d} fill-rule={GLYPH.fillRule} />
    </svg>
  );
}

export type LockupProps = {
  // A link to this address; without it the lockup is plain (the panel, fixture renders).
  href?: string;
  class?: string;
};

// "Ratchet home" for the front door, "Ratchet Workspace" for anything in the app.
function linkName(href: string): string {
  return href.split(/[?#]/)[0] === '/' ? 'Ratchet home' : 'Ratchet Workspace';
}

export function Lockup({ href, class: extra }: LockupProps) {
  const className = extra === undefined ? 'lockup' : `lockup ${extra}`;
  const body = (
    <>
      <Mark />
      <span class="lockup-wordmark">Ratchet</span>
    </>
  );
  if (href === undefined) return <span class={className}>{body}</span>;
  return (
    <a class={className} href={href} aria-label={linkName(href)}>
      {body}
    </a>
  );
}
