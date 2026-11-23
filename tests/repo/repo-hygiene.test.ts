import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The public repo holds code, the README, the license and evaluation results only (T-01-36), and
// the extension's private key never leaves this machine (T-01-37, D-14). The .gitignore lines keep
// a new file out, but ignore rules stop applying once a file is tracked, so the tracked files are
// checked too. Git is only read here, never written.

const root = new URL('../../', import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, root), 'utf8');
const git = (...args: string[]) =>
  spawnSync('git', args, { cwd: fileURLToPath(root), encoding: 'utf8' });

// A new file in each place the ignore lines must cover: planning notes, an internal doc in a
// subfolder, a key at the root or beside the extension manifest, and the agent memory a coding tool
// writes at the root (code review B WR-16).
const NEW_FILES = [
  '.planning/STATE.md',
  'docs/hackathon/FIREBASE-SETUP.md',
  'extension-key.pem',
  'apps/extension/extension-key.pem',
  'AGENTS.md',
];

// A tracked path those lines would have ignored: a .planning or docs folder at any depth (a
// .gitignore line without a leading slash matches at any depth), a .pem file in any case, or an
// AGENTS.md.
function internalOrKey(path: string): boolean {
  return (
    path.split('/').some((segment) => segment === '.planning' || segment === 'docs') ||
    /\.pem$/i.test(path) ||
    path.split('/').at(-1) === 'AGENTS.md'
  );
}

describe('internal material and keys stay out of git', () => {
  it('.gitignore lists .planning/, docs/, *.pem and AGENTS.md', () => {
    expect(readText('.gitignore').split(/\r?\n/)).toEqual(
      expect.arrayContaining(['.planning/', 'docs/', '*.pem', 'AGENTS.md']),
    );
  });

  // --verbose prints `<file>:<line>:<pattern>\t<path>` for the rule that decided, so a rule from a
  // global excludes file, which a clone on another machine would not have, does not count. It also
  // prints a `!` rule that un-ignores the path, and still exits 0, so the pattern is checked too.
  it.each(NEW_FILES)('git ignores a new %s through the repo .gitignore', (path) => {
    const { stdout } = git('check-ignore', '--no-index', '--verbose', path);
    const [, source, pattern = ''] = stdout.match(/^(.*?):\d+:(.*)\t/) ?? [];
    expect({ source, negated: pattern.startsWith('!') }).toEqual({
      source: '.gitignore',
      negated: false,
    });
  });

  it('git tracks nothing under .planning/ or docs/ and no .pem file', () => {
    const { status, stdout } = git('ls-files', '-z');
    const tracked = stdout.split('\0').filter((path) => path !== '');
    expect(status).toBe(0);
    // The listing is this repo's, not an empty one from the wrong folder.
    expect(tracked).toContain('package.json');
    expect(tracked.filter(internalOrKey)).toEqual([]);
  });
});
