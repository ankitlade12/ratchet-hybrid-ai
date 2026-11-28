import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { forbiddenPath, objectFindings, trailerFindings } from '../../scripts/check-public-repo.ts';

// The pre-push gate's rules. Every value that stands for a secret, an address or a home folder is
// built at run time, so this file holds none of its own. The CLI runs on throwaway repositories
// under the temporary folder, with HOME pointed at a temporary home and a minimal environment, so
// neither it nor git reads this machine's configstore, git config or hooks.

const GATE = fileURLToPath(new URL('../../scripts/check-public-repo.ts', import.meta.url));
const ANTHROPIC_NOREPLY = ['noreply', 'anthropic.com'].join('@');
const FAKE_ADDRESS = ['someone', 'example.test'].join('@');
const FAKE_HOME = ['', 'Users', 'someone'].join('/');

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-public-repo-'));
  temps.push(dir);
  return dir;
}

function envFor(home: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: home, LANG: 'en_US.UTF-8', GIT_CONFIG_NOSYSTEM: '1' };
}

function git(repo: string, home: string, ...args: string[]): string {
  const result = spawnSync('git', ['-C', repo, ...args], { env: envFor(home), encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  return result.stdout;
}

// A throwaway repository on master, every commit under a fake identity.
function newRepo(home: string): string {
  const repo = tempDir();
  git(repo, home, 'init', '-q', '-b', 'master');
  git(repo, home, 'config', 'user.name', 'Test Author');
  git(repo, home, 'config', 'user.email', FAKE_ADDRESS);
  git(repo, home, 'config', 'commit.gpgsign', 'false');
  return repo;
}

// Writes the files, stages every change and commits it with one -m per paragraph.
function commit(repo: string, home: string, files: Record<string, string>, ...message: string[]) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), content);
  }
  git(repo, home, 'add', '-A');
  git(repo, home, 'commit', '-q', '--allow-empty', ...message.flatMap((part) => ['-m', part]));
}

function runGate(repo: string, home: string): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [GATE, '--repo', repo], {
    env: envFor(home),
    encoding: 'utf8',
  });
}

describe('forbiddenPath', () => {
  it.each([
    ['.planning/STATE.md', 'internal-folder'],
    ['docs/hackathon/FIREBASE-SETUP.md', 'internal-folder'],
    ['apps/web/docs/notes.md', 'internal-folder'],
    ['.work/dataset/generated.jsonl', 'internal-folder'],
    ['.claude/settings.json', 'internal-folder'],
    ['.recordings/night/run.json', 'internal-folder'],
    ['.gsd/state.json', 'internal-folder'],
    ['.impeccable/live.json', 'internal-folder'],
    ['.git-internal-backup/HEAD', 'internal-folder'],
    ['.firebase/hosting.cache', 'internal-folder'],
    ['AGENTS.md', 'agent-notes'],
    ['apps/web/CLAUDE.md', 'agent-notes'],
    ['apps/web/PRODUCT.md', 'design-record'],
    ['apps/web/DESIGN.md', 'design-record'],
    ['extension-key.pem', 'private-key'],
    ['apps/extension/KEY.PEM', 'private-key'],
    ['.env', 'env-file'],
    ['apps/web/.env.local', 'env-file'],
    ['.env.production', 'env-file'],
    ['local-secrets.js', 'local-secret'],
    ['apps/web/local-secrets.json', 'local-secret'],
    ['apps/web/config.local.js', 'local-secret'],
    ['firebase.local.json', 'local-secret'],
    ['firebase-debug.log', 'log-file'],
    ['apps/web/vite.log', 'log-file'],
    ['firebase.lab-pack-check.json', 'emulator-config'],
    ['apps/web/dist/index.html', 'build-output'],
    ['apps/web/dist-06-02/lab-pack/manifest.json', 'build-output'],
    ['apps/web/dist-test-4101/sw.js', 'build-output'],
  ])('flags %s as %s', (path, rule) => {
    expect(forbiddenPath(path)).toBe(rule);
  });

  // Near misses: the example env file, names that only look like a rule's, and the same file
  // names outside the folder a rule names.
  it.each([
    '.env.example',
    'apps/web/.env.example',
    'docs.md',
    'apps/web/src/docs-link.ts',
    'docs-site/index.md',
    'apps/web/src/planning/plan.ts',
    'scripts/agents.ts',
    'packages/router/DESIGN.md',
    'apps/web/src/PRODUCT.md',
    'scripts/check-pem.ts',
    'apps/web/src/env.ts',
    'scripts/vite.local.ts',
    'apps/web/src/local-secrets-note.md',
    'scripts/backlog.ts',
    'apps/web/src/changelog.md',
    'firebase.json',
    'packages/router/src/dist.ts',
    'scripts/distance.ts',
    'README.md',
    'LICENSE',
    'apps/web/public/datasets/DATASET.md',
  ])('lets %s through', (path) => {
    expect(forbiddenPath(path)).toBeNull();
  });
});

