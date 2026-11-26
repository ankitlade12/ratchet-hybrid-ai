// The replay pack's contract (plan 05-01, D-01, D-02): the files the lab replays, listed by a
// manifest that gives each one's byte size and SHA-256, plus the digests file `npm run eval` writes
// and the lab reads. The Node builder (scripts/lab-pack.ts), the Vite plugin and the browser loader
// all read these definitions, so a name, a hash or a digest means one thing everywhere.
//
// Pure: hashes go through Web Crypto, which Chrome, Workers and Node 24 all have. A pack name is a
// flat file name, never a path, so no URL can reach a file outside the pack (T-05-11).
import { POLICY_NAMES, type PolicyName } from '../runtime/policies.ts';
import { isRunName, type RunName } from './pairs.ts';

export const PACK_FORMAT = 'ratchet-lab-pack';
export const PACK_VERSION = 1;
// Hosting's ignore list drops any path segment named datasets or recordings, and every dotfile, so
// the pack lives in its own namespace and its names are flat (research Q6).
export const PACK_PATH = '/lab-pack/';

export const MANIFEST_FILE = 'manifest.json';
export const TICKETS_FILE = 'ratchet-tickets-300.json';
export const FROZEN_FILE = 'frozen-30.json';
// Written by `npm run eval` (plan 05-04), listed here so the names are never defined twice.
export const SEED_FILE = 'seed.json';
export const DIGESTS_FILE = 'digests.json';

export const stampsFile = (phase: 'start' | 'end'): string => `stamps-${phase}.json`;
export const runProgressFile = (run: RunName): string => `run-${run}-progress.json`;
export const runRecordsFile = (run: RunName): string => `run-${run}-records.jsonl`;

export type PackEntry = { name: string; bytes: number; sha256: string };

export type PackManifest = {
  format: typeof PACK_FORMAT;
  version: typeof PACK_VERSION;
  datasetHash: string;
  lockHash: string;
  files: PackEntry[];
};

const HEX64 = /^[0-9a-f]{64}$/;
const isHex64 = (value: unknown): value is string => typeof value === 'string' && HEX64.test(value);

// A flat name of lowercase letters, digits and hyphens, then .json or .jsonl: no path separator, no
// dot but the extension's, so no leading dot.
export function isPackName(name: unknown): name is string {
  return typeof name === 'string' && /^[a-z0-9-]+\.jsonl?$/.test(name);
}

function isPackEntry(value: unknown): value is PackEntry {
  if (typeof value !== 'object' || value === null) return false;
  const { name, bytes, sha256 } = value as Record<string, unknown>;
  return (
    isPackName(name) && Number.isSafeInteger(bytes) && (bytes as number) >= 0 && isHex64(sha256)
  );
}

// Whether a parsed value is a manifest of this format and version, with every file a flat name, a
// size and a hash, and no name listed twice. Anything else reads as not published (D-02).
export function isPackManifest(value: unknown): value is PackManifest {
  if (typeof value !== 'object' || value === null) return false;
  const { format, version, datasetHash, lockHash, files } = value as Record<string, unknown>;
  if (format !== PACK_FORMAT || version !== PACK_VERSION) return false;
  if (!isHex64(datasetHash) || !isHex64(lockHash)) return false;
  if (!Array.isArray(files) || !files.every(isPackEntry)) return false;
  return new Set(files.map((entry: PackEntry) => entry.name)).size === files.length;
}

// A file's SHA-256 over its bytes, lowercase hex.
export async function sha256HexBytes(bytes: BufferSource): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Whether a file's bytes are the ones its manifest entry lists: the same size and the same hash.
export async function verifyPackEntry(entry: PackEntry, bytes: ArrayBuffer): Promise<boolean> {
  return bytes.byteLength === entry.bytes && (await sha256HexBytes(bytes)) === entry.sha256;
}

// What the digests file holds (plan 05-04 writes it, plan 05-05's lab reads it; neither defines its
// own): each coverage pair's event digest, the SHA-256 of its report file's bytes, the seed
// snapshot's hash, and the commit that regenerated them.
export const DIGESTS_FORMAT = 'ratchet-eval-digests';

export type EvalDigests = {
  format: typeof DIGESTS_FORMAT;
  version: 1;
  sourceCommit: { head: string; dirty: boolean };
  pairs: { policy: PolicyName; run: RunName; events: string; report: string }[];
  seed: { name: typeof SEED_FILE; sha256: string };
};

function isDigestPair(value: unknown): value is EvalDigests['pairs'][number] {
  if (typeof value !== 'object' || value === null) return false;
  const { policy, run, events, report } = value as Record<string, unknown>;
  return (
    typeof policy === 'string' &&
    (POLICY_NAMES as readonly string[]).includes(policy) &&
    typeof run === 'string' &&
    isRunName(run) &&
    isHex64(events) &&
    isHex64(report)
  );
}

// The digests file as a value, or null for anything that is not that file: text that is not JSON, a
// wrong format or version, a missing field, a digest that is not lowercase hex.
export function parseDigests(text: string): EvalDigests | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { format, version, sourceCommit, pairs, seed } = value as Record<string, unknown>;
  if (format !== DIGESTS_FORMAT || version !== 1) return null;
  const commit = sourceCommit as { head?: unknown; dirty?: unknown } | null;
  if (typeof commit?.head !== 'string' || commit.head === '' || typeof commit.dirty !== 'boolean')
    return null;
  if (!Array.isArray(pairs) || !pairs.every(isDigestPair)) return null;
  const snapshot = seed as { name?: unknown; sha256?: unknown } | null;
  if (snapshot?.name !== SEED_FILE || !isHex64(snapshot.sha256)) return null;
  return {
    format: DIGESTS_FORMAT,
    version: 1,
    sourceCommit: { head: commit.head, dirty: commit.dirty },
    pairs: pairs.map(({ policy, run, events, report }) => ({ policy, run, events, report })),
    seed: { name: SEED_FILE, sha256: snapshot.sha256 },
  };
}
