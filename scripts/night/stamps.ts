import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson } from '../../packages/router/src/recording.ts';
import { runMain } from '../lib/cloud.ts';

export function canonicalHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function readLockHash(path: string): string | null {
  if (!existsSync(path)) return null;
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof lock?.lockHash !== 'string' || !/^[a-f\d]{64}$/i.test(lock.lockHash))
    throw new Error('Invalid prompts lockHash');
  return lock.lockHash;
}

export function parseNanoManifests(root: string): { version: string; baseModel: unknown }[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const path = join(root, entry.name, 'manifest.json');
      if (!existsSync(path)) return [];
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      if (typeof manifest.version !== 'string' || !manifest.BaseModelSpec)
        throw new Error('Invalid Nano manifest');
      return [{ version: manifest.version, baseModel: manifest.BaseModelSpec }];
    });
}

function command(file: string, args: string[]): string {
  return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function collectStamps() {
  const dataset = ['ratchet-tickets-300', 'frozen-30'].map((name) =>
    JSON.parse(readFileSync(`apps/web/public/datasets/${name}.json`, 'utf8')),
  );
  const hardware = Object.fromEntries(
    ['hw.model', 'machdep.cpu.brand_string', 'hw.memsize'].map((key) => [
      key,
      command('/usr/sbin/sysctl', ['-n', key]),
    ]),
  );
  return {
    at: new Date().toISOString(),
    macos: command('/usr/bin/sw_vers', ['-productVersion']),
    hardware,
    chrome: command('/usr/libexec/PlistBuddy', [
      '-c',
      'Print :CFBundleShortVersionString',
      '/Applications/Google Chrome.app/Contents/Info.plist',
    ]),
    brand: 'Google Chrome',
    firebase: JSON.parse(readFileSync('node_modules/firebase/package.json', 'utf8')).version,
    lockHash: readLockHash('packages/router/prompts.lock.json'),
    datasetHash: canonicalHash(dataset),
    gitCommit: command('git', ['rev-parse', 'HEAD']),
    dirty: command('git', ['status', '--porcelain', '--untracked-files=no']) !== '',
    nano: parseNanoManifests(
      join(homedir(), 'Library/Application Support/Google/Chrome/OptGuideOnDeviceModel'),
    ),
  };
}

if (import.meta.main)
  runMain('stamps', async (args) => {
    if (
      args.length !== 2 ||
      args[0] !== '--phase' ||
      !['start', 'end', 'smoke'].includes(args[1] ?? '')
    )
      return 2;
    const stamps = collectStamps();
    mkdirSync('.recordings', { recursive: true });
    writeFileSync(`.recordings/stamps-${args[1]}.json`, `${JSON.stringify(stamps, null, 2)}\n`);
    console.log(`stamps: ${args[1]}, Nano manifests ${stamps.nano.length}`);
    return 0;
  });
