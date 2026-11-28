// The replay pack's publish gate (plan 05-04, D-03, D-04, T-05-04), in Hosting's predeploy after
// gate-hosting-artifacts.ts. It reads what Hosting would really upload, firebase-tools' own listFiles
// over firebase.json's ignore list, and then:
//
//   - with no file under lab-pack/ in the upload, it passes only while no approval record is
//     committed: with lab-pack.approval.json in the repo, a build made without
//     RATCHET_PUBLISH_LAB_PACK=1 would take the live replay data down, so it fails, and says to
//     build with the flag or to remove the record in a commit if unpublishing is intended;
//   - otherwise the committed approval record, lab-pack.approval.json, must list exactly the uploaded
//     lab-pack/ files, path for path with the same SHA-256, and the uploaded manifest's SHA-256;
//   - with or without a pack, it fails any upload outside lab-pack/ whose bytes are a file under
//     apps/web/public/datasets/ or Ratchet's sample inbox (its hash is in the committed digests.json):
//     renamed or moved private data needs the same approval as the pack, and gets none here.
//
// It fails closed and names paths only, never a hash or a file's text.
//
//   node scripts/gate-lab-pack.ts <dist>
//   node scripts/gate-lab-pack.ts --write-approval <dist>
//
// --write-approval writes the record for the pack a build carries, and is run only inside the user's
// approval to publish the replay data (D-04); nothing else writes the record.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readVerifiedPack } from '../apps/web/vite/lab-pack.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
export const APPROVAL_FILE = 'lab-pack.approval.json';
export const APPROVAL_FORMAT = 'ratchet-lab-pack-approval';
const PACK_DIR = 'lab-pack/';
const MANIFEST = `${PACK_DIR}manifest.json`;
const DATASETS = join(REPO, 'apps/web/public/datasets');
const DIGESTS = join(REPO, 'packages/router/reports/digests.json');

const { listFiles } = createRequire(import.meta.url)('firebase-tools/lib/listFiles.js') as {
  listFiles(cwd: string, ignore: string[]): string[];
};

export type Approval = {
  format: typeof APPROVAL_FORMAT;
  version: 1;
  approvedAt: string;
  decision: 'publish';
  manifestSha256: string;
  files: { path: string; sha256: string }[];
};

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const HEX64 = /^[0-9a-f]{64}$/;

// What Hosting would upload from the build, with each file's SHA-256, in path order.
function uploads(dist: string, ignore: readonly string[]): Map<string, string> {
  const paths = listFiles(dist, [...ignore]).sort();
  return new Map(paths.map((path) => [path, sha256(readFileSync(join(dist, path)))]));
}

// The record, or null for anything that is not one: another format, version or decision, a time that
// isn't one, a file entry without its path or hash, a path outside lab-pack/ or listed twice.
function approvalOf(value: unknown): Approval | null {
  if (typeof value !== 'object' || value === null) return null;
  const { format, version, approvedAt, decision, manifestSha256, files } = value as Record<
    string,
    unknown
  >;
  if (format !== APPROVAL_FORMAT || version !== 1 || decision !== 'publish') return null;
  if (typeof approvedAt !== 'string' || Number.isNaN(Date.parse(approvedAt))) return null;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(approvedAt)) return null;
  if (typeof manifestSha256 !== 'string' || !HEX64.test(manifestSha256)) return null;
  if (!Array.isArray(files)) return null;
  const entries: Approval['files'] = [];
  for (const file of files) {
    const { path, sha256: hash } = (file ?? {}) as Record<string, unknown>;
    if (typeof path !== 'string' || !path.startsWith(PACK_DIR)) return null;
    if (typeof hash !== 'string' || !HEX64.test(hash)) return null;
    entries.push({ path, sha256: hash });
  }
  if (new Set(entries.map((entry) => entry.path)).size !== entries.length) return null;
  return {
    format: APPROVAL_FORMAT,
    version: 1,
    approvedAt,
    decision: 'publish',
    manifestSha256,
    files: entries,
  };
}

