import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { chromium } from '@playwright/test';
import {
  MARK_LIGHT,
  MARK_TILE_RX,
  MARK_VARIANT,
  MARK_VARIANTS,
  type MarkVariant,
  markSvg,
} from '../apps/web/src/brand/mark.ts';

// One mark, every icon (D-29a; UI-SPEC §23; 03-DESIGN.md §8). It writes the favicon SVG from
// brand/mark.ts, then rasterizes every PNG the web app and the extension ship from that same SVG
// in the installed Chrome, headless, in a throwaway profile; never a hosted converter. If Chrome
// won't launch, it falls back to macOS qlmanage and says so. It also draws a comparison sheet of
// the three marks at 16, 32 and 180 px on light and dark grounds, for the user's choice at plan
// 03-14's checkpoint, into the git-ignored .work/ui/brand/marks.png; the sheet never ships.
//
//   node scripts/gen-icons.ts [--variant teeth|whisker|monogram]     (npm run gen:icons)
//
// Without --variant it draws MARK_VARIANT, the mark the lockup draws; switching marks changes
// MARK_VARIANT in brand/mark.ts and reruns this script, so the lockup and the icons stay one mark.
// Every PNG it writes carries its provenance inside the file (Impeccable's FINISH: every shipping
// raster carries its provenance; finish review U2): a tEXt chunk under the key Impeccable's
// embed-prompt reads, naming this script, the mark's source and variant, and that no image model
// was used, so `impeccable embed-prompt --scan` finds none missing.
// Exit codes: 0 done, 1 failed, 2 usage.

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHEET = '.work/ui/brand/marks.png';

type Icon = { path: string; size: number; rx?: number; padded?: boolean };

// Every icon, sized as its name says, all in the light pair (UI-SPEC §23).
export const ICONS: readonly Icon[] = [
  { path: 'apps/web/public/favicon-32.png', size: 32 },
  // iOS rounds the corners itself and fills transparency with black: a full square.
  { path: 'apps/web/public/apple-touch-icon.png', size: 180, rx: 0 },
  { path: 'apps/web/public/icon-192.png', size: 192 },
  { path: 'apps/web/public/icon-512.png', size: 512 },
  // The tile to the edge, the mark inside the central 80% safe zone.
  { path: 'apps/web/public/icon-maskable-512.png', size: 512, padded: true },
  { path: 'apps/extension/public/icons/16.png', size: 16 },
  { path: 'apps/extension/public/icons/32.png', size: 32 },
  { path: 'apps/extension/public/icons/48.png', size: 48 },
  { path: 'apps/extension/public/icons/128.png', size: 128 },
];

type Job = { path: string; size: number; svg: string; provenance: string };

// The PNG text key Impeccable's embed-prompt writes and reads (`--read`, `--scan`).
export const PROVENANCE_KEY = 'impeccable:prompt';

// What an icon is and where it came from, in plain ASCII (a tEXt chunk is Latin-1).
export function provenanceFor(icon: Icon, variant: MarkVariant): string {
  const form = icon.padded
    ? 'the maskable form: the tile square to the edge, the glyph in the central 80% safe zone'
    : icon.rx === 0
      ? 'a full square, the corners left to the platform'
      : `the tile with corner radius ${MARK_TILE_RX}/32`;
  return [
    `Origin: drawn by scripts/gen-icons.ts from the mark's one source, apps/web/src/brand/mark.ts`,
    `(the ${variant} mark in the light pair, tile ${MARK_LIGHT.tile} and glyph ${MARK_LIGHT.teeth}; ${form}),`,
    `rasterized at ${icon.size} x ${icon.size} px from that SVG in headless Chrome by Playwright.`,
    'Deterministic: rerunning the script redraws it. No image model was used.',
  ].join(' ');
}

// The PNG with one tEXt chunk, key PROVENANCE_KEY, just before IEND; an earlier one is replaced.
export function withProvenance(png: Buffer, text: string): Buffer {
  if (!/^[\x20-\x7e]*$/.test(text)) throw new RangeError('provenance is printable ASCII only');
  const chunks: Buffer[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const end = offset + 12 + length;
    const type = png.toString('latin1', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const ours =
      type === 'tEXt' &&
      data.toString('latin1', 0, PROVENANCE_KEY.length + 1) === `${PROVENANCE_KEY}\0`;
    if (type === 'IEND') {
      const body = Buffer.concat([
        Buffer.from('tEXt', 'latin1'),
        Buffer.from(`${PROVENANCE_KEY}\0${text}`, 'latin1'),
      ]);
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length - 4);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(body));
      chunks.push(head, body, crc);
    }
    if (!ours) chunks.push(png.subarray(offset, end));
    offset = end;
  }
  return Buffer.concat([png.subarray(0, 8), ...chunks]);
}

function stamp(job: Job): void {
  writeFileSync(job.path, withProvenance(readFileSync(job.path), job.provenance));
}

