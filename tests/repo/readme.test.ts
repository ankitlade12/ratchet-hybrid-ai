import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  EVALUATION_END,
  EVALUATION_START,
} from '../../packages/router/scripts/evaluation-section.ts';

// The README a judge reads first: the badges, the pitch, the architecture diagram and the
// screenshots above its sections, the sections in order, the judge guide's first link, the generated
// evaluation section's markers, and nothing internal, personal, broken or promised but never built.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const readme = readFileSync(`${ROOT}README.md`, 'utf8');

const LAB = 'https://ratchet-hybrid-ai.web.app/app/lab';
const LATEST_RELEASE = '../../releases/latest';
// The README's images live outside git, as assets of the v0.1.0 release, under these names.
const RELEASE_ASSETS = 'https://github.com/ankitlade12/ratchet-hybrid-ai/releases/download/v0.1.0/';
const DIAGRAM = { light: 'architecture-light.png', dark: 'architecture-dark.png' };
const SCREENSHOTS = ['panel.png', 'workspace.png', 'lab.png', 'privacy.png'];
const BADGE = 'https://img.shields.io/badge/';
const BADGES = [
  'License: Apache-2.0',
  'Live app',
  'Release v0.1.0',
  'Firebase AI Logic',
  'Chrome MV3',
];
const PITCH =
  'The support copilot that earns its way onto your device: Gemini Nano answers where it has ' +
  'proven accurate on your tickets, cloud Gemini handles the rest, and every answer shows where it ran.';
const ORDER = [
  'Try it',
  'How it works',
  'Evaluation',
  'Measured SDK findings',
  'Privacy',
  'Prior work',
  'Setup',
  'Workspaces',
  'License',
];

// Identifiers from the planning records, which stay out of the public repository.
const INTERNAL_IDS: [name: string, pattern: RegExp][] = [
  ['a decision ID', /\bD-\d{1,3}\b/],
  ['a threat ID', /\bT-\d{2}-(?:\d{2}|SC)\b/],
  ['a requirement or review ID', /\b[A-Z]{1,6}-\d{2}\b/],
  ['a plan ID', /(?<![\d.-])0\d-\d{2}(?![\d-])/],
  ['a pitfall number', /\bPitfall \d+/],
  ['a planning path', /\.planning\//],
];

// The lines outside fenced code blocks, where a `#` starts a heading.
function proseLines(markdown: string): string[] {
  let fenced = false;
  return markdown.split('\n').filter((line) => {
    if (line.startsWith('```')) fenced = !fenced;
    return !fenced && !line.startsWith('```');
  });
}

function headings(markdown: string): string[] {
  return proseLines(markdown)
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim());
}

