// The replay pack builder (plan 05-01, D-01, D-02, D-03): copies the replay data the recorded lab
// needs, byte for byte and under flat names, from the committed sources in apps/web/public/datasets/
// into one folder, and writes the manifest that lists every file with its size and SHA-256. The
// folder is git-ignored build output: there is never a second committed copy of the data.
//
// Plan 05-04 adds two files: seed.json, Ratchet's sample inbox, built from the final state of the
// Ratchet x stream replay of the pack's own copies (scripts/seed.ts; never committed, Pitfall 3), and
// digests.json, copied from packages/router/reports when `npm run eval` has written it. A digests file
// whose seed hash is not the seed's own is refused: the pack never ships evidence for another seed.
//
//   node scripts/lab-pack.ts [--out <dir>]
//
// The data stays unpublished until the user approves it (D-04). The builder never writes into
// apps/web/public/, which Vite copies into every build, and a plain production build copies nothing
// from the pack (apps/web/vite/lab-pack.ts). It runs under plain Node 24 type stripping.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildSeed } from '../packages/router/scripts/seed.ts';
import {
  canonicalJson,
  createRecordings,
  DIGESTS_FILE,
  FROZEN_FILE,
  type LabTicket,
  MANIFEST_FILE,
  PACK_FORMAT,
  PACK_VERSION,
  type PackEntry,
  type PackManifest,
  parseDigests,
  RecordingsRefusal,
  RUN_NAMES,
  type RunName,
  runProgressFile,
  runRecordsFile,
  SEED_FILE,
  sha256Hex,
  sha256HexBytes,
  stampsFile,
  TICKETS_FILE,
} from '../packages/router/src/index.ts';

const WEB = fileURLToPath(new URL('../apps/web/', import.meta.url));
export const DATASETS_DIR = join(WEB, 'public', 'datasets');
// Git-ignored build output; tests pass a temp folder instead.
export const DEFAULT_PACK_DIR = join(WEB, 'lab-pack');
// What `npm run eval` writes: copied into the pack when it exists.
export const DEFAULT_DIGESTS = fileURLToPath(
  new URL(`../packages/router/reports/${DIGESTS_FILE}`, import.meta.url),
);

// One pack file: the name it has in the pack and where its bytes come from.
function sources(datasets: string): { name: string; path: string }[] {
  const recordings = join(datasets, 'recordings');
  return [
    { name: TICKETS_FILE, path: join(datasets, TICKETS_FILE) },
    { name: FROZEN_FILE, path: join(datasets, FROZEN_FILE) },
    ...(['start', 'end'] as const).map((phase) => ({
      name: stampsFile(phase),
      path: join(recordings, `stamps-${phase}.json`),
    })),
    ...RUN_NAMES.flatMap((run) => [
      { name: runProgressFile(run), path: join(recordings, run, 'progress.json') },
      { name: runRecordsFile(run), path: join(recordings, run, 'records.jsonl') },
    ]),
  ];
}

// A file reaches its place whole or not at all: written under a temporary name, then renamed, so
// two builds at once, or a read in the middle of one, never see half a file.
function place(path: string, bytes: Uint8Array | string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, path);
}

function inside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith('..') && !path.startsWith(sep));
}

// What the stamps say about the release files and the lock, copied into the manifest.
function stampedHashes(startText: string): { datasetHash: string; lockHash: string } {
  const stamps = JSON.parse(startText) as { datasetHash?: unknown; lockHash?: unknown };
  const { datasetHash, lockHash } = stamps;
  if (typeof datasetHash !== 'string' || typeof lockHash !== 'string')
    throw new Error(`lab-pack: ${stampsFile('start')} has no datasetHash or lockHash`);
  return { datasetHash, lockHash };
}

// Ratchet's sample inbox for one set of pack bytes. The bytes decide it, so builds in one process
// (the tests build several packs) replay Ratchet x stream once per distinct set.
const seeds = new Map<string, Promise<string>>();

// The seed from the pack's own copies, read the way the browser lab reads them.
async function seedFor(
  files: ReadonlyMap<string, Buffer>,
  documents: { tickets: LabTicket[] }[],
  key: string,
): Promise<string> {
  let seed = seeds.get(key);
  if (seed === undefined) {
    const text = (name: string): string | null => files.get(name)?.toString('utf8') ?? null;
    const recordings = await createRecordings({
      documents,
      stampsText: (phase) => text(stampsFile(phase)),
      progressText: (run) => text(runProgressFile(run as RunName)),
      recordsText: (run) => text(runRecordsFile(run as RunName)),
    });
    seed = buildSeed(recordings);
    seeds.set(key, seed);
    seed.catch(() => seeds.delete(key));
  }
  return seed;
}

