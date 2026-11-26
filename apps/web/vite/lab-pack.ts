import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import {
  isPackManifest,
  MANIFEST_FILE,
  type PackManifest,
  verifyPackEntry,
} from '../../../packages/router/src/lab/pack.ts';

// The replay pack's Vite plugin (plan 05-01, D-02, D-03). The pack is the lab's data: git-ignored
// build output of scripts/lab-pack.ts, listed by a manifest of sizes and SHA-256 hashes.
//
// A build copies it into <outDir>/lab-pack/ only when it is asked to: a test build always (never
// deployed), a production build only with RATCHET_PUBLISH_LAB_PACK=1, which Phase 6's publish
// approval sets. A plain production build copies nothing, so Hosting serves "not published". When a
// build is asked to carry the pack and the folder, its manifest or one file's hash is wrong, the
// build throws: it fails closed, never ships a pack nothing vouches for.

// What the plugin reads out of the build's resolved config.
type ResolvedBuild = { mode: string; outDir: string };

export type LabPackOptions = {
  // The folder scripts/lab-pack.ts writes (apps/web/lab-pack/).
  packDir: string;
  // The environment the publish flag is read from; tests pass their own.
  env?: Readonly<Record<string, string | undefined>>;
};

// Whether this build carries the pack.
export function carriesPack(mode: string, env: LabPackOptions['env']): boolean {
  return mode === 'test' || env?.RATCHET_PUBLISH_LAB_PACK === '1';
}

// The folder's manifest, with every listed file present and equal to its entry, or a thrown error
// that names the file and never its content.
export async function readVerifiedPack(packDir: string): Promise<PackManifest> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(packDir, MANIFEST_FILE), 'utf8'));
  } catch {
    throw new Error(
      `lab-pack: ${MANIFEST_FILE} is missing or not JSON; run node scripts/lab-pack.ts`,
    );
  }
  if (!isPackManifest(manifest))
    throw new Error(`lab-pack: ${MANIFEST_FILE} is not a pack manifest`);
  for (const entry of manifest.files) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(packDir, entry.name));
    } catch {
      throw new Error(`lab-pack: ${entry.name} is missing from the pack folder`);
    }
    if (!(await verifyPackEntry(entry, new Uint8Array(bytes).buffer)))
      throw new Error(`lab-pack: ${entry.name} does not match the manifest`);
  }
  return manifest;
}

// Copies the manifest and exactly the files it lists, after checking them all.
export async function copyLabPack(packDir: string, outDir: string): Promise<void> {
  const manifest = await readVerifiedPack(packDir);
  const destination = join(outDir, 'lab-pack');
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });
  for (const name of [MANIFEST_FILE, ...manifest.files.map((entry) => entry.name)])
    copyFileSync(join(packDir, name), join(destination, name));
}

export function labPack(options: LabPackOptions): Plugin {
  const env = options.env ?? process.env;
  let build: ResolvedBuild = { mode: 'production', outDir: '' };
  return {
    name: 'ratchet-lab-pack',
    configResolved(config) {
      build = { mode: config.mode, outDir: resolve(config.root, config.build.outDir) };
    },
    async writeBundle() {
      if (carriesPack(build.mode, env)) await copyLabPack(options.packDir, build.outDir);
    },
  };
}
