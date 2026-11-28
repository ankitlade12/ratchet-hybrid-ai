import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import {
  isPackManifest,
  isPackName,
  MANIFEST_FILE,
  type PackManifest,
  verifyPackEntry,
} from '../../../packages/router/src/lab/pack.ts';

// The replay pack's Vite plugin (plan 05-01, D-02, D-03). The pack is the lab's data: git-ignored
// build output of scripts/lab-pack.ts, listed by a manifest of sizes and SHA-256 hashes.
//
// A build copies it into <outDir>/lab-pack/ only when it is asked to: a test build always (never
// deployed), a production build only with RATCHET_PUBLISH_LAB_PACK=1, which Phase 6's publish
// approval sets. A plain production build copies nothing, so Hosting would serve "not published";
// while lab-pack.approval.json is committed, scripts/gate-lab-pack.ts refuses to deploy such a
// build, so a deploy that keeps the lab's data sets the flag. When a build is asked to carry the
// pack and the folder, its manifest or one file's hash is wrong, the build throws: it fails closed,
// never ships a pack nothing vouches for.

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
    // vite dev only (configureServer is never called in a build): the same pack at the same path, so
    // the lab loads the same files locally as the published site would.
    configureServer(server) {
      server.middlewares.use('/lab-pack', createLabPackHandler(options.packDir));
    },
  };
}

// ---- The dev server's part (T-05-11) ----

// The part of a dev request and response the middleware touches, so tests drive it with plain objects.
export type LabPackRequest = { url?: string | undefined; method?: string | undefined };
export type LabPackResponse = {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
};

// The names the pack serves are the manifest's own: a request's name is only compared with that list
// (through isPackName first), never joined into a path, so no URL can reach a file the manifest does
// not list or one outside the folder. An absent or broken pack is "not published": 404 for all of it.
export function createLabPackHandler(packDir: string) {
  return async (
    request: LabPackRequest,
    response: LabPackResponse,
    _next: () => void,
  ): Promise<void> => {
    const notFound = () => {
      response.statusCode = 404;
      response.end();
    };
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') return notFound();
    let name: string;
    try {
      name = decodeURIComponent((request.url ?? '').split('?')[0]?.slice(1) ?? '');
    } catch {
      return notFound();
    }
    if (!isPackName(name)) return notFound();
    let listed: string | undefined;
    try {
      const manifest: unknown = JSON.parse(readFileSync(join(packDir, MANIFEST_FILE), 'utf8'));
      if (!isPackManifest(manifest)) return notFound();
      listed =
        name === MANIFEST_FILE
          ? MANIFEST_FILE
          : manifest.files.find((entry) => entry.name === name)?.name;
    } catch {
      return notFound();
    }
    if (listed === undefined) return notFound();
    let body: Buffer;
    try {
      body = readFileSync(join(packDir, listed));
    } catch {
      return notFound();
    }
    response.statusCode = 200;
    response.setHeader(
      'content-type',
      listed.endsWith('.jsonl') ? 'application/x-ndjson' : 'application/json',
    );
    response.setHeader('cache-control', 'no-cache');
    response.end(method === 'HEAD' ? undefined : body.toString('utf8'));
  };
}