describe('trailerFindings', () => {
  it.each([
    ['Co-Authored-By: A Person', ['co-authored-by']],
    ['co-authored-by: a person', ['co-authored-by']],
    ['CO-AUTHORED-BY: A PERSON', ['co-authored-by']],
    [`Reach us at <${ANTHROPIC_NOREPLY}>`, ['anthropic-noreply']],
    [`Reach us at <${ANTHROPIC_NOREPLY.toUpperCase()}>`, ['anthropic-noreply']],
    ['🤖 Generated with [Claude Code](https://claude.com/claude-code)', ['generated-with-claude']],
    ['generated with claude', ['generated-with-claude']],
    ['GENERATED WITH CLAUDE', ['generated-with-claude']],
    ['Session: https://claude.ai/code/session_01AbCdEf', ['claude-session-link']],
    ['https://claude.ai/chat/0b1c2d3e-aaaa-bbbb-cccc-111122223333', ['claude-session-link']],
    [
      'see claude.ai/share/0b1c2d3e-aaaa-bbbb-cccc-111122223333 for the thread',
      ['claude-session-link'],
    ],
    ['HTTPS://CLAUDE.AI/CODE/SESSION_01ABCDEF', ['claude-session-link']],
  ])('finds %s', (trailer, rules) => {
    expect(trailerFindings(`fix: a change\n\nWhy it changed.\n\n${trailer}\n`)).toEqual(rules);
  });

  it('names every form in one attribution block', () => {
    const block = `🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\nCo-Authored-By: Claude <${ANTHROPIC_NOREPLY}>\n\nhttps://claude.ai/code/session_01AbCdEf`;
    expect(trailerFindings(`feat: a change\n\n${block}\n`)).toEqual([
      'co-authored-by',
      'anthropic-noreply',
      'generated-with-claude',
      'claude-session-link',
    ]);
  });

  // A trailer is a line of its own; a sentence that mentions one is not a trailer.
  it.each([
    'fix(04): a stalled cloud draft is sent once more before it is called unavailable',
    'docs: the release notes say that no co-authored-by line is added',
    'chore: generated with care from the recordings',
    `chore: the reply address is noreply at the vendor's domain`,
    'docs: the Claude Code docs live at https://code.claude.com/docs',
    'docs: sign in at https://claude.ai/login, then open the code tab',
    'chore: a claude.ai/codex-style name is not a session link',
  ])('passes %s', (message) => {
    expect(trailerFindings(message)).toEqual([]);
  });
});

describe('objectFindings', () => {
  const token = randomUUID();
  const needles = [
    { rule: 'known-token', value: token },
    { rule: 'known-token', value: randomUUID() },
    { rule: 'git-email', value: FAKE_ADDRESS },
    { rule: 'home-path', value: FAKE_HOME },
  ];

  it.each([
    [`self.TOKEN = '${token}';`, ['known-token']],
    [`Questions go to ${FAKE_ADDRESS}.`, ['git-email']],
    [`cd ${FAKE_HOME}/project`, ['home-path']],
    [`${FAKE_HOME} ${FAKE_ADDRESS} ${token}`, ['known-token', 'git-email', 'home-path']],
  ])('finds the needles in %s', (text, rules) => {
    expect(objectFindings(Buffer.from(text), needles)).toEqual(rules);
  });

  it('finds a needle in binary bytes, as in a tree entry named after it', () => {
    const entry = Buffer.concat([Buffer.from(`100644 ${token}.json\0`), Buffer.alloc(20, 0xab)]);
    expect(objectFindings(entry, needles)).toEqual(['known-token']);
  });

  it('passes bytes that hold no needle, and never matches an empty needle', () => {
    expect(objectFindings(Buffer.from('export const answer = 42;\n'), needles)).toEqual([]);
    expect(objectFindings(Buffer.from('anything'), [{ rule: 'git-email', value: '' }])).toEqual([]);
  });
});

