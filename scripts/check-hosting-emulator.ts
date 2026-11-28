// The replay pack's two states, proven on this machine in the Hosting emulator, publishing nothing
// (plan 05-04, D-03, D-04 A): a build made with RATCHET_PUBLISH_LAB_PACK=1 serves every pack file
// equal to its manifest, and a default build answers /lab-pack/manifest.json with the app shell,
// both under firebase.json's real ignore list, rewrites and headers, and both with the shell
// routes' header checks (scripts/check-hosting-headers.ts) passing. The unpublished state is proven
// here, not deployable here: scripts/gate-lab-pack.ts refuses a build with no pack while
// lab-pack.approval.json is committed, so deploying it takes removing the record in a commit.
//
//   node scripts/check-hosting-emulator.ts <dist> --expect published|unpublished
//
// It writes firebase.lab-pack-check.json at the repo root (git-ignored), with firebase.json's hosting
// rules verbatim and the given build as the public folder, runs the pinned firebase-tools' Hosting
// emulator on port 4304 for the demo project (no Java, no sign-in, no network), and deletes the
// config whatever happens. The emulator may serve files Hosting's ignore list drops, so the
// unpublished proof rests on the build holding no lab-pack/ folder and on the gate's upload list.
// It prints names and status codes only, never a body.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isPackManifest,
  MANIFEST_FILE,
  PACK_PATH,
  verifyPackEntry,
} from '../packages/router/src/lab/pack.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
export const CHECK_CONFIG = 'firebase.lab-pack-check.json';
export const PORT = 4304;
const HOST = '127.0.0.1';
const FIREBASE = join(REPO, 'node_modules/firebase-tools/lib/bin/firebase.js');
const APP_SHELL = '<div id="app">';

type Expect = 'published' | 'unpublished';
type HostingConfig = { hosting: { ignore: unknown; rewrites: unknown; headers: unknown } };

// The emulator's config: firebase.json's ignore list, rewrites and headers as they are, the build to
// serve, the port, and no UI. Nothing else of firebase.json: no predeploy, no other product.
export function emulatorConfig(config: HostingConfig, dist: string, port: number) {
  return {
    hosting: {
      public: dist,
      ignore: config.hosting.ignore,
      rewrites: config.hosting.rewrites,
      headers: config.hosting.headers,
    },
    emulators: {
      hosting: { host: HOST, port },
      ui: { enabled: false },
      singleProjectMode: true,
    },
  };
}

type Result = { name: string; ok: boolean; status: number };
type Response = { status: number; headers: Headers; bytes: ArrayBuffer };

async function get(base: URL, path: string): Promise<Response> {
  try {
    const res = await fetch(new URL(path, base), { redirect: 'manual' });
    return { status: res.status, headers: res.headers, bytes: await res.arrayBuffer() };
  } catch {
    return { status: 0, headers: new Headers(), bytes: new ArrayBuffer(0) };
  }
}

const has = (response: Response, header: string, token: string): boolean =>
  response.headers.get(header)?.toLowerCase().includes(token) ?? false;
const text = (bytes: ArrayBuffer): string => new TextDecoder().decode(bytes);

async function published(base: URL, dist: string): Promise<Result[]> {
  const path = `${PACK_PATH}${MANIFEST_FILE}`;
  const response = await get(base, path);
  const { status } = response;
  let manifest: unknown = null;
  try {
    manifest = JSON.parse(text(response.bytes));
  } catch {
    manifest = null;
  }
  const local = join(dist, 'lab-pack', MANIFEST_FILE);
  const results: Result[] = [
    { name: `${path} returns 200`, ok: status === 200, status },
    {
      name: `${path} is served as application/json`,
      ok: has(response, 'content-type', 'application/json'),
      status,
    },
    {
      name: `${path} cache-control has no-cache`,
      ok: has(response, 'cache-control', 'no-cache'),
      status,
    },
    { name: `${path} is a replay pack manifest`, ok: isPackManifest(manifest), status },
    {
      name: `${path} is the build's own manifest`,
      ok: existsSync(local) && Buffer.from(response.bytes).equals(readFileSync(local)),
      status,
    },
  ];
  if (!isPackManifest(manifest)) return results;
  let matched = 0;
  for (const entry of manifest.files) {
    const file = await get(base, `${PACK_PATH}${entry.name}`);
    const ok =
      file.status === 200 &&
      has(file, 'cache-control', 'no-cache') &&
      (await verifyPackEntry(entry, file.bytes));
    if (ok) matched += 1;
    else
      results.push({
        name: `${PACK_PATH}${entry.name} matches the manifest`,
        ok,
        status: file.status,
      });
  }
  results.push({
    name: `${matched} of ${manifest.files.length} replay pack files are served equal to the manifest, no-cache`,
    ok: matched === manifest.files.length && manifest.files.length > 0,
    status,
  });
  return results;
}

