import { existsSync, readFileSync } from 'node:fs';
import { crc32, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MARK_GLYPHS, MARK_LIGHT, MARK_VARIANT, markSvg } from '../../apps/web/src/brand/mark.ts';
import { ICONS, PROVENANCE_KEY, provenanceFor, withProvenance } from '../../scripts/gen-icons.ts';

// One mark, every icon (D-29a; UI-SPEC §6, §23): every PNG that scripts/gen-icons.ts draws from
// brand/mark.ts is its named size, the favicon is the shipped mark's light SVG, every icon the web
// app manifest, index.html and the extension manifest name exists, and the maskable icon's tile
// bleeds to its edges with the mark inside the central 80% safe zone. vite.config.ts is read as
// text and never run: it loads a dev plugin that reads this machine's App Check secrets.

const root = new URL('../../', import.meta.url);
const at = (path: string) => new URL(path, root);
const readText = (path: string) => readFileSync(at(path), 'utf8');

const WEB = 'apps/web/public/';
const EXTENSION = 'apps/extension/public/';
const SIZED: readonly (readonly [string, number])[] = [
  [`${WEB}favicon-32.png`, 32],
  [`${WEB}apple-touch-icon.png`, 180],
  [`${WEB}icon-192.png`, 192],
  [`${WEB}icon-512.png`, 512],
  [`${WEB}icon-maskable-512.png`, 512],
  [`${EXTENSION}icons/16.png`, 16],
  [`${EXTENSION}icons/32.png`, 32],
  [`${EXTENSION}icons/48.png`, 48],
  [`${EXTENSION}icons/128.png`, 128],
];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// The light pair's tile, #1D5C47, and glyph, #FFFFFF.
const TILE = [0x1d, 0x5c, 0x47];
const GLYPH = [0xff, 0xff, 0xff];

// A PNG's bytes, once the test has checked that the file is there.
function png(path: string): Buffer {
  expect(existsSync(at(path)), `${path} exists`).toBe(true);
  return readFileSync(at(path));
}

type Image = { width: number; height: number; channels: number; pixels: Uint8Array };

