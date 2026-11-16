import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { isSupportedNode } from '../../scripts/check-node.mjs';

const CHECK_NODE = fileURLToPath(new URL('../../scripts/check-node.mjs', import.meta.url));
const REFUSAL = 'Node 25.2.1 is not supported here. Run: mise x -- npm run verify\n';

// Tests run under the pinned Node only, so an unsupported one is faked: a preload replaces
// process.versions before the guard runs, which then sees Node 25.2.1.
const temp = mkdtempSync(join(tmpdir(), 'ratchet-check-node-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const fakeNode25 = join(temp, 'fake-node-25.mjs');
writeFileSync(
  fakeNode25,
  "Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '25.2.1' } });\n",
);
const linked = join(temp, 'linked-check-node.mjs');
symlinkSync(CHECK_NODE, linked);

function run(script: string, ...preload: string[]): SpawnSyncReturns<string> {
  const args = preload.flatMap((file) => ['--import', pathToFileURL(file).href]);
  return spawnSync(process.execPath, [...args, script], { encoding: 'utf8' });
}

describe('the Node version guard', () => {
  it.each(['24.22.3', '24.12.0'])('accepts Node %s', (version) => {
    expect(isSupportedNode(version)).toBe(true);
  });

  it.each(['24.11.1', '25.2.1', '22.12.0', '26.13.1'])('refuses Node %s', (version) => {
    expect(isSupportedNode(version)).toBe(false);
  });

  it('prints nothing and exits 0 under the pinned Node', () => {
    expect(run(CHECK_NODE)).toMatchObject({ status: 0, stdout: '', stderr: '' });
  });

  it('refuses an unsupported Node with the mise hint when run directly', () => {
    expect(run(CHECK_NODE, fakeNode25)).toMatchObject({ status: 1, stdout: '', stderr: REFUSAL });
  });

  // process.argv[1] keeps a symlinked path while import.meta.url resolves it, so a plain
  // comparison of the two would skip the guard, and pass, whenever the script is reached that way.
  it('refuses it too when the script is reached through a symlink', () => {
    expect(run(linked, fakeNode25)).toMatchObject({ status: 1, stdout: '', stderr: REFUSAL });
  });

  // This file imports isSupportedNode, so importing the guard must never run it.
  it('runs nothing when imported, even on an unsupported Node', () => {
    const importer = join(temp, 'import-check-node.mjs');
    writeFileSync(
      importer,
      `const guard = await import(${JSON.stringify(pathToFileURL(CHECK_NODE).href)});\nconsole.log(typeof guard.isSupportedNode);\n`,
    );
    expect(run(importer, fakeNode25)).toMatchObject({
      status: 0,
      stdout: 'function\n',
      stderr: '',
    });
  });
});
