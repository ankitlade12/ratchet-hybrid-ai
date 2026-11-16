import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type LocalTokens = { tokens: Set<string>; unreadable: number };

// RED stub: the spike's reader. One home path, one app ID, and it throws when the file is missing.
export function configstorePaths(
  _env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string[] {
  return [join(home, '.config/configstore/firebase-appcheck.json')];
}

export function allLocalTokens(
  _env: NodeJS.ProcessEnv = process.env,
  _home: string = homedir(),
): LocalTokens {
  return { tokens: new Set(), unreadable: 0 };
}

export function devTokenFor(
  appId: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const [file = ''] = configstorePaths(env, home);
  const token = JSON.parse(readFileSync(file, 'utf8')).tokens?.[appId];
  return typeof token === 'string' ? token : Array.isArray(token) ? token[0] || '' : '';
}