describe('check-public-repo on a throwaway repository', () => {
  it('fails an attribution trailer in a commit master reaches, and prints no PASS', () => {
    const home = tempDir();
    const repo = newRepo(home);
    commit(repo, home, { 'README.md': '# Demo\n' }, 'docs: a readme');
    commit(repo, home, {}, 'chore: an aside', 'Co-Authored-By: A Person');

    const result = runGate(repo, home);
    expect(result.stderr).toMatch(/^FAIL co-authored-by commit [0-9a-f]{7,}$/m);
    expect(result.stdout).not.toContain('PASS');
    expect(result.status).toBe(1);
  });

  it('fails a Claude session link in a commit master reaches', () => {
    const home = tempDir();
    const repo = newRepo(home);
    commit(repo, home, { 'README.md': '# Demo\n' }, 'docs: a readme');
    commit(repo, home, {}, 'chore: an aside', 'Session: https://claude.ai/code/session_01AbCdEf');

    const result = runGate(repo, home);
    expect(result.stderr).toMatch(/^FAIL claude-session-link commit [0-9a-f]{7,}$/m);
    expect(result.stdout).not.toContain('PASS');
    expect(result.status).toBe(1);
  });

  // No push of master can publish an object master doesn't reach, so it is counted, never failed.
  // Commit headers aren't scanned: every commit here names the fake address as its author.
  it('passes when only the reflog holds the trailer commit, and counts it apart', () => {
    const home = tempDir();
    const repo = newRepo(home);
    commit(repo, home, { 'README.md': '# Demo\n' }, 'docs: a readme');
    commit(repo, home, {}, 'chore: an aside', 'Co-Authored-By: A Person');
    git(repo, home, 'reset', '-q', '--hard', 'HEAD~1');

    const result = runGate(repo, home);
    expect(result.stdout.split('\n')).toEqual(
      expect.arrayContaining([
        'INFO check-public-repo: 1 of the 1 objects master does not reach would match; ignored, since pushing master cannot publish them',
        "INFO check-public-repo: 1 distinct author and committer identities in master's history, 0 of them GitHub no-reply addresses",
        'PASS check-public-repo: 1 paths, 3 objects (1 unreachable matches ignored)',
      ]),
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  // The push publishes the history, so a deleted file is still published, and a path that arrived
  // by a rename counts as added there.
  it('fails a path master once held, even one deleted since or one a rename brought in', () => {
    const home = tempDir();
    const repo = newRepo(home);
    commit(repo, home, { 'README.md': '# Demo\n', 'docs/notes.md': 'internal\n' }, 'docs: notes');
    git(repo, home, 'rm', '-q', 'docs/notes.md');
    commit(repo, home, { 'memo.md': 'a memo\n' }, 'chore: drop the notes');
    git(repo, home, 'mv', 'memo.md', 'AGENTS.md');
    commit(repo, home, {}, 'chore: rename the memo');
    git(repo, home, 'rm', '-q', 'AGENTS.md');
    commit(repo, home, {}, 'chore: drop the memo');

    const result = runGate(repo, home);
    expect(result.stderr.split('\n')).toEqual(
      expect.arrayContaining(['FAIL internal-folder docs/notes.md', 'FAIL agent-notes AGENTS.md']),
    );
    expect(result.status).toBe(1);
  });

  it('fails a known token, the git email or the home path in what master reaches, and never prints one', () => {
    const home = tempDir();
    const token = randomUUID();
    mkdirSync(join(home, '.config/configstore'), { recursive: true });
    writeFileSync(
      join(home, '.config/configstore/firebase-appcheck.json'),
      JSON.stringify({ tokens: { '1:2:web:3': token } }),
    );
    const repo = newRepo(home);
    commit(
      repo,
      home,
      {
        'README.md': '# Demo\n',
        'contact.txt': `Write to ${FAKE_ADDRESS}\n`,
        'paths.txt': `Built in ${home}/build\n`,
        [`keys/${token}.txt`]: `${token}\n`,
      },
      'chore: the demo files',
      `Built in ${home}`,
    );

    const result = runGate(repo, home);
    const failures = result.stderr.split('\n').filter((line) => line !== '');
    expect(failures).toEqual(
      expect.arrayContaining([
        'FAIL git-email blob contact.txt',
        'FAIL home-path blob paths.txt',
        'FAIL known-token blob keys/<redacted>.txt',
        expect.stringMatching(/^FAIL known-token tree [0-9a-f]{12}$|^FAIL known-token tree keys$/),
        expect.stringMatching(/^FAIL home-path commit [0-9a-f]{12}$/),
      ]),
    );
    for (const value of [token, FAKE_ADDRESS, home]) {
      expect(result.stdout + result.stderr).not.toContain(value);
    }
    expect(result.status).toBe(1);
  });

  // A gate must never pass vacuously: an empty tree, or a ref that isn't there, lists nothing.
  it.each([
    ['an empty tree', 'master', 'FAIL empty-listing master'],
    ['a missing ref', 'main', 'FAIL git ls-tree failed'],
  ])('fails %s', (_, ref, failure) => {
    const home = tempDir();
    const repo = newRepo(home);
    commit(repo, home, {}, 'chore: nothing yet');

    const result = spawnSync(process.execPath, [GATE, '--repo', repo, '--ref', ref], {
      env: envFor(home),
      encoding: 'utf8',
    });
    expect(result.stderr).toContain(failure);
    expect(result.stdout).not.toContain('PASS');
    expect(result.status).toBe(1);
  });

  it('fails when the configstore holding the local tokens cannot be read', () => {
    const home = tempDir();
    mkdirSync(join(home, '.config/configstore'), { recursive: true });
    writeFileSync(join(home, '.config/configstore/firebase-appcheck.json'), '{ not json');
    const repo = newRepo(home);
    commit(repo, home, { 'README.md': '# Demo\n' }, 'docs: a readme');

    const result = runGate(repo, home);
    expect(result.stderr).toContain('FAIL configstore unreadable');
    expect(result.status).toBe(1);
  });
});