// One H2 section's text, up to the next H2.
function section(markdown: string, title: string): string {
  const lines = proseLines(markdown);
  const start = lines.indexOf(`## ${title}`);
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

// Every link target in order: inline links, autolinks and bare URLs.
function links(markdown: string): string[] {
  const pattern = /\]\(([^)\s]+)[^)]*\)|<(https?:\/\/[^>\s]+)>|(https?:\/\/[^\s)<>\]`]+)/g;
  return [...markdown.matchAll(pattern)].map((match) => match[1] ?? match[2] ?? match[3] ?? '');
}

// The inline link targets inside the repository, without their #fragment.
function relativeLinks(markdown: string): string[] {
  return links(markdown)
    .filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('#'))
    .map((target) => target.split('#')[0] ?? '');
}

// Everything above the first section.
function head(markdown: string): string {
  const first = proseLines(markdown).find((line) => line.startsWith('## '));
  return first === undefined ? markdown : markdown.slice(0, markdown.indexOf(`\n${first}\n`) + 1);
}

// Every start tag of one HTML element, as written.
function tags(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'g'))].map(([tag]) => tag);
}

// One attribute's value in a start tag, or null when the tag has none.
function attribute(tag: string, name: string): string | null {
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null;
}

// The first whole element of that name, or '' when there is none.
function element(html: string, name: string): string {
  return html.match(new RegExp(`<${name}\\b[^>]*>[\\s\\S]*?</${name}>`))?.[0] ?? '';
}

// The markdown images, as [alt text, target] pairs.
function markdownImages(markdown: string): [alt: string, target: string][] {
  return [...markdown.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)].map(([, alt = '', target = '']) => [
    alt,
    target,
  ]);
}

function trackedFiles(): Set<string> {
  const { status, stdout } = spawnSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  expect(status).toBe(0);
  return new Set(stdout.split('\0').filter((path) => path !== ''));
}

describe('the README', () => {
  it('opens with the badge row, then the pitch, the architecture diagram and the screenshots', () => {
    const top = head(readme);
    const order = [
      top.indexOf(`[![${BADGES[0]}]`),
      top.indexOf(PITCH),
      top.indexOf('<picture>'),
      top.indexOf('<table>'),
    ];
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });

  it('links the demo video next to the live app and the replay lab', () => {
    expect(readme).toContain(
      '**Demo video:** [youtu.be/OvOfYT4yqDk](https://youtu.be/OvOfYT4yqDk)',
    );
  });

  it('names the license, the live app, the release, Firebase AI Logic and Chrome MV3 in badges', () => {
    const badges = markdownImages(head(readme)).filter(([, target]) => target.startsWith(BADGE));
    expect(badges.map(([alt]) => alt)).toEqual(BADGES);
  });

  it('draws the architecture diagram for dark and light color schemes, and describes it', () => {
    const hero = element(head(readme), 'picture');
    const sources = tags(hero, 'source').map((tag) => [
      attribute(tag, 'media'),
      attribute(tag, 'srcset'),
    ]);
    const images = tags(hero, 'img');
    expect(sources).toEqual([['(prefers-color-scheme: dark)', `${RELEASE_ASSETS}${DIAGRAM.dark}`]]);
    expect(images.map((tag) => attribute(tag, 'src'))).toEqual([
      `${RELEASE_ASSETS}${DIAGRAM.light}`,
    ]);
    expect(attribute(images[0] ?? '', 'alt')).toMatch(/^Architecture diagram: .{100,}/);
  });

  it('shows the screenshots in a table two columns wide, each with a caption under it', () => {
    const rows = element(head(readme), 'table').split('<tr>').slice(1);
    const cells = rows.map((row) => row.match(/<td\b[^>]*>[\s\S]*?<\/td>/g) ?? []);
    expect(cells.map((row) => row.length).filter((width) => width < 1 || width > 2)).toEqual([]);
    const shown = cells.flat().map((cell) => ({
      image: attribute(tags(cell, 'img')[0] ?? '', 'src'),
      caption:
        cell
          .split(/<img\b[^>]*>/)[1]
          ?.match(/<p>([\s\S]*?)<\/p>/)?.[1]
          ?.trim() ?? '',
    }));
    expect(shown.map(({ image }) => image)).toEqual(
      SCREENSHOTS.map((name) => `${RELEASE_ASSETS}${name}`),
    );
    expect(shown.filter(({ caption }) => caption === '')).toEqual([]);
  });

  it('takes every image from the release or from shields.io, and gives each one alt text', () => {
    const release = new Set(
      [DIAGRAM.light, DIAGRAM.dark, ...SCREENSHOTS].map((name) => `${RELEASE_ASSETS}${name}`),
    );
    const html = [...tags(readme, 'img'), ...tags(readme, 'source')];
    const targets = [
      ...html.map((tag) => attribute(tag, 'src') ?? attribute(tag, 'srcset') ?? ''),
      ...markdownImages(readme).map(([, target]) => target),
    ];
    expect(targets.length).toBeGreaterThan(BADGES.length);
    expect(targets.filter((target) => !release.has(target) && !target.startsWith(BADGE))).toEqual(
      [],
    );
    const alts = [
      ...tags(readme, 'img').map((tag) => attribute(tag, 'alt') ?? ''),
      ...markdownImages(readme).map(([alt]) => alt),
    ];
    expect(alts.filter((alt) => alt.trim() === '')).toEqual([]);
  });

  it("credits the diagram's tool and logo sources, and names the logos as their owners' marks", () => {
    const license = section(readme, 'License');
    expect(links(license)).toContain('https://github.com/caru-ini/stack-diagram');
    expect(license).toMatch(/trademarks? of (?:its|their) owners?/);
  });

  it('has its sections in order, with Dogfood day allowed only straight after Evaluation', () => {
    const found = headings(readme);
    const expected = found.includes('Dogfood day')
      ? ORDER.flatMap((title) => (title === 'Evaluation' ? [title, 'Dogfood day'] : [title]))
      : ORDER;
    expect(found).toEqual(expected);
  });

  it('opens the judge guide with the labeled recorded replay on the hosted lab', () => {
    expect(links(section(readme, 'Try it'))[0]).toBe(LAB);
  });

  it('holds each evaluation marker exactly once', () => {
    expect(readme.split(EVALUATION_START)).toHaveLength(2);
    expect(readme.split(EVALUATION_END)).toHaveLength(2);
  });

  it('names no planning, decision, threat or review identifier and links nothing in docs/', () => {
    expect(
      INTERNAL_IDS.filter(([, pattern]) => pattern.test(readme)).map(([name]) => name),
    ).toEqual([]);
    expect(relativeLinks(readme).filter((target) => /^(\.\/)?docs\//.test(target))).toEqual([]);
  });

  it('shows no email address', () => {
    expect(readme.match(/[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi)).toBeNull();
  });

  // The lab's live batches and the seeded demo were cut from scope, so the README offers neither.
  it.each([/live mode/i, /sample inbox/i])('promises nothing matching %s', (pattern) => {
    expect(readme).not.toMatch(pattern);
  });

  it('links only files the repository tracks, apart from the latest release', () => {
    const tracked = trackedFiles();
    const relative = relativeLinks(readme).filter((target) => target !== LATEST_RELEASE);
    expect(relative.length).toBeGreaterThan(0);
    expect(relative.filter((target) => !tracked.has(posix.normalize(target)))).toEqual([]);
  });
});
