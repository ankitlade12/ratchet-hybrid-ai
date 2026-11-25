import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyEnforcement } from '../../scripts/check-firestore-enforcement.ts';
import { versionFrom, versionLine } from '../../scripts/remoteconfig-version.ts';

// The two filtered cloud checks of plan 04-06 (D-21, D-33, T-04-21). Neither may print anything the
// cloud sends back beyond a version number, a fixed word and a status: the Remote Config list names
// the publishing user's email, and an enforcement reply can name the project or the account.
const VERSION_SCRIPT = fileURLToPath(
  new URL('../../scripts/remoteconfig-version.ts', import.meta.url),
);

// What `firebase remoteconfig:versions:list --limit 1 --json` returns: the newest version, with the
// publishing user's email beside its number.
const LISTED = {
  status: 'success',
  result: {
    versions: [
      {
        versionNumber: '17',
        updateTime: '2026-11-22T21:04:05.000Z',
        updateUser: { name: 'A Publisher', email: 'publisher@example.test', imageUrl: 'https://x' },
        updateOrigin: 'CONSOLE',
        updateType: 'INCREMENTAL_UPDATE',
      },
      { versionNumber: '16', updateUser: { email: 'older@example.test' } },
    ],
  },
};

describe('versionFrom (D-33, T-04-21)', () => {
  it('returns the newest version’s number alone from a payload that carries an email', () => {
    expect(versionFrom(LISTED)).toBe(17);
    expect(versionLine(LISTED)).toBe('version 17');
    expect(versionLine(LISTED)).not.toContain('@');
  });

  it('reads the API’s own body too, and a number written as a number', () => {
    expect(versionFrom({ versions: [{ versionNumber: '3' }] })).toBe(3);
    expect(versionFrom({ versions: [{ versionNumber: 4 }] })).toBe(4);
  });

  it.each([
    ['no versions', { status: 'success', result: { versions: [] } }],
    ['no result', { status: 'success' }],
    ['an error body', { status: 'error', error: 'Failed for publisher@example.test' }],
    ['a number with letters', { versions: [{ versionNumber: '12a' }] }],
    ['zero', { versions: [{ versionNumber: '0' }] }],
    ['a list that is not a list', { versions: { versionNumber: '5' } }],
    ['null', null],
    ['a string', 'version 5'],
  ])('refuses %s, with a fixed message that names nothing', (_name, payload) => {
    let message = '';
    try {
      versionFrom(payload);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe('could not read the Remote Config version number');
  });
});

describe('scripts/remoteconfig-version.ts, run against a stand-in for the CLI', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  // An executable that prints `stdout` and `stderr` and exits with `status`, as the CLI would.
  function standIn(stdout: string, stderr: string, status: number): string {
    const dir = mkdtempSync(join(tmpdir(), 'ratchet-rc-version-'));
    dirs.push(dir);
    const file = join(dir, 'firebase');
    writeFileSync(
      file,
      `#!/bin/sh\nprintf '%s' '${stdout.replaceAll("'", "'\\''")}'\nprintf '%s' '${stderr.replaceAll("'", "'\\''")}' >&2\nexit ${status}\n`,
    );
    chmodSync(file, 0o755);
    return file;
  }

  function run(binary: string) {
    return spawnSync(process.execPath, [VERSION_SCRIPT, '--firebase', binary], {
      encoding: 'utf8',
    });
  }

  it('prints "version <n>" and nothing else, with no "@" on either stream', () => {
    const result = run(standIn(JSON.stringify(LISTED), 'Update User: publisher@example.test\n', 0));
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('version 17\n');
    expect(result.stderr).toBe('');
    expect(`${result.stdout}${result.stderr}`).not.toContain('@');
  });

  it('fails with one fixed sentence when the CLI fails, never echoing what it printed', () => {
    const result = run(
      standIn('{"status":"error","error":"publisher@example.test"}', 'publisher@example.test', 1),
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('could not read the Remote Config version number\n');
    expect(`${result.stdout}${result.stderr}`).not.toContain('@');
  });

  it('fails the same way when the CLI succeeds with output that is not a version list', () => {
    const result = run(standIn('Update User publisher@example.test', '', 0));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('could not read the Remote Config version number\n');
  });
});

describe('classifyEnforcement (D-21, T-04-24)', () => {
  it('maps 404 to not enforced: the read reached the rules and found no document', () => {
    expect(
      classifyEnforcement(
        404,
        'Document "projects/p/databases/(default)/documents/users/u" not found.',
      ),
    ).toBe('not enforced');
    expect(classifyEnforcement(404, '')).toBe('not enforced');
  });

  it.each([
    [403, 'Firebase App Check token is invalid.'],
    [401, 'Firebase App Check token is invalid.'],
  ])('maps a refusal that names App Check, status %i %j, to enforced', (status, message) => {
    expect(classifyEnforcement(status, message)).toBe('enforced');
  });

  // Review A WR-07: a rules refusal reads like this too (the rules not deployed, a project that
  // denies by default, a changed users/{u} rule), so a bare refusal is App Check's only when the
  // same read with a valid App Check token reaches the rules and finds no document.
  it.each([
    [403, 'Missing or insufficient permissions.'],
    [403, ''],
    [401, ''],
  ])(
    'maps a bare refusal, status %i %j, to enforced only when the read with an App Check token finds no document',
    (status, message) => {
      expect(classifyEnforcement(status, message)).toBe('unknown');
      expect(classifyEnforcement(status, message, 404)).toBe('enforced');
      for (const withToken of [403, 401, 200, 500, 0]) {
        expect(classifyEnforcement(status, message, withToken)).toBe('unknown');
      }
    },
  );

  it.each([
    [200, ''],
    [400, 'Request contains an invalid argument.'],
    [429, 'Quota exceeded.'],
    [500, 'Internal error.'],
    [0, ''],
    [403, 'Requests from referer <empty> are blocked.'],
    [403, 'The provided API key is invalid.'],
    [401, 'Request had invalid authentication credentials.'],
  ])(
    'maps anything else, status %i %j, to unknown, whatever the read with a token gets',
    (status, message) => {
      expect(classifyEnforcement(status, message)).toBe('unknown');
      expect(classifyEnforcement(status, message, 404)).toBe('unknown');
    },
  );
});
