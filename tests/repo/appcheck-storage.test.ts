import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// T-01-30 (D-15 check 3): app code never opens, lists or reads the App Check SDK's own IndexedDB
// database. On a profile that lacks it, opening it creates an empty one and breaks the SDK's
// upgrade, so token reuse is measured from getToken alone. The two names are written as one
// alternation: this file holds neither of them and cannot match itself wherever it moves.
const SDK_DATABASE_OR_STORE = /firebase-app-check-(?:database|store)/;
const IMPORTS_APP_CHECK = /from ['"]firebase\/app-check['"]/;

const root = fileURLToPath(new URL('../../', import.meta.url));
const textOf = (path: string) => readFileSync(join(root, path), 'utf8');

// Every file under apps/web/src, whatever its extension, as a repo-relative path.
const webSources = readdirSync(join(root, 'apps/web/src'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(root, join(entry.parentPath, entry.name)))
  .sort();

describe("the App Check SDK's own storage", () => {
  // If the app's App Check code moved out of apps/web/src, the scan below would pass without
  // covering it. Test files don't count: a test can import App Check types from anywhere.
  it('the scan covers the app code that uses App Check', () => {
    const appCode = webSources.filter((path) => !path.includes('.test.'));
    expect(appCode.filter((path) => IMPORTS_APP_CHECK.test(textOf(path)))).not.toEqual([]);
  });

  it('no file under apps/web/src names the SDK database or its store', () => {
    expect(webSources.filter((path) => SDK_DATABASE_OR_STORE.test(textOf(path)))).toEqual([]);
  });
});
