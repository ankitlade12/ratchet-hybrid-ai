import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  HOSTED_MATCH_PATTERN,
  HOSTED_ORIGIN,
} from '../../packages/bridge/src/origins.ts';

// The extension ID lives in three files that cannot import each other: the bridge's EXTENSION_ID,
// the manifest key it is derived from, and the Hosting CSP that lets the side panel frame the app.
// Changing it costs a new Load unpacked, so these cases keep all three on one ID.

const root = new URL('../../', import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, root), 'utf8');

type Manifest = {
  key: string;
  permissions: string[];
  host_permissions: string[];
  icons?: Record<string, string>;
  action?: { default_title?: string; default_icon?: Record<string, string> };
};
type HeaderRule = { source: string; headers: { key: string; value: string }[] };

const manifest: Manifest = JSON.parse(readText('apps/extension/public/manifest.json'));
const headerRules: HeaderRule[] = JSON.parse(readText('firebase.json')).hosting.headers;
const panel = readText('apps/extension/panel.html');

// Chrome's ID for a public key: the first 32 hex characters of the SHA-256 of the DER key, with
// 0-f mapped to a-p.
function idFromKey(key: string): string {
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
}

function cspFor(source: string): string | undefined {
  return headerRules
    .find((rule) => rule.source === source)
    ?.headers.find((header) => header.key === 'Content-Security-Policy')?.value;
}

function iframeAttribute(name: string): string {
  const tag = panel.match(/<iframe\b[^>]*>/)?.[0] ?? '';
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? '';
}

describe('pinned extension ID', () => {
  it('the manifest key derives EXTENSION_ID', () => {
    expect(idFromKey(manifest.key)).toBe(EXTENSION_ID);
  });

  it('EXTENSION_ORIGIN is chrome-extension:// plus that ID', () => {
    expect(EXTENSION_ORIGIN).toBe(`chrome-extension://${EXTENSION_ID}`);
  });

  it('the Hosting CSP on ** lets only the app itself and that extension frame the app', () => {
    expect(cspFor('**')).toBe(`frame-ancestors 'self' chrome-extension://${EXTENSION_ID}`);
  });

  it('the private key cannot be committed: .gitignore ignores *.pem', () => {
    expect(readText('.gitignore').split(/\r?\n/)).toContain('*.pem');
  });
});

describe('extension manifest and panel', () => {
  it('host_permissions is exactly the hosted app', () => {
    expect(manifest.host_permissions).toEqual([HOSTED_MATCH_PATTERN]);
  });

  it('permissions are exactly the five the shell uses', () => {
    expect(manifest.permissions).toEqual([
      'sidePanel',
      'contextMenus',
      'scripting',
      'activeTab',
      'storage',
    ]);
  });

  it('icons name 16, 32, 48 and 128, and the toolbar action 16 and 32, each a file', () => {
    const icons = {
      '16': 'icons/16.png',
      '32': 'icons/32.png',
      '48': 'icons/48.png',
      '128': 'icons/128.png',
    };
    expect(manifest.icons).toEqual(icons);
    expect(manifest.action).toEqual({
      default_title: 'Open Ratchet',
      default_icon: { '16': 'icons/16.png', '32': 'icons/32.png' },
    });
    for (const path of Object.values(icons)) {
      expect(existsSync(new URL(`apps/extension/public/${path}`, root)), path).toBe(true);
    }
  });

  it('the panel iframe frames the hosted origin with language-model and clipboard-write', () => {
    const allow = iframeAttribute('allow')
      .split(';')
      .map((token) => token.trim());
    expect(allow).toEqual(expect.arrayContaining(['language-model', 'clipboard-write']));
    expect(URL.parse(iframeAttribute('src'))?.origin).toBe(HOSTED_ORIGIN);
  });

  // D-32: the side panel opens the Workspace with the panel hint, never the front door or the
  // diagnostics page; the key, permissions and host permissions above stay as they were.
  it('the panel iframe opens the Workspace at /app?surface=panel, and nothing else', () => {
    const src = URL.parse(iframeAttribute('src'));
    expect(src?.href).toBe(`${HOSTED_ORIGIN}/app?surface=panel`);
    expect(src?.pathname).toBe('/app');
    expect([...(src?.searchParams ?? [])]).toEqual([['surface', 'panel']]);
    expect(src?.hash).toBe('');
  });
});
