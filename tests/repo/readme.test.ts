import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  EVALUATION_END,
  EVALUATION_START,
} from '../../packages/router/scripts/evaluation-section.ts';

// The README a judge reads first: its sections in order, the judge guide's first link, the
// generated evaluation section's markers, and nothing internal, personal, broken or promised but
// never built.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const readme = readFileSync(`${ROOT}README.md`, 'utf8');

const LAB = 'https://ratchet-hybrid-ai.web.app/app/lab';
const LATEST_RELEASE = '../../releases/latest';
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
