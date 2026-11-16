import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

// The one reader of this machine's App Check debug tokens, shared by the build gate and the dev
// server (S3). firebase-tools keeps them in a configstore file, { _comment, tokens: { <appId>:
// <token> }, tokenNames }, under ~/.config and also under an absolute XDG_CONFIG_HOME that names
// another folder (firebase-tools lib/appcheck/localConfig.js). Nothing here logs: callers print
// counts, never values.

const CONFIGSTORE = join('configstore', 'firebase-appcheck.json');

export type LocalTokens = { tokens: Set<string>; unreadable: number };

export function configstorePaths(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string[] {
  const configHome = join(home, '.config');
  const xdg = env.XDG_CONFIG_HOME?.trim();
  // firebase-tools also compares the two case-insensitively and through symlinks; reading one file
  // twice is harmless here.
  const dirs =
    xdg && isAbsolute(xdg) && resolve(xdg) !== resolve(configHome)
      ? [configHome, xdg]
      : [configHome];
  return dirs.map((dir) => join(dir, CONFIGSTORE));
}

// Every token string in both files, for every app ID. A file that is present but cannot be read or
// parsed is counted, so the gate can fail instead of passing without the tokens it should know.
export function allLocalTokens(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): LocalTokens {
  const tokens = new Set<string>();
  let unreadable = 0;
  for (const path of configstorePaths(env, home)) {
    const byApp = readConfigstore(path);
    if (byApp === 'unreadable') unreadable += 1;
    else for (const appTokens of byApp.values()) for (const token of appTokens) tokens.add(token);
  }
  return { tokens, unreadable };
}

// The token the dev server serves for appId: the first one found, in the home file first, since
// firebase-tools lets the home file win. An empty string when there is none.
export function devTokenFor(
  appId: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  for (const path of configstorePaths(env, home)) {
    const byApp = readConfigstore(path);
    const token = byApp === 'unreadable' ? undefined : byApp.get(appId)?.[0];
    if (token) return token;
  }
  return '';
}

// One configstore file's token strings by app ID. A missing or blank file holds none, as
// firebase-tools treats it (C-23: normal in CI and on a machine without a debug token).
function readConfigstore(path: string): Map<string, string[]> | 'unreadable' {
  try {
    const text = readFileSync(path, 'utf8');
    if (text.trim() === '') return new Map();
    const config: unknown = JSON.parse(text);
    return isRecord(config) ? tokensByApp(config.tokens) : 'unreadable';
  } catch (error) {
    return isMissingFile(error) ? new Map() : 'unreadable';
  }
}

// firebase-tools stores one string per app ID. Arrays are accepted too, as the spikes did; empty and
// non-string values are dropped.
function tokensByApp(raw: unknown): Map<string, string[]> {
  const byApp = new Map<string, string[]>();
  if (!isRecord(raw)) return byApp;
  for (const [appId, value] of Object.entries(raw)) {
    const tokens = (Array.isArray(value) ? value : [value]).filter(
      (token): token is string => typeof token === 'string' && token !== '',
    );
    if (tokens.length > 0) byApp.set(appId, tokens);
  }
  return byApp;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