const entryOf = async (name: string, bytes: Buffer): Promise<PackEntry> => ({
  name,
  bytes: bytes.byteLength,
  sha256: await sha256HexBytes(new Uint8Array(bytes)),
});

export async function buildLabPack(
  options: { out?: string; datasets?: string; digests?: string } = {},
): Promise<PackManifest> {
  const out = resolve(options.out ?? DEFAULT_PACK_DIR);
  const datasets = resolve(options.datasets ?? DATASETS_DIR);
  const digestsPath = resolve(options.digests ?? DEFAULT_DIGESTS);
  // Vite copies everything under public/ into every build, so a pack there would be published.
  if (inside(join(WEB, 'public'), out))
    throw new Error('lab-pack: the pack folder must not be inside apps/web/public');
  const files = new Map<string, Buffer>();
  for (const { name, path } of sources(datasets)) {
    try {
      files.set(name, readFileSync(path));
    } catch {
      throw new Error(`lab-pack: ${name} could not be read from the datasets folder`);
    }
  }
  // The release documents must be the ones the stamps hashed: the same check the browser makes.
  const read = (name: string): string => (files.get(name) ?? Buffer.alloc(0)).toString('utf8');
  const { datasetHash, lockHash } = stampedHashes(read(stampsFile('start')));
  const documents = [TICKETS_FILE, FROZEN_FILE].map(
    (name) => JSON.parse(read(name)) as { tickets: LabTicket[] },
  );
  if ((await sha256Hex(canonicalJson(documents))) !== datasetHash)
    throw new Error("lab-pack: the release files differ from the stamps' datasetHash");
  const copied: PackEntry[] = [];
  for (const [name, bytes] of files) copied.push(await entryOf(name, bytes));
  let seed: string;
  try {
    seed = await seedFor(
      files,
      documents,
      copied.map((entry) => `${entry.name}:${entry.sha256}`).join('|'),
    );
  } catch (error) {
    // The pairing core's refusals name a file, a stamp field or a pair, never data; anything else
    // (a parser's message can quote the text it choked on) prints only its name.
    throw new Error(
      `lab-pack: ${SEED_FILE} could not be built (${error instanceof RecordingsRefusal ? error.message : error instanceof Error ? error.name : 'unknown'})`,
    );
  }
  const seedBytes = Buffer.from(seed, 'utf8');
  files.set(SEED_FILE, seedBytes);
  const seedEntry = await entryOf(SEED_FILE, seedBytes);
  if (existsSync(digestsPath)) {
    const bytes = readFileSync(digestsPath);
    const digests = parseDigests(bytes.toString('utf8'));
    if (digests === null) throw new Error(`lab-pack: ${DIGESTS_FILE} is not a digests file`);
    if (digests.seed.sha256 !== seedEntry.sha256)
      throw new Error(
        `lab-pack: ${DIGESTS_FILE} vouches for another ${SEED_FILE}; run npm run eval`,
      );
    files.set(DIGESTS_FILE, bytes);
  }
  const entries: PackEntry[] = [];
  for (const [name, bytes] of [...files].sort(([a], [b]) => (a < b ? -1 : 1)))
    entries.push(await entryOf(name, bytes));
  const manifest: PackManifest = {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    datasetHash,
    lockHash,
    files: entries,
  };
  mkdirSync(out, { recursive: true });
  for (const [name, bytes] of files) place(join(out, name), bytes);
  // The manifest goes last: a reader that finds it finds every file it lists.
  place(join(out, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

async function main(args: readonly string[]): Promise<number> {
  let out: string | undefined;
  try {
    out = parseArgs({ args: [...args], options: { out: { type: 'string' } }, strict: true }).values
      .out;
  } catch {
    console.error('usage: node scripts/lab-pack.ts [--out <dir>]');
    return 2;
  }
  try {
    const manifest = await buildLabPack({ out });
    const bytes = manifest.files.reduce((sum, entry) => sum + entry.bytes, 0);
    console.log(
      `lab-pack: wrote ${manifest.files.length} files, ${bytes.toLocaleString('en-US')} bytes, and ${MANIFEST_FILE}`,
    );
    return 0;
  } catch (error) {
    // Our own messages name a file or a hash, never data; anything else prints only its name.
    console.error(
      error instanceof Error && error.message.startsWith('lab-pack: ')
        ? error.message
        : `lab-pack: failed (${error instanceof Error ? error.name : 'unknown'})`,
    );
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
