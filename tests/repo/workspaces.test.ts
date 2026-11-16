import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// D-04: exactly the four ENV-02 workspaces. npm resolves each root "workspaces" glob to the folders
// under it that hold a package.json, and this resolves them the same way, with node:fs only.

const root = new URL('../../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const D04_WORKSPACES = ['apps/extension', 'apps/web', 'packages/bridge', 'packages/router'];

// Only the `<folder>/*` form is used here; any other glob form fails loudly instead of matching less.
function resolveWorkspaces(globs: readonly string[]): string[] {
  return globs
    .flatMap((glob) => {
      const folder = glob.match(/^([\w-]+)\/\*$/)?.[1];
      if (folder === undefined) throw new Error(`unsupported workspace glob: ${glob}`);
      return readdirSync(new URL(`${folder}/`, root), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${folder}/${entry.name}`)
        .filter((path) => existsSync(new URL(`${path}/package.json`, root)));
    })
    .sort();
}

describe('workspaces', () => {
  it('the root workspace globs resolve to exactly the four D-04 workspaces', () => {
    expect(resolveWorkspaces(readJson('package.json').workspaces)).toEqual(D04_WORKSPACES);
  });

  it('the committed lockfile links exactly the same four workspaces', () => {
    const lockPaths = Object.keys(readJson('package-lock.json').packages);
    const linked = lockPaths.filter((path) => path !== '' && !path.includes('node_modules/'));
    expect(linked.sort()).toEqual(D04_WORKSPACES);
  });
});