export type GateResult = { ok: boolean; lines: string[] };

export function checkLabPack(input: {
  dist: string;
  ignore: readonly string[];
  // The parsed record, or null when lab-pack.approval.json doesn't exist.
  approval: unknown;
  privateHashes: ReadonlySet<string>;
}): GateResult {
  const uploaded = uploads(input.dist, input.ignore);
  const failures: string[] = [];
  for (const [path, hash] of uploaded)
    if (!path.startsWith(PACK_DIR) && input.privateHashes.has(hash))
      failures.push(`FAIL ${path} holds the bytes of private replay data outside lab-pack/`);
  const pack = [...uploaded].filter(([path]) => path.startsWith(PACK_DIR));
  if (pack.length === 0) {
    // The record is the user's choice to publish, so a build without the pack is not a quiet
    // unpublish. A file that is there but isn't a record is fixed or removed, never read as one.
    if (input.approval !== null)
      failures.push(
        `FAIL ${APPROVAL_FILE} is committed but this build carries no replay pack, so deploying it would unpublish the lab’s replay data: build with RATCHET_PUBLISH_LAB_PACK=1, or remove ${APPROVAL_FILE} in a commit if unpublishing is intended`,
      );
    if (failures.length > 0) return { ok: false, lines: failures };
    return { ok: true, lines: ['PASS gate-lab-pack: no replay pack in this build'] };
  }
  if (input.approval === null)
    return {
      ok: false,
      lines: [
        ...failures,
        `FAIL ${APPROVAL_FILE} is missing: a build that carries the replay pack needs the approval record`,
      ],
    };
  const approval = approvalOf(input.approval);
  if (approval === null)
    return { ok: false, lines: [...failures, `FAIL ${APPROVAL_FILE} is not an approval record`] };
  const approved = new Map(approval.files.map((file) => [file.path, file.sha256]));
  for (const [path, hash] of pack) {
    const listed = approved.get(path);
    if (listed === undefined)
      failures.push(`FAIL ${path} is uploaded but the approval record does not list it`);
    else if (listed !== hash) failures.push(`FAIL ${path} differs from the approval record`);
  }
  for (const path of approved.keys())
    if (!uploaded.has(path))
      failures.push(`FAIL ${path} is in the approval record but not uploaded`);
  if (uploaded.get(MANIFEST) !== approval.manifestSha256)
    failures.push(`FAIL ${MANIFEST} is not the manifest the approval record names`);
  if (failures.length > 0) return { ok: false, lines: failures };
  return {
    ok: true,
    lines: [`PASS gate-lab-pack: ${pack.length} replay pack files match the approval record`],
  };
}

// The record for the pack a build carries: every uploaded lab-pack/ path with its SHA-256, and the
// manifest's.
export function approvalFor(
  dist: string,
  options: { ignore: readonly string[]; approvedAt: string },
): Approval {
  const pack = [...uploads(dist, options.ignore)].filter(([path]) => path.startsWith(PACK_DIR));
  return {
    format: APPROVAL_FORMAT,
    version: 1,
    approvedAt: options.approvedAt,
    decision: 'publish',
    manifestSha256: new Map(pack).get(MANIFEST) ?? '',
    files: pack.map(([path, hash]) => ({ path, sha256: hash })),
  };
}

// Writes the record for a build's pack, after checking the pack against its own manifest; a build
// with no pack has nothing to approve.
export function writeApproval(
  dist: string,
  out: string,
  options: { ignore: readonly string[]; approvedAt: string },
): void {
  const approval = approvalFor(dist, options);
  if (approval.files.length === 0)
    throw new Error('gate-lab-pack: no replay pack in this build, so nothing to approve');
  verifyAgainstManifest(join(dist, PACK_DIR));
  const temporary = `${out}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(approval, null, 2)}\n`);
  renameSync(temporary, out);
}