const page = (body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:transparent}svg{display:block}</style></head><body>${body}</body></html>`;

function variantFrom(args: readonly string[]): MarkVariant | null {
  const at = args.findIndex((arg) => arg === '--variant' || arg.startsWith('--variant='));
  if (at === -1) return args.length === 0 ? MARK_VARIANT : null;
  const value = args[at]?.includes('=') ? args[at]?.split('=')[1] : args[at + 1];
  const known = MARK_VARIANTS.find((variant) => variant === value);
  const extra = args.length !== (args[at]?.includes('=') ? 1 : 2);
  return known === undefined || extra ? null : known;
}

function jobsFor(variant: MarkVariant): Job[] {
  return ICONS.map((icon) => ({
    path: join(ROOT, icon.path),
    size: icon.size,
    svg: markSvg({ variant, ...MARK_LIGHT, rx: icon.rx, padded: icon.padded, size: icon.size }),
    provenance: provenanceFor(icon, variant),
  }));
}

// The comparison sheet: each mark at 16, 32 and 180 px, on the light ground and on the dark one.
function sheet(): string {
  const cell = (variant: MarkVariant, size: number, ground: string) =>
    `<td style="background:${ground};padding:16px;text-align:center;vertical-align:middle">${markSvg({ variant, ...MARK_LIGHT, size })}</td>`;
  const rows = MARK_VARIANTS.map(
    (variant) =>
      `<tr><th style="padding:16px;text-align:start;font:600 15px system-ui">${variant}${variant === MARK_VARIANT ? ' (shipped)' : ''}</th>${[16, 32, 180].map((size) => cell(variant, size, '#EDF1EB')).join('')}${[16, 32, 180].map((size) => cell(variant, size, '#0E1411')).join('')}</tr>`,
  ).join('');
  const head = `<tr><th></th>${['16', '32', '180', '16', '32', '180'].map((size, index) => `<th style="padding:8px;font:13px system-ui;background:${index < 3 ? '#EDF1EB' : '#0E1411'};color:${index < 3 ? '#17201B' : '#E4EBE6'}">${size} px</th>`).join('')}</tr>`;
  return `<table id="sheet" style="border-collapse:collapse;background:#FFFFFF">${head}${rows}</table>`;
}

async function withChrome(jobs: readonly Job[], variant: MarkVariant): Promise<void> {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const tab = await browser.newPage({
      viewport: { width: 1200, height: 900 },
      deviceScaleFactor: 1,
    });
    for (const job of jobs) {
      await tab.setContent(page(job.svg));
      const png = await tab.screenshot({
        omitBackground: true,
        clip: { x: 0, y: 0, width: job.size, height: job.size },
      });
      mkdirSync(dirname(job.path), { recursive: true });
      writeFileSync(job.path, withProvenance(png, job.provenance));
    }
    await tab.setContent(page(sheet()));
    mkdirSync(dirname(join(ROOT, SHEET)), { recursive: true });
    await tab.locator('#sheet').screenshot({ path: join(ROOT, SHEET) });
    console.log(`gen-icons: ${jobs.length} icons drawn with the ${variant} mark in Chrome`);
    console.log(`gen-icons: comparison sheet at ${SHEET} (not shipped)`);
  } finally {
    await browser.close();
  }
}

// macOS Quick Look draws each SVG on an opaque white ground with its own padding: a last resort.
function withQuickLook(jobs: readonly Job[]): void {
  const work = mkdtempSync(join(tmpdir(), 'gen-icons-'));
  try {
    for (const job of jobs) {
      const svg = join(work, `${job.size}-${basename(job.path, '.png')}.svg`);
      writeFileSync(svg, job.svg);
      execFileSync('qlmanage', ['-t', '-s', String(job.size), '-o', work, svg], {
        stdio: 'ignore',
      });
      mkdirSync(dirname(job.path), { recursive: true });
      copyFileSync(`${svg}.png`, job.path);
      stamp(job);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`gen-icons: ${jobs.length} icons drawn with qlmanage; no comparison sheet`);
}

export async function main(args: readonly string[]): Promise<number> {
  const variant = variantFrom(args);
  if (variant === null) {
    console.error(`usage: node scripts/gen-icons.ts [--variant ${MARK_VARIANTS.join('|')}]`);
    return 2;
  }
  writeFileSync(
    join(ROOT, 'apps/web/public/favicon.svg'),
    `${markSvg({ variant, ...MARK_LIGHT })}\n`,
  );
  const jobs = jobsFor(variant);
  try {
    await withChrome(jobs, variant);
  } catch (error) {
    const name = error instanceof Error ? error.name : 'unknown';
    console.error(
      `gen-icons: Chrome did not draw the icons (${name}); falling back to qlmanage, whose icons sit on an opaque white ground`,
    );
    withQuickLook(jobs);
  }
  if (variant !== MARK_VARIANT) {
    console.error(
      `gen-icons: drew ${variant}, but the lockup draws ${MARK_VARIANT}; set MARK_VARIANT in apps/web/src/brand/mark.ts to ship it`,
    );
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
