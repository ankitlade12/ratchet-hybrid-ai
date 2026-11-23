// The mark's one source (D-29a; 03-DESIGN.md §8, UI-SPEC §23): "rising ratchet teeth", three
// sawtooth teeth rising left to right on a 32-unit tile with corner radius 3. The lockup draws it
// inline from these constants with theme classes, and the icon script (plan 03-09) rasterizes
// every icon from markSvg. The user approves the final form before the first deploy that shows it.
// Node-importable: no DOM, no JSX, no imports.

// The proposal and the two alternatives the user may pick instead (03-DESIGN.md §8).
export type MarkVariant = 'teeth' | 'whisker' | 'monogram';
export const MARK_VARIANTS: readonly MarkVariant[] = ['teeth', 'whisker', 'monogram'];
// The mark Ratchet ships.
export const MARK_VARIANT: MarkVariant = 'teeth';

export const MARK_VIEWBOX = '0 0 32 32';
export const MARK_TILE_RX = 3;
export const MARK_TEETH_PATH = 'M6 25 L12 19 L12 25 L18 14 L18 25 L24 8 L24 25 Z';

// The light pair: the favicon, the app icons and the extension icons always use it.
export const MARK_LIGHT = { tile: '#1D5C47', teeth: '#FFFFFF' } as const;

export type MarkSvgOptions = {
  variant?: MarkVariant;
  // The maskable icon's form.
  padded?: boolean;
  tile: string;
  teeth: string;
  // 0 for the maskable icon, whose tile bleeds to the edge.
  rx?: number;
  // Width and height in pixels; without it the SVG scales to its box.
  size?: number;
};

const HEX_COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

// The mark as a standalone SVG document. Colours must be hex: nothing else is ever written into
// the markup.
export function markSvg({ tile, teeth, rx = MARK_TILE_RX, size }: MarkSvgOptions): string {
  for (const colour of [tile, teeth]) {
    if (!HEX_COLOUR.test(colour)) throw new RangeError('markSvg takes hex colours only');
  }
  if (!Number.isFinite(rx) || rx < 0 || (size !== undefined && !(size > 0))) {
    throw new RangeError('markSvg takes a non-negative radius and a positive size');
  }
  const box = size === undefined ? '' : ` width="${size}" height="${size}"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEWBOX}"${box}><rect width="32" height="32" rx="${rx}" fill="${tile}"/><path d="${MARK_TEETH_PATH}" fill="${teeth}"/></svg>`;
}
