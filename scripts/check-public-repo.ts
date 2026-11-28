import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { allLocalTokens } from './lib/appcheck-tokens.ts';

// The pre-push gate for the public repository: it checks exactly what pushing a ref publishes.

// Folders that hold internal material at any depth, as the .gitignore lines name them.
const INTERNAL_FOLDERS = new Set([
  '.planning',
  'docs',
  '.work',
  '.claude',
  '.recordings',
  '.gsd',
  '.impeccable',
  '.git-internal-backup',
  '.firebase',
]);

type PathRule = { rule: string; matches: (segments: readonly string[], name: string) => boolean };

const PATH_RULES: readonly PathRule[] = [
  {
    rule: 'internal-folder',
    matches: (segments) => segments.some((segment) => INTERNAL_FOLDERS.has(segment)),
  },
  { rule: 'agent-notes', matches: (_, name) => name === 'AGENTS.md' || name === 'CLAUDE.md' },
  {
    rule: 'design-record',
    matches: (segments) =>
      segments.length === 3 &&
      segments[0] === 'apps' &&
      segments[1] === 'web' &&
      (segments[2] === 'PRODUCT.md' || segments[2] === 'DESIGN.md'),
  },
  { rule: 'private-key', matches: (_, name) => /\.pem$/i.test(name) },
  {
    rule: 'env-file',
    matches: (_, name) => (name === '.env' || name.startsWith('.env.')) && name !== '.env.example',
  },
  {
    rule: 'local-secret',
    matches: (_, name) =>
      name.startsWith('local-secrets.') ||
      name.endsWith('.local.js') ||
      name.endsWith('.local.json'),
  },
  { rule: 'log-file', matches: (_, name) => name.endsWith('.log') },
  { rule: 'emulator-config', matches: (_, name) => name === 'firebase.lab-pack-check.json' },
  {
    rule: 'build-output',
    matches: (segments) =>
      segments.some((segment) => segment === 'dist' || segment.startsWith('dist-')),
  },
];

// The first rule a repository path breaks, or null when it may be published.
export function forbiddenPath(path: string): string | null {
  const segments = path.split('/');
  const name = segments.at(-1) ?? '';
  return PATH_RULES.find(({ matches }) => matches(segments, name))?.rule ?? null;
}

