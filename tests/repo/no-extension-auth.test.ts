// Google sign-in runs in a normal tab only (Phase 1 D-19; 04-CONTEXT D-02, D-04; T-04-10): the side
// panel opens a tab and picks the session up from the shared IndexedDB. Neither the web app nor the
// extension may reach for Chrome's own identity API or Firebase's web-extension Auth build, and the
// extension never asks for the "identity" permission. A text fence over every source file of both,
// comments included, so not even a note names either.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SOURCES = ['apps/web/src', 'apps/extension/src'];
const EXTENSION_FILES = [
  'apps/extension/panel.html',
  'apps/extension/vite.config.ts',
  'apps/extension/public/manifest.json',
];
const TEXT = /\.(?:ts|tsx|js|mjs|html|json|css)$/;
const FORBIDDEN = [/chrome\.identity\b/, /firebase\/auth\/web-extension/];

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return TEXT.test(entry.name) ? [path] : [];
  });
}

const ALL = [...SOURCES.flatMap(files), ...EXTENSION_FILES];

describe('no extension Auth (D-19, T-04-10)', () => {
  it('reads every source file of the web app and the extension', () => {
    expect(ALL.length).toBeGreaterThan(100);
    expect(ALL).toContain('apps/web/src/team/firebase-backend.ts');
    expect(ALL).toContain('apps/extension/src/panel.ts');
  });

  it('no file names chrome.identity or the web-extension Auth entry point', () => {
    const found = ALL.flatMap((path) => {
      const text = readFileSync(join(ROOT, path), 'utf8');
      return FORBIDDEN.filter((pattern) => pattern.test(text)).map(
        (pattern) => `${relative('.', path)}: ${pattern.source}`,
      );
    });
    expect(found).toEqual([]);
  });

  it('the extension asks for no identity permission', () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'apps/extension/public/manifest.json'), 'utf8'),
    ) as { permissions?: string[]; optional_permissions?: string[] };
    expect([
      ...(manifest.permissions ?? []),
      ...(manifest.optional_permissions ?? []),
    ]).not.toContain('identity');
  });
});
