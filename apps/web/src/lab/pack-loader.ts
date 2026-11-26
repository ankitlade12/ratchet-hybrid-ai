// The replay data's loader (plan 05-01, D-02, T-05-05). The lab reads its data from the app's own
// origin at /lab-pack/, never from /datasets/, and trusts nothing it fetched until each file's
// SHA-256 matches the manifest. Every request bypasses the HTTP cache, so a republished pack never
// mixes a cached manifest with new files, and nothing here is precached.
//
// What a missing pack looks like depends on who answers: Firebase Hosting's single-page rewrite
// answers any missing file with index.html (200, text/html), while the dev server and `vite
// preview` answer 404. Both read as "not published", never as an error with a stack. Only a
// file whose bytes differ from the manifest is a mismatch, and then nothing runs.
import {
  isPackManifest,
  MANIFEST_FILE,
  PACK_PATH,
  type PackManifest,
  verifyPackEntry,
} from '@ratchet/router';

export type PackState =
  | { kind: 'ready'; manifest: PackManifest }
  | { kind: 'not-published' }
  | { kind: 'unreachable' }
  | { kind: 'mismatch'; file: string };

// Where a verified file stands: its text, or why there is none.
export type FileState =
  | { kind: 'ready'; text: string }
  | { kind: 'unreachable' }
  | { kind: 'mismatch'; file: string };

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

// A request that skips the HTTP cache (the cache mode "no-cache" revalidates every time).
const FRESH: RequestInit = { cache: 'no-cache' };

export async function loadManifest(fetchFn: FetchFn = fetch): Promise<PackState> {
  let response: Response;
  try {
    response = await fetchFn(`${PACK_PATH}${MANIFEST_FILE}`, FRESH);
  } catch {
    return { kind: 'unreachable' };
  }
  if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json'))
    return { kind: 'not-published' };
  let text: string;
  try {
    text = await response.text();
  } catch {
    return { kind: 'unreachable' };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: 'not-published' };
  }
  return isPackManifest(value) ? { kind: 'ready', manifest: value } : { kind: 'not-published' };
}

// One file of the pack, checked against its manifest entry. A file the manifest doesn't list, or
// that answers 404 or the app shell, cannot match its entry's size and hash: a mismatch.
export async function loadPackFile(
  manifest: PackManifest,
  name: string,
  fetchFn: FetchFn = fetch,
): Promise<FileState> {
  const entry = manifest.files.find((file) => file.name === name);
  if (entry === undefined) return { kind: 'mismatch', file: name };
  let response: Response;
  let bytes: ArrayBuffer;
  try {
    response = await fetchFn(`${PACK_PATH}${name}`, FRESH);
    bytes = await response.arrayBuffer();
  } catch {
    return { kind: 'unreachable' };
  }
  if (!response.ok || !(await verifyPackEntry(entry, bytes)))
    return { kind: 'mismatch', file: name };
  return { kind: 'ready', text: new TextDecoder().decode(bytes) };
}

// A pack file that couldn't be had: the lab shows the matching card and runs nothing.
export class PackFailure extends Error {
  readonly state: 'unreachable' | 'mismatch';
  readonly file: string | null;
  constructor(state: 'unreachable' | 'mismatch', file: string | null) {
    super(`replay data ${state}${file === null ? '' : `: ${file}`}`);
    this.name = 'PackFailure';
    this.state = state;
    this.file = file;
  }
}

// The verified texts of one manifest, each fetched once however many pairs ask for it. A file that
// failed is asked for again on the next call.
export type PackReader = { text(name: string): Promise<string> };

export function createPackReader(manifest: PackManifest, fetchFn: FetchFn = fetch): PackReader {
  const texts = new Map<string, Promise<string>>();
  return {
    text(name) {
      let found = texts.get(name);
      if (found === undefined) {
        found = loadPackFile(manifest, name, fetchFn).then((state) => {
          if (state.kind === 'ready') return state.text;
          throw new PackFailure(state.kind, state.kind === 'mismatch' ? state.file : null);
        });
        texts.set(name, found);
        found.catch(() => texts.delete(name));
      }
      return found;
    },
  };
}
