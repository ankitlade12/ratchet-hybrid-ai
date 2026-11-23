// The mark's one source (D-29a; 03-DESIGN.md §8, UI-SPEC §23): a 32-unit tile with corner radius
// 3 holding one glyph. Three marks were drawn in the same tile: the "rising ratchet teeth"
// proposal, the whisker glyph and the "R" monogram. At plan 03-14's checkpoint (2026-11-23) the
// user chose the monogram: at 16 to 32 px the teeth read as phone signal bars, a network-status
// icon in an app about on-device versus cloud. The lockup draws MARK_VARIANT inline with theme
// classes, and scripts/gen-icons.ts rasterizes every favicon, app icon and extension icon from
// markSvg; another mark changes MARK_VARIANT and reruns `npm run gen:icons`.
// Node-importable: no DOM, no JSX, no imports.

// The proposal and the two alternatives (03-DESIGN.md §8).
export type MarkVariant = 'teeth' | 'whisker' | 'monogram';
export const MARK_VARIANTS: readonly MarkVariant[] = ['teeth', 'whisker', 'monogram'];
// The mark Ratchet ships: the user's D-29a choice.
export const MARK_VARIANT: MarkVariant = 'monogram';

export const MARK_VIEWBOX = '0 0 32 32';
export const MARK_TILE_RX = 3;
export const MARK_TEETH_PATH = 'M6 25 L12 19 L12 25 L18 14 L18 25 L24 8 L24 25 Z';

export type MarkGlyph = { d: string; fillRule: 'nonzero' | 'evenodd' };

export const MARK_GLYPHS: Readonly<Record<MarkVariant, MarkGlyph>> = {
  // Each tooth a right triangle with a vertical face, the tops rising at 19, 14 and 8.
  teeth: { d: MARK_TEETH_PATH, fillRule: 'nonzero' },
  // (b) The trust whisker as a glyph: a short interval with its square point, crossing a vertical
  // gate bar, the point past the gate.
  whisker: {
    d: 'M10 6 H12.5 V26 H10 Z M5 14.75 H27 V17.25 H5 Z M16 13 H22 V19 H16 Z',
    fillRule: 'nonzero',
  },
  // (c) An "R" monogram: the stem, the bowl with its counter, the leg.
  monogram: {
    d: 'M9 7 H18.5 A5.5 5.5 0 0 1 18.5 18 H18 L23.5 25 H18.9 L13.7 18 H13 V25 H9 Z M13 10.5 V14.5 H18.25 A2 2 0 0 0 18.25 10.5 Z',
    fillRule: 'evenodd',
  },
};

// The light pair: the favicon, the app icons and the extension icons always use it.
export const MARK_LIGHT = { tile: '#1D5C47', teeth: '#FFFFFF' } as const;

export type MarkSvgOptions = {
  // Which mark to draw; MARK_VARIANT by default.
  variant?: MarkVariant;
  // The maskable icon's form: the tile square to the edge, and the glyph scaled about the centre
  // into the central 80% safe zone.
  padded?: boolean;
  tile: string;
  // The glyph's colour (the proposal's teeth).
  teeth: string;
  // 0 for a full square, such as the apple-touch-icon, which the platform rounds itself.
  rx?: number;
  // Width and height in pixels; without it the SVG scales to its box.
  size?: number;
};

const HEX_COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
// Scales the glyph by 0.8 about the tile's centre (16, 16).
const SAFE_ZONE = 'translate(3.2 3.2) scale(0.8)';

// The mark as a standalone SVG document, titled with the product's name. Colours must be hex and
// the variant one of the three: nothing else is ever written into the markup.
export function markSvg({
  variant = MARK_VARIANT,
  padded = false,
  tile,
  teeth,
  rx = MARK_TILE_RX,
  size,
}: MarkSvgOptions): string {
  for (const colour of [tile, teeth]) {
    if (!HEX_COLOUR.test(colour)) throw new RangeError('markSvg takes hex colours only');
  }
  if (!Number.isFinite(rx) || rx < 0 || (size !== undefined && !(size > 0))) {
    throw new RangeError('markSvg takes a non-negative radius and a positive size');
  }
  if (!MARK_VARIANTS.includes(variant)) throw new RangeError('markSvg draws its three marks only');
  const glyph = MARK_GLYPHS[variant];
  const box = size === undefined ? '' : ` width="${size}" height="${size}"`;
  const rule = glyph.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';
  const path = `<path d="${glyph.d}" fill="${teeth}"${rule}/>`;
  const art = padded ? `<g transform="${SAFE_ZONE}">${path}</g>` : path;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEWBOX}"${box}><title>Ratchet</title><rect width="32" height="32" rx="${padded ? 0 : rx}" fill="${tile}"/>${art}</svg>`;
}