async function unpublished(base: URL, dist: string): Promise<Result[]> {
  const path = `${PACK_PATH}${MANIFEST_FILE}`;
  const response = await get(base, path);
  const { status } = response;
  return [
    {
      name: 'the build holds no lab-pack/ folder',
      ok: !existsSync(join(dist, 'lab-pack')),
      status: 0,
    },
    { name: `${path} returns 200`, ok: status === 200, status },
    {
      name: `${path} answers the app shell, so the lab reads "not published"`,
      ok: has(response, 'content-type', 'text/html') && text(response.bytes).includes(APP_SHELL),
      status,
    },
    {
      name: `${path} cache-control has no-cache`,
      ok: has(response, 'cache-control', 'no-cache'),
      status,
    },
  ];
}

function print(results: readonly Result[]): void {
  for (const result of results)
    console.log(`${result.ok ? 'PASS' : 'FAIL'} ${result.name} (status ${result.status})`);
}

const isExpect = (value: string | undefined): value is Expect =>
  value === 'published' || value === 'unpublished';

// Runs inside emulators:exec, against the running emulator.
async function probe(args: readonly string[]): Promise<number> {
  const [base, dist, flag, expect] = args;
  if (
    base === undefined ||
    !URL.canParse(base) ||
    dist === undefined ||
    flag !== '--expect' ||
    !isExpect(expect)
  ) {
    console.error(
      'usage: node scripts/check-hosting-emulator.ts --probe <base URL> <dist> --expect published|unpublished',
    );
    return 2;
  }
  const folder = resolve(REPO, dist);
  const results =
    expect === 'published'
      ? await published(new URL(base), folder)
      : await unpublished(new URL(base), folder);
  print(results);
  return results.every((result) => result.ok) ? 0 : 1;
}

function emulate(dist: string, expect: Expect): number {
  const folder = resolve(dist);
  if (!existsSync(join(folder, 'index.html'))) {
    console.error(`FAIL ${dist} is not a build: it has no index.html`);
    return 1;
  }
  const served = relative(REPO, folder);
  const config = JSON.parse(readFileSync(join(REPO, 'firebase.json'), 'utf8')) as HostingConfig;
  const path = join(REPO, CHECK_CONFIG);
  const remove = () => rmSync(path, { force: true });
  const stop = (signal: NodeJS.Signals) => {
    remove();
    process.kill(process.pid, signal);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  writeFileSync(path, `${JSON.stringify(emulatorConfig(config, served, PORT), null, 2)}\n`);
  try {
    const base = `http://${HOST}:${PORT}`;
    const inner = [
      `node scripts/check-hosting-headers.ts ${base}`,
      `node scripts/check-hosting-emulator.ts --probe ${base} '${served}' --expect ${expect}`,
    ].join(' && ');
    const run = spawnSync(
      process.execPath,
      [
        FIREBASE,
        '--config',
        CHECK_CONFIG,
        'emulators:exec',
        '--only',
        'hosting',
        '--project',
        'demo-ratchet',
        inner,
      ],
      { cwd: REPO, stdio: 'inherit' },
    );
    return run.status ?? 1;
  } finally {
    remove();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

async function main(args: readonly string[]): Promise<number> {
  if (args[0] === '--probe') return probe(args.slice(1));
  const [dist, flag, expect] = args;
  if (dist === undefined || args.length !== 3 || flag !== '--expect' || !isExpect(expect)) {
    console.error(
      'usage: node scripts/check-hosting-emulator.ts <dist> --expect published|unpublished',
    );
    return 2;
  }
  return emulate(dist, expect);
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