// Every file the pack's manifest lists, present and equal to its entry, checked synchronously.
function verifyAgainstManifest(folder: string): void {
  let manifest: { files?: unknown } | null = null;
  try {
    manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as {
      files?: unknown;
    };
  } catch {
    throw new Error(`gate-lab-pack: ${MANIFEST} is missing or not JSON`);
  }
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  for (const entry of files) {
    const { name, bytes, sha256: hash } = (entry ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string') throw new Error(`gate-lab-pack: ${MANIFEST} lists a file badly`);
    const path = join(folder, name);
    const content = existsSync(path) ? readFileSync(path) : null;
    if (content === null || content.byteLength !== bytes || sha256(content) !== hash)
      throw new Error(`gate-lab-pack: ${PACK_DIR}${name} does not match the manifest`);
  }
}

// What may never be uploaded outside lab-pack/: every non-empty file under the datasets folder, and
// Ratchet's sample inbox, whose hash the committed digests file names.
export function privateHashesOf(paths: { datasets: string; digests: string }): Set<string> {
  const hashes = new Set<string>();
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const bytes = readFileSync(path);
        if (bytes.byteLength > 0) hashes.add(sha256(bytes));
      }
    }
  };
  walk(paths.datasets);
  if (existsSync(paths.digests)) {
    let seed: unknown = null;
    try {
      seed = (JSON.parse(readFileSync(paths.digests, 'utf8')) as { seed?: { sha256?: unknown } })
        .seed?.sha256;
    } catch {
      // A digests file that isn't JSON names no seed; the datasets' hashes still hold.
    }
    if (typeof seed === 'string' && HEX64.test(seed)) hashes.add(seed);
  }
  return hashes;
}

function hostingIgnore(): string[] {
  const config = JSON.parse(readFileSync(join(REPO, 'firebase.json'), 'utf8')) as {
    hosting?: { ignore?: unknown };
  };
  const ignore = config.hosting?.ignore;
  if (!Array.isArray(ignore) || !ignore.every((pattern) => typeof pattern === 'string'))
    throw new Error('gate-lab-pack: firebase.json has no hosting ignore list');
  return ignore;
}

function readApproval(): unknown {
  const path = join(REPO, APPROVAL_FILE);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    // Present but not JSON: not an approval record.
    return {};
  }
}

async function main(args: readonly string[]): Promise<number> {
  const writing = args[0] === '--write-approval';
  const dist = writing ? args[1] : args[0];
  if (dist === undefined || args.length !== (writing ? 2 : 1) || dist.startsWith('--')) {
    console.error('usage: node scripts/gate-lab-pack.ts [--write-approval] <dist>');
    return 2;
  }
  const folder = resolve(dist);
  if (!existsSync(folder)) {
    console.error(`FAIL ${dist} does not exist`);
    return 1;
  }
  try {
    const ignore = hostingIgnore();
    if (writing) {
      // The Vite plugin's own check, too: the pack must be the one its manifest vouches for.
      await readVerifiedPack(join(folder, PACK_DIR));
      writeApproval(folder, join(REPO, APPROVAL_FILE), {
        ignore,
        approvedAt: new Date().toISOString(),
      });
      console.log(`wrote ${APPROVAL_FILE} for the replay pack in ${dist}`);
      return 0;
    }
    const result = checkLabPack({
      dist: folder,
      ignore,
      approval: readApproval(),
      privateHashes: privateHashesOf({ datasets: DATASETS, digests: DIGESTS }),
    });
    for (const line of result.lines) (result.ok ? console.log : console.error)(line);
    return result.ok ? 0 : 1;
  } catch (error) {
    // Our own messages name a file; anything else prints only its name.
    console.error(
      error instanceof Error && /^(gate-lab-pack|lab-pack): /.test(error.message)
        ? `FAIL ${error.message}`
        : `FAIL gate-lab-pack could not run (${error instanceof Error ? error.name : 'unknown'})`,
    );
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