function paeth(left: number, up: number, upLeft: number): number {
  const guess = left + up - upLeft;
  const toLeft = Math.abs(guess - left);
  const toUp = Math.abs(guess - up);
  const toUpLeft = Math.abs(guess - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

// An 8-bit, non-interlaced RGB or RGBA PNG decoded to pixels: its IDAT chunks joined, inflated and
// unfiltered line by line (PNG spec §9).
function decode(bytes: Buffer): Image {
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const [depth, colour, , , interlace] = bytes.subarray(24, 29);
  expect({ depth, colour: colour === 2 || colour === 6, interlace }).toEqual({
    depth: 8,
    colour: true,
    interlace: 0,
  });
  const channels = colour === 6 ? 4 : 3;
  const chunks: Buffer[] = [];
  for (let offset = 8; offset < bytes.length; ) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString('latin1', offset + 4, offset + 8) === 'IDAT') {
      chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const byte = raw[y * (stride + 1) + 1 + x] ?? 0;
      const left = x >= channels ? (pixels[y * stride + x - channels] ?? 0) : 0;
      const up = y > 0 ? (pixels[(y - 1) * stride + x] ?? 0) : 0;
      const upLeft = x >= channels && y > 0 ? (pixels[(y - 1) * stride + x - channels] ?? 0) : 0;
      const predictor = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter ?? 0];
      expect(predictor, `PNG filter ${filter}`).toBeDefined();
      pixels[y * stride + x] = (byte + (predictor ?? 0)) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

// The pixel at (x, y) as [r, g, b, a].
function pixel(image: Image, x: number, y: number): number[] {
  const start = (Math.round(y) * image.width + Math.round(x)) * image.channels;
  const rgb = [...image.pixels.subarray(start, start + 3)];
  return [...rgb, image.channels === 4 ? (image.pixels[start + 3] ?? 0) : 255];
}

// Within 2 of a colour on every channel, and opaque.
function near(found: number[], colour: number[]): boolean {
  return (
    found[3] === 255 && colour.every((value, index) => Math.abs((found[index] ?? 0) - value) <= 2)
  );
}

describe('every icon is a PNG of its named size (IHDR, bytes 16 to 24)', () => {
  it.each(SIZED)('%s is %i px square', (path, size) => {
    const bytes = png(path);
    expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(bytes.toString('latin1', 12, 16)).toBe('IHDR');
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([size, size]);
  });
});

describe('the maskable icon (UI-SPEC §23)', () => {
  it('bleeds the tile colour to every edge and corner', () => {
    const image = decode(png(`${WEB}icon-maskable-512.png`));
    const last = image.width - 1;
    for (const [x, y] of [
      [0, 0],
      [last, 0],
      [0, last],
      [last, last],
      [256, 0],
      [0, 256],
      [last, 256],
      [256, last],
    ] as const) {
      expect(pixel(image, x, y), `(${x}, ${y})`).toSatisfy((found: number[]) => near(found, TILE));
    }
  });

  it('keeps the mark inside the central 80% safe zone, and the mark is there', () => {
    const image = decode(png(`${WEB}icon-maskable-512.png`));
    const centre = image.width / 2;
    // Beyond 40% of the size from the centre, every pixel is the tile.
    for (const share of [0.41, 0.45, 0.49]) {
      for (let step = 0; step < 144; step++) {
        const angle = (step / 144) * 2 * Math.PI;
        const x = centre + share * image.width * Math.cos(angle);
        const y = centre + share * image.width * Math.sin(angle);
        expect(pixel(image, x, y), `${share} at ${step * 2.5}°`).toSatisfy((found: number[]) =>
          near(found, TILE),
        );
      }
    }
    let glyph = 0;
    for (let y = 0; y < image.height; y += 4) {
      for (let x = 0; x < image.width; x += 4) if (near(pixel(image, x, y), GLYPH)) glyph++;
    }
    expect(glyph / ((image.width / 4) * (image.height / 4))).toBeGreaterThan(0.05);
  });

  it('the apple-touch-icon is a full square with no transparency at its corners', () => {
    const image = decode(png(`${WEB}apple-touch-icon.png`));
    const last = image.width - 1;
    for (const [x, y] of [
      [0, 0],
      [last, 0],
      [0, last],
      [last, last],
    ] as const) {
      expect(pixel(image, x, y), `(${x}, ${y})`).toSatisfy((found: number[]) => near(found, TILE));
    }
  });
});

describe('the favicon is the shipped mark (one source)', () => {
  it('favicon.svg is brand/mark.ts’s light SVG for the variant the lockup draws', () => {
    expect(existsSync(at(`${WEB}favicon.svg`)), 'favicon.svg exists').toBe(true);
    expect(readText(`${WEB}favicon.svg`).trim()).toBe(
      markSvg({ variant: MARK_VARIANT, ...MARK_LIGHT }),
    );
  });

  it('the shipped mark is the user’s D-29a choice: the "R" monogram, its counter cut evenodd', () => {
    expect(MARK_VARIANT).toBe('monogram');
    const favicon = readText(`${WEB}favicon.svg`);
    expect(favicon).toContain(`d="${MARK_GLYPHS.monogram.d}"`);
    expect(favicon).toContain('fill-rule="evenodd"');
    expect(favicon).not.toContain(MARK_GLYPHS.teeth.d);
  });
});

// The `{...}` or `[...]` literal after `key:` on a line that starts with the key.
function literalAfter(text: string, key: string): string {
  const found = new RegExp(`^[ \\t]*${key}:[ \\t]*([[{])`, 'm').exec(text);
  if (found === null) return '';
  const open = found[1];
  const close = open === '{' ? '}' : ']';
  const start = found.index + found[0].length - 1;
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    if (text[index] === open) depth++;
    if (text[index] === close) depth--;
    if (depth === 0) return text.slice(start, index + 1);
  }
  return '';
}

// A string field written as `key: '...'` in a literal, on its own line or after `{` or `,`.
function field(literal: string, key: string): string | undefined {
  return new RegExp(`(?:^|[\\s{,])${key}:[ \\t]*'([^']*)'`, 'm').exec(literal)?.[1];
}

describe('the web app manifest (vite.config.ts; UI-SPEC §23)', () => {
  const config = readText('apps/web/vite.config.ts');
  const manifest = literalAfter(config, 'manifest');
  const icons = [...literalAfter(manifest, 'icons').matchAll(/\{[^{}]*\}/g)].map(([icon]) => ({
    src: field(icon, 'src'),
    sizes: field(icon, 'sizes'),
    type: field(icon, 'type'),
    purpose: field(icon, 'purpose'),
  }));

  it('names Ratchet, says what it does, opens the Workspace standalone, and paints the brand', () => {
    expect(config).not.toMatch(/^[ \t]*manifest:[ \t]*false/m);
    expect({
      name: field(manifest, 'name'),
      short_name: field(manifest, 'short_name'),
      description: field(manifest, 'description'),
      start_url: field(manifest, 'start_url'),
      scope: field(manifest, 'scope'),
      display: field(manifest, 'display'),
      background_color: field(manifest, 'background_color'),
      theme_color: field(manifest, 'theme_color'),
    }).toEqual({
      name: 'Ratchet',
      short_name: 'Ratchet',
      description: 'Triage and draft support replies in seconds.',
      start_url: '/app',
      scope: '/',
      display: 'standalone',
      background_color: '#EDF1EB',
      theme_color: '#1D5C47',
    });
  });

  it('lists 192 and 512 for any purpose and the maskable 512, each a file of its size', () => {
    expect(icons).toEqual([
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: undefined },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: undefined },
      {
        src: 'icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ]);
    for (const icon of icons) {
      const size = Number(icon.sizes?.split('x')[0]);
      expect(png(`${WEB}${icon.src}`).readUInt32BE(16), String(icon.src)).toBe(size);
    }
  });

  it('precaches the favicons and the apple-touch-icon, each a file', () => {
    const assets = [...literalAfter(config, 'includeAssets').matchAll(/'([^']+)'/g)].map(
      ([, name]) => name,
    );
    expect(assets).toEqual(['favicon.svg', 'favicon-32.png', 'apple-touch-icon.png']);
    for (const name of assets) expect(existsSync(at(`${WEB}${name}`)), String(name)).toBe(true);
  });
});

describe('index.html (UI-SPEC §6)', () => {
  const html = readText('apps/web/index.html');
  const tags = (name: string) =>
    [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map(([tag]) => tag);
  const attribute = (tag: string, name: string) =>
    new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

  it('links the SVG and 32 px favicons and the apple-touch-icon, each a file', () => {
    const icons = tags('link')
      .filter((tag) => /rel="(icon|apple-touch-icon)"/.test(tag))
      .map((tag) => ({
        rel: attribute(tag, 'rel'),
        href: attribute(tag, 'href'),
        type: attribute(tag, 'type'),
        sizes: attribute(tag, 'sizes'),
      }));
    expect(icons).toEqual([
      { rel: 'icon', href: '/favicon-32.png', type: 'image/png', sizes: '32x32' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml', sizes: undefined },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', type: undefined, sizes: undefined },
    ]);
    for (const icon of icons) {
      expect(existsSync(at(`${WEB}${icon.href?.slice(1)}`)), String(icon.href)).toBe(true);
    }
  });

  it('sets the theme colour for light and dark, and paints the ground on the first frame', () => {
    const themes = tags('meta')
      .filter((tag) => tag.includes('name="theme-color"'))
      .map((tag) => [attribute(tag, 'content'), attribute(tag, 'media')]);
    expect(themes).toEqual([
      ['#1D5C47', '(prefers-color-scheme: light)'],
      ['#0E1411', '(prefers-color-scheme: dark)'],
    ]);
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1]?.replace(/\s+/g, ' ') ?? '';
    expect(style).toMatch(/html \{ background: #EDF1EB;? \}/);
    expect(style).toMatch(
      /@media \(prefers-color-scheme: dark\) \{ html \{ background: #0E1411;? \} \}/,
    );
  });
});

// A PNG's chunks in order: type, data, and whether the stored CRC matches type and data.
function chunks(bytes: Buffer): { type: string; data: Buffer; crcOk: boolean }[] {
  const found: { type: string; data: Buffer; crcOk: boolean }[] = [];
  for (let offset = 8; offset < bytes.length; ) {
    const length = bytes.readUInt32BE(offset);
    const body = bytes.subarray(offset + 4, offset + 8 + length);
    found.push({
      type: body.toString('latin1', 0, 4),
      data: body.subarray(4),
      crcOk: bytes.readUInt32BE(offset + 8 + length) === crc32(body),
    });
    offset += 12 + length;
  }
  return found;
}

// The provenance text records, as Impeccable's embed-prompt stores them.
function provenance(bytes: Buffer): string[] {
  const prefix = `${PROVENANCE_KEY}\0`;
  return chunks(bytes)
    .filter(({ type, data }) => type === 'tEXt' && data.toString('latin1').startsWith(prefix))
    .map(({ data }) => data.toString('latin1').slice(prefix.length));
}

describe('every icon carries its provenance inside the file (finish review U2)', () => {
  it.each(ICONS.map((icon) => [icon.path, icon] as const))(
    '%s names its generator, its source, its mark and that no image model drew it',
    (path, icon) => {
      const bytes = png(path);
      expect(provenance(bytes)).toEqual([provenanceFor(icon, MARK_VARIANT, 'chrome')]);
      const [text = ''] = provenance(bytes);
      for (const words of [
        'scripts/gen-icons.ts',
        'apps/web/src/brand/mark.ts',
        `the ${MARK_VARIANT} mark`,
        `${icon.size} x ${icon.size} px`,
        'No image model was used.',
      ]) {
        expect(text).toContain(words);
      }
      // Every chunk is intact, and the record sits just before IEND.
      const all = chunks(bytes);
      expect(all.every((chunk) => chunk.crcOk)).toBe(true);
      expect(all.map((chunk) => chunk.type).slice(-2)).toEqual(['tEXt', 'IEND']);
    },
  );

  it('stamping again replaces the record and leaves the pixels alone', () => {
    const bytes = png(ICONS[0]?.path ?? '');
    const again = withProvenance(withProvenance(bytes, 'first'), 'second');
    expect(provenance(again)).toEqual(['second']);
    const idat = (from: Buffer) =>
      Buffer.concat(
        chunks(from)
          .filter((chunk) => chunk.type === 'IDAT')
          .map((c) => c.data),
      );
    expect(idat(again).equals(idat(bytes))).toBe(true);
    expect(() => withProvenance(bytes, 'naïve')).toThrow(RangeError);
  });
});

describe('the extension manifest’s icons (D-32)', () => {
  type Manifest = {
    icons?: Record<string, string>;
    action?: { default_icon?: Record<string, string> };
  };
  const manifest: Manifest = JSON.parse(readText(`${EXTENSION}manifest.json`));

  it('every icon it names is a PNG of the size it is named for', () => {
    const named = [
      ...Object.entries(manifest.icons ?? {}),
      ...Object.entries(manifest.action?.default_icon ?? {}),
    ];
    expect(named.length).toBe(6);
    for (const [size, path] of named) {
      expect(png(`${EXTENSION}${path}`).readUInt32BE(16), path).toBe(Number(size));
    }
  });
});
