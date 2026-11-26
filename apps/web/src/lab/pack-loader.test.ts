import { PACK_FORMAT, PACK_VERSION, type PackManifest, sha256HexBytes } from '@ratchet/router';
import { describe, expect, it } from 'vitest';
import {
  createPackReader,
  type FetchFn,
  loadManifest,
  loadPackFile,
  PackFailure,
} from './pack-loader.ts';

const HEX = 'a'.repeat(64);
const encode = (text: string) => new TextEncoder().encode(text);

async function manifestOf(files: Record<string, string>): Promise<PackManifest> {
  return {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    datasetHash: HEX,
    lockHash: HEX,
    files: await Promise.all(
      Object.entries(files).map(async ([name, text]) => ({
        name,
        bytes: encode(text).byteLength,
        sha256: await sha256HexBytes(encode(text)),
      })),
    ),
  };
}

const json = (body: string, status = 200, type = 'application/json') =>
  new Response(body, { status, headers: { 'content-type': type } });

// A fetch that records what it was asked for and answers from a table of path -> response.
function fakeFetch(answers: Record<string, () => Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    const answer = answers[url];
    return answer === undefined
      ? json('<!doctype html><title>Ratchet</title>', 200, 'text/html')
      : answer();
  };
  return { fetchFn, calls };
}

describe('loadManifest', () => {
  it('reads a manifest of this format as ready, from /lab-pack/ with the cache bypassed', async () => {
    const manifest = await manifestOf({ 'seed.json': '{}' });
    const { fetchFn, calls } = fakeFetch({
      '/lab-pack/manifest.json': () => json(JSON.stringify(manifest)),
    });
    expect(await loadManifest(fetchFn)).toEqual({ kind: 'ready', manifest });
    expect(calls).toEqual([{ url: '/lab-pack/manifest.json', init: { cache: 'no-cache' } }]);
  });

  it.each([
    ['a 404 from the dev server or preview', () => json('not found', 404)],
    [
      "Hosting's single-page rewrite (200 text/html)",
      () => json('<!doctype html>', 200, 'text/html'),
    ],
    ['JSON that does not parse', () => json('{"format":')],
    ['a manifest of another format', () => json(JSON.stringify({ format: 'other', version: 1 }))],
    ['a JSON value that is not an object', () => json('[]')],
  ])('reads %s as not published', async (_what, answer) => {
    const { fetchFn } = fakeFetch({ '/lab-pack/manifest.json': answer });
    expect(await loadManifest(fetchFn)).toEqual({ kind: 'not-published' });
  });

  it('reads a fetch that throws as unreachable', async () => {
    const fetchFn: FetchFn = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(await loadManifest(fetchFn)).toEqual({ kind: 'unreachable' });
  });

  it('reads a body that fails mid-read as unreachable', async () => {
    const broken = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('connection lost'));
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
    const { fetchFn } = fakeFetch({ '/lab-pack/manifest.json': () => broken });
    expect(await loadManifest(fetchFn)).toEqual({ kind: 'unreachable' });
  });
});

describe('loadPackFile', () => {
  it('returns the text of a file whose bytes match the manifest', async () => {
    const manifest = await manifestOf({ 'stamps-start.json': '{"at":"x"}' });
    const { fetchFn, calls } = fakeFetch({
      '/lab-pack/stamps-start.json': () => json('{"at":"x"}'),
    });
    expect(await loadPackFile(manifest, 'stamps-start.json', fetchFn)).toEqual({
      kind: 'ready',
      text: '{"at":"x"}',
    });
    expect(calls).toEqual([{ url: '/lab-pack/stamps-start.json', init: { cache: 'no-cache' } }]);
  });

  it('reads one changed byte as a mismatch that names the file', async () => {
    const manifest = await manifestOf({ 'seed.json': '{"a":1}' });
    const { fetchFn } = fakeFetch({ '/lab-pack/seed.json': () => json('{"a":2}') });
    expect(await loadPackFile(manifest, 'seed.json', fetchFn)).toEqual({
      kind: 'mismatch',
      file: 'seed.json',
    });
  });

  it('reads a listed file the server answers with the app shell or a 404 as a mismatch', async () => {
    const manifest = await manifestOf({ 'seed.json': '{}' });
    const shell = fakeFetch({});
    expect(await loadPackFile(manifest, 'seed.json', shell.fetchFn)).toEqual({
      kind: 'mismatch',
      file: 'seed.json',
    });
    const missing = fakeFetch({ '/lab-pack/seed.json': () => json('gone', 404) });
    expect(await loadPackFile(manifest, 'seed.json', missing.fetchFn)).toEqual({
      kind: 'mismatch',
      file: 'seed.json',
    });
  });

  it('refuses to fetch a name the manifest does not list', async () => {
    const manifest = await manifestOf({ 'seed.json': '{}' });
    const { fetchFn, calls } = fakeFetch({});
    expect(await loadPackFile(manifest, '../datasets/ratchet-tickets-300.json', fetchFn)).toEqual({
      kind: 'mismatch',
      file: '../datasets/ratchet-tickets-300.json',
    });
    expect(calls).toEqual([]);
  });

  it('reads a fetch that throws as unreachable', async () => {
    const manifest = await manifestOf({ 'seed.json': '{}' });
    const fetchFn: FetchFn = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(await loadPackFile(manifest, 'seed.json', fetchFn)).toEqual({ kind: 'unreachable' });
  });
});

describe('createPackReader', () => {
  it('fetches each file once however many readers ask, and asks again after a failure', async () => {
    const manifest = await manifestOf({ 'seed.json': '{"a":1}' });
    let healthy = false;
    const calls: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      calls.push(url);
      if (!healthy) throw new TypeError('Failed to fetch');
      return json('{"a":1}');
    };
    const reader = createPackReader(manifest, fetchFn);
    await expect(reader.text('seed.json')).rejects.toMatchObject({
      name: 'PackFailure',
      state: 'unreachable',
    });
    healthy = true;
    const [first, second] = await Promise.all([reader.text('seed.json'), reader.text('seed.json')]);
    expect(first).toBe('{"a":1}');
    expect(second).toBe('{"a":1}');
    expect(await reader.text('seed.json')).toBe('{"a":1}');
    expect(calls).toHaveLength(2);
  });

  it('throws a PackFailure that names the mismatched file', async () => {
    const manifest = await manifestOf({ 'seed.json': '{"a":1}' });
    const { fetchFn } = fakeFetch({ '/lab-pack/seed.json': () => json('{"a":2}') });
    const failure = await createPackReader(manifest, fetchFn)
      .text('seed.json')
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PackFailure);
    expect(failure).toMatchObject({ state: 'mismatch', file: 'seed.json' });
  });
});