// Attribution to an AI tool in a commit message, in any case: a Co-Authored-By trailer line, the
// vendor's no-reply address, the "Generated with Claude" line (its link bracket included), or a
// link to a Claude session (code, chat or share).
const TRAILER_RULES: readonly { rule: string; pattern: RegExp }[] = [
  { rule: 'co-authored-by', pattern: /^[ \t]*co-authored-by[ \t]*:/im },
  { rule: 'anthropic-noreply', pattern: /noreply@anthropic\.com/i },
  { rule: 'generated-with-claude', pattern: /generated with\W*claude/i },
  { rule: 'claude-session-link', pattern: /claude\.ai\/(?:code|chat|share)\//i },
];

// The attribution rules a commit message breaks, in rule order.
export function trailerFindings(message: string): string[] {
  return TRAILER_RULES.filter(({ pattern }) => pattern.test(message)).map(({ rule }) => rule);
}

// A value the published objects must not hold, named by the rule it breaks.
export type Needle = { rule: string; value: string };

// The rules whose needles occur in the bytes, each once, in needle order. An empty needle never
// matches, so an unset value can't fail everything.
export function objectFindings(bytes: Uint8Array, needles: readonly Needle[]): string[] {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = needles.filter(({ value }) => value !== '' && buffer.includes(value));
  return [...new Set(found.map(({ rule }) => rule))];
}

type Finding = { rule: string; where: string };
type GitObject = { oid: string; type: string; bytes: Buffer };
type Listed = { oid: string; path: string };
type Needles = { all: readonly Needle[]; tokens: readonly Needle[] };

// Large enough for every object in this repository at once (about 40 MB today).
const MAX_BUFFER = 1024 ** 3;

function git(repo: string, args: readonly string[], input?: string): Buffer {
  const result = spawnSync('git', ['-C', repo, ...args], { input, maxBuffer: MAX_BUFFER });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.stderr?.toString('utf8').trim() ?? ''}`);
  }
  return result.stdout;
}

function nulSeparated(output: Buffer): string[] {
  return output
    .toString('utf8')
    .split('\0')
    .map((entry) => entry.replace(/^\n+/, ''))
    .filter((entry) => entry !== '');
}

// `git cat-file --batch` output: for each object, `<oid> <type> <size>\n`, its bytes, then `\n`.
function* batchObjects(output: Buffer): Generator<GitObject> {
  let at = 0;
  while (at < output.length) {
    const end = output.indexOf(0x0a, at);
    if (end === -1) throw new Error('git cat-file: truncated output');
    const [oid = '', type = '', size] = output.subarray(at, end).toString('utf8').split(' ');
    if (size === undefined) throw new Error(`git cat-file: ${oid} ${type}`);
    const start = end + 1;
    yield { oid, type, bytes: output.subarray(start, start + Number(size)) };
    at = start + Number(size) + 1;
  }
}

function readObjects(repo: string, oids: readonly string[]): GitObject[] {
  if (oids.length === 0) return [];
  return [...batchObjects(git(repo, ['cat-file', '--batch'], `${oids.join('\n')}\n`))];
}

// A commit's message: everything below its header, which ends at the first blank line.
function messageOf(commit: Buffer): Buffer {
  const end = commit.indexOf('\n\n');
  return end === -1 ? Buffer.alloc(0) : commit.subarray(end + 2);
}

// A known token counts anywhere, file names in trees included; the git email and the home path
// count in files and commit messages. A commit's header is not scanned: its author and committer
// lines name the git identity in every commit, which the identity count reports instead.
function findingsOf(object: GitObject, needles: Needles): string[] {
  if (object.type === 'tree') return objectFindings(object.bytes, needles.tokens);
  if (object.type !== 'commit') return objectFindings(object.bytes, needles.all);
  const message = messageOf(object.bytes);
  return [...objectFindings(message, needles.all), ...trailerFindings(message.toString('utf8'))];
}

// Every path the ref's tree holds, and every path its history ever added: the push publishes the
// history too. Renames count as additions, so a path that arrived by a rename is listed.
function publishedPaths(repo: string, ref: string): Set<string> {
  const tree = git(repo, ['ls-tree', '-r', '-z', '--full-tree', '--name-only', ref]);
  const added = git(repo, [
    'log',
    ref,
    '--diff-filter=A',
    '--no-renames',
    '-m',
    '--name-only',
    '--format=',
    '-z',
  ]);
  return new Set([...nulSeparated(tree), ...nulSeparated(added)]);
}

// The objects the ref reaches, from `git rev-list --objects -z`: each ID, then `path=<path>` for a
// tree or a blob.
function reachableObjects(repo: string, ref: string): Listed[] {
  const listed: Listed[] = [];
  for (const entry of nulSeparated(git(repo, ['rev-list', '--objects', '-z', ref]))) {
    const last = listed.at(-1);
    if (entry.startsWith('path=') && last !== undefined) last.path = entry.slice('path='.length);
    else listed.push({ oid: entry, path: '' });
  }
  return listed;
}

// What the objects must not hold: this machine's App Check debug tokens, the git user's email when
// one is set, and the home folder's path.
function loadNeedles(repo: string): Needles | 'unreadable' {
  const { tokens, unreadable } = allLocalTokens();
  if (unreadable > 0) return 'unreadable';
  const tokenNeedles = [...tokens].map((value) => ({ rule: 'known-token', value }));
  const email = spawnSync('git', ['-C', repo, 'config', 'user.email'], { encoding: 'utf8' });
  const address = email.status === 0 ? email.stdout.trim() : '';
  return {
    tokens: tokenNeedles,
    all: [
      ...tokenNeedles,
      ...(address === '' ? [] : [{ rule: 'git-email', value: address }]),
      { rule: 'home-path', value: homedir() },
    ],
  };
}

// A place as printed, with every needle's value redacted, so no line shows what matched.
function shown(text: string, needles: readonly Needle[]): string {
  return needles.reduce(
    (out, { value }) => (value === '' ? out : out.replaceAll(value, '<redacted>')),
    text,
  );
}

type Options = { repo: string; ref: string };

function parseArgs(args: readonly string[]): Options {
  const options: Options = { repo: '.', ref: 'master' };
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if (value === undefined || (flag !== '--repo' && flag !== '--ref')) {
      throw new Error('usage: node scripts/check-public-repo.ts [--repo <dir>] [--ref <ref>]');
    }
    if (flag === '--repo') options.repo = value;
    else options.ref = value;
  }
  return options;
}

// The path rules over every published path; a listing with none fails, so the gate can't pass
// vacuously.
function pathFindings(paths: ReadonlySet<string>, ref: string): Finding[] {
  const findings: Finding[] = paths.size === 0 ? [{ rule: 'empty-listing', where: ref }] : [];
  for (const path of paths) {
    const rule = forbiddenPath(path);
    if (rule !== null) findings.push({ rule, where: path });
  }
  return findings;
}

// The needle and trailer rules over every object the ref reaches, each placed by its kind and its
// path, or its short ID when it has none.
function reachableFindings(
  repo: string,
  reachable: readonly Listed[],
  needles: Needles,
): Finding[] {
  const pathOf = new Map(reachable.map(({ oid, path }) => [oid, path]));
  return readObjects(repo, [...pathOf.keys()]).flatMap((object) => {
    const where = `${object.type} ${pathOf.get(object.oid) || object.oid.slice(0, 12)}`;
    return findingsOf(object, needles).map((rule) => ({ rule, where }));
  });
}

function check({ repo, ref }: Options): number {
  const needles = loadNeedles(repo);
  if (needles === 'unreadable') {
    console.error('FAIL configstore unreadable');
    return 1;
  }
  const paths = publishedPaths(repo, ref);
  const reachable = reachableObjects(repo, ref);
  const findings = [...pathFindings(paths, ref), ...reachableFindings(repo, reachable, needles)];
  const unreached = unreachedObjects(repo, new Set(reachable.map(({ oid }) => oid)));
  const ignored = readObjects(repo, unreached).filter(
    (object) => findingsOf(object, needles).length > 0,
  ).length;
  const email = needles.all.some(({ rule }) => rule === 'git-email');
  console.log(
    `INFO check-public-repo: ${needles.tokens.length} known local tokens, ${email ? 'the git email' : 'no git email set'} and the home path`,
  );
  console.log(
    `INFO check-public-repo: ${ignored} of the ${unreached.length} objects ${ref} does not reach would match; ignored, since pushing ${ref} cannot publish them`,
  );
  const { identities, noreply } = identityCounts(repo, ref);
  console.log(
    `INFO check-public-repo: ${identities} distinct author and committer identities in ${ref}'s history, ${noreply} of them GitHub no-reply addresses`,
  );
  for (const { rule, where } of findings) {
    console.error(`FAIL ${rule} ${shown(where, needles.all)}`);
  }
  if (findings.length > 0) return 1;
  console.log(
    `PASS check-public-repo: ${paths.size} paths, ${reachable.length} objects (${ignored} unreachable matches ignored)`,
  );
  return 0;
}

// Every object in the store that the ref doesn't reach: reflog-only commits, dangling blobs. Only
// read, never expired or pruned.
function unreachedObjects(repo: string, reachable: ReadonlySet<string>): string[] {
  const all = git(repo, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']);
  return all
    .toString('utf8')
    .split('\n')
    .filter((oid) => oid !== '' && !reachable.has(oid));
}

// Distinct name-and-address pairs among the ref's authors and committers, counted, never printed.
function identityCounts(repo: string, ref: string): { identities: number; noreply: number } {
  const log = git(repo, ['log', ref, '--format=%an%x00%ae%n%cn%x00%ce']).toString('utf8');
  const identities = new Set(log.split('\n').filter((line) => line !== ''));
  const noreply = [...identities].filter((identity) =>
    /@users\.noreply\.github\.com$/i.test(identity),
  ).length;
  return { identities: identities.size, noreply };
}

function main(args: readonly string[]): number {
  try {
    return check(parseArgs(args));
  } catch (error) {
    console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
