import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createDevApiHandler,
  type DevApiRequest,
  type DevApiResponse,
  type DevApiServer,
  devResultsWriter,
} from '../../apps/web/vite/dev-results-writer.ts';

// The dev results writer is driven with plain objects: requests that carry a method, a URL as the
// /dev-api mount leaves it, headers and a body, and responses that record status, headers and
// body. Every write goes to a fresh temporary root; fixtures come from the real repo.

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SPIKE = join(REPO_ROOT, 'packages/router/test/fixtures/spike-001');
// What a browser sends with the dev page's own fetch.
const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin' };

type Headers = DevApiRequest['headers'];
type Recorded = DevApiResponse & {
  statusCode: number;
  headers: Map<string, string>;
  body: string;
};

let root: string;
it('persists a separate progress failure marker without replacing original progress', async () => {
  const original = '{"broken":true}';
  await call('POST', '/put?run=stream&file=progress', original);
  const saved = (await call('GET', '/read?run=stream&file=progress&format=json')).body;
  const marker = { complete: false, stopped: 'error Error: Invalid progress for stream' };
  const response = await call(
    'POST',
    '/put?run=stream&file=progress-failure',
    JSON.stringify(marker),
  );
  expect(response.statusCode).toBe(200);
  expect(
    JSON.parse((await call('GET', '/read?run=stream&file=progress-failure&format=json')).body),
  ).toEqual(marker);
  expect((await call('GET', '/read?run=stream&file=progress&format=json')).body).toBe(saved);
  expect(
    (
      await call('POST', '/put?run=stream&file=progress-failure', JSON.stringify(marker), {
        'sec-fetch-site': 'cross-site',
      })
    ).statusCode,
  ).toBe(403);
});
it('reads saved progress JSON with the same origin and path constraints', async () => {
  await call('POST', '/put?run=stream&file=progress', '{"done":41}');
  expect((await call('GET', '/read?run=stream&file=progress&format=json')).body).toContain('41');
  expect((await call('GET', '/read?run=stream&file=missing&format=json')).body).toBe('');
  expect((await call('GET', '/read?run=stream&file=progress&format=txt')).statusCode).toBe(400);
  expect(
    (
      await call('GET', '/read?run=stream&file=progress&format=json', undefined, {
        'sec-fetch-site': 'cross-site',
      })
    ).statusCode,
  ).toBe(403);
});
it('reads a prompt lock at request time and returns 404 before it exists', async () => {
  const handle = createDevApiHandler({ root, repoRoot: root });
  const absent = fakeResponse();
  await handle(fakeRequest('GET', '/fixture?name=prompts-lock'), absent, () => {});
  expect(absent.statusCode).toBe(404);
  mkdirSync(join(root, 'packages/router'), { recursive: true });
  writeFileSync(join(root, 'packages/router/prompts.lock.json'), '{"version":"test"}');
  const present = fakeResponse();
  await handle(fakeRequest('GET', '/fixture?name=prompts-lock'), present, () => {});
  expect(present.statusCode).toBe(200);
  expect(JSON.parse(present.body)).toEqual({ version: 'test' });
});
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ratchet-writer-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function fakeRequest(
  method: string,
  url: string,
  body: string | Uint8Array = '',
  headers: Headers = SAME_ORIGIN,
): DevApiRequest {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return {
    method,
    url,
    headers,
    async *[Symbol.asyncIterator]() {
      // Two chunks, so the handler must join them.
      const half = Math.floor(bytes.length / 2);
      if (half > 0) yield bytes.subarray(0, half);
      if (bytes.length > 0) yield bytes.subarray(half);
    },
  };
}

function fakeResponse(): Recorded {
  return {
    statusCode: 200,
    headers: new Map<string, string>(),
    body: '',
    setHeader(name: string, value: string) {
      this.headers.set(name.toLowerCase(), value);
    },
    end(body?: string) {
      this.body = body ?? '';
    },
  };
}

async function call(
  method: string,
  url: string,
  body?: string | Uint8Array,
  headers?: Headers,
): Promise<Recorded & { nextCalled: boolean }> {
  const handle = createDevApiHandler({ root, repoRoot: REPO_ROOT });
  const response = fakeResponse();
  let nextCalled = false;
  await handle(fakeRequest(method, url, body, headers), response, () => {
    nextCalled = true;
  });
  return Object.assign(response, { nextCalled });
}

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();

describe('append and read', () => {
  it('appends two posted JSON lines to <root>/probe/d21.jsonl, and read returns them', async () => {
    const posted = '{"n":1,"text":"a"}\n{"n":2,"text":"b"}\n';
    const appended = await call('POST', '/append?run=probe&file=d21', posted);
    expect(appended.statusCode).toBe(200);
    expect(filesUnder(root)).toEqual(['probe', join('probe', 'd21.jsonl')]);
    expect(readFileSync(join(root, 'probe', 'd21.jsonl'), 'utf8')).toBe(posted);

    const read = await call('GET', '/read?run=probe&file=d21');
    expect(read.statusCode).toBe(200);
    expect(read.body).toBe(posted);
    expect(read.headers.get('cache-control')).toBe('no-store');
  });

  it('appends after what is already there', async () => {
    await call('POST', '/append?run=probe&file=d21', '{"n":1}');
    await call('POST', '/append?run=probe&file=d21', '{"n":2}\n');
    expect(readFileSync(join(root, 'probe', 'd21.jsonl'), 'utf8')).toBe('{"n":1}\n{"n":2}\n');
  });

  it('keeps every line whole when appends to one file arrive together', async () => {
    // One handler, as the plugin mounts it. Node writes a large append in 512 KB pieces, so
    // without the per-file queue concurrent posts would interleave their pieces.
    const handle = createDevApiHandler({ root, repoRoot: REPO_ROOT });
    const lines = Array.from({ length: 6 }, (_, i) =>
      JSON.stringify({ n: i, pad: String(i).repeat(1024 * 1024) }),
    );
    const posts = lines.map((line) => ({
      request: fakeRequest('POST', '/append?run=probe&file=many', line),
      response: fakeResponse(),
    }));
    await Promise.all(posts.map((post) => handle(post.request, post.response, () => {})));
    expect(posts.every((post) => post.response.statusCode === 200)).toBe(true);
    const written = readFileSync(join(root, 'probe', 'many.jsonl'), 'utf8').split('\n');
    expect(written.pop()).toBe('');
    expect(written.map((line) => JSON.parse(line).n).sort((a, b) => a - b)).toEqual(
      lines.map((_, i) => i),
    );
  });

  it('reads a log nothing was appended to as empty', async () => {
    const read = await call('GET', '/read?run=probe&file=never');
    expect(read.statusCode).toBe(200);
    expect(read.body).toBe('');
  });

  it('rejects an append with one non-JSON line, and writes nothing', async () => {
    const response = await call('POST', '/append?run=probe&file=d21', '{"n":1}\nnot json\n');
    expect(response.statusCode).toBe(400);
    expect(filesUnder(root)).toEqual([]);
  });

  it('rejects an empty append, and writes nothing', async () => {
    const response = await call('POST', '/append?run=probe&file=d21', '\n');
    expect(response.statusCode).toBe(400);
    expect(filesUnder(root)).toEqual([]);
  });
});

describe('put', () => {
  it('writes one JSON document to <root>/probe/d21-results.json, replacing the last', async () => {
    await call('POST', '/put?run=probe&file=d21-results', '{"chosenBranch":null}');
    const put = await call(
      'POST',
      '/put?run=probe&file=d21-results',
      '{"chosenBranch":"x","n":[1,2]}',
    );
    expect(put.statusCode).toBe(200);
    const file = join(root, 'probe', 'd21-results.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ chosenBranch: 'x', n: [1, 2] });
    expect(filesUnder(root)).toEqual(['probe', join('probe', 'd21-results.json')]);
  });

  it('rejects a body that does not parse, and writes nothing', async () => {
    const response = await call('POST', '/put?run=probe&file=d21-results', '{"chosenBranch":');
    expect(response.statusCode).toBe(400);
    expect(filesUnder(root)).toEqual([]);
  });

  it('rejects a body that is not UTF-8, and writes nothing', async () => {
    const response = await call(
      'POST',
      '/put?run=probe&file=x',
      new Uint8Array([0x22, 0xff, 0x22]),
    );
    expect(response.statusCode).toBe(400);
    expect(filesUnder(root)).toEqual([]);
  });

  it('refuses a body over 8 MB with 413, and writes nothing', async () => {
    const big = `"${'x'.repeat(8 * 1024 * 1024)}"`;
    const response = await call('POST', '/put?run=probe&file=big', big);
    expect(response.statusCode).toBe(413);
    expect(filesUnder(root)).toEqual([]);
  });
});

describe('names', () => {
  const bad = ['../x', 'a/b', 'Probe', '', 'a'.repeat(41), '-lead', 'a.b', 'a%2Fb'];
  for (const name of bad) {
    it(`refuses ${JSON.stringify(name)} as a run or a file name with 400, and writes nothing`, async () => {
      const value = encodeURIComponent(name);
      for (const url of [
        `/append?run=${value}&file=ok`,
        `/append?run=ok&file=${value}`,
        `/put?run=${value}&file=ok`,
        `/put?run=ok&file=${value}`,
        `/read?run=${value}&file=ok`,
      ]) {
        const response = await call(url.startsWith('/read') ? 'GET' : 'POST', url, '{}');
        expect(response.statusCode).toBe(400);
      }
      expect(filesUnder(root)).toEqual([]);
    });
  }

  it('refuses a missing run or file name with 400', async () => {
    expect((await call('POST', '/append?file=ok', '{}')).statusCode).toBe(400);
    expect((await call('POST', '/put?run=ok', '{}')).statusCode).toBe(400);
    expect(filesUnder(root)).toEqual([]);
  });

  it('accepts a 40-character name', async () => {
    const name = 'a'.repeat(40);
    expect((await call('POST', `/put?run=${name}&file=${name}`, '{}')).statusCode).toBe(200);
  });
});

describe('fixtures', () => {
  it('returns the copied spike tickets file for spike-tickets', async () => {
    const response = await call('GET', '/fixture?name=spike-tickets');
    expect(response.statusCode).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.body).toBe(readFileSync(join(SPIKE, 'tickets.json'), 'utf8'));
  });

  it('returns the copied spike follow-up results for spike-followup', async () => {
    const response = await call('GET', '/fixture?name=spike-followup');
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(readFileSync(join(SPIKE, 'followup-latest.json'), 'utf8'));
  });

  it('returns 404 for an unknown fixture name', async () => {
    for (const name of [
      'nope',
      '../../package.json',
      'spike-tickets/..',
      '',
      'constructor',
      '__proto__',
    ]) {
      expect((await call('GET', `/fixture?name=${encodeURIComponent(name)}`)).statusCode).toBe(404);
    }
  });
});

describe('the rest of /dev-api', () => {
  it('answers 404 for every other path and never reaches the next handler', async () => {
    for (const url of [
      '/',
      '/nope',
      '/append/x?run=a&file=b',
      '/fixtures?name=spike-tickets',
      '/.json',
    ]) {
      const response = await call('GET', url);
      expect(response.statusCode).toBe(404);
      expect(response.nextCalled).toBe(false);
    }
  });

  it('answers 405 for the wrong method on a known path', async () => {
    expect((await call('GET', '/append?run=probe&file=d21')).statusCode).toBe(405);
    expect((await call('GET', '/put?run=probe&file=d21')).statusCode).toBe(405);
    expect((await call('POST', '/read?run=probe&file=d21', '{}')).statusCode).toBe(405);
    expect((await call('POST', '/fixture?name=spike-tickets', '{}')).statusCode).toBe(405);
    expect(filesUnder(root)).toEqual([]);
  });

  // A page on another site can POST text to localhost with no preflight, so without this check
  // any site visited during vite dev could append forged records to a run.
  it('refuses any request that is not the dev page own same-origin request, and writes nothing', async () => {
    for (const headers of [
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'none' },
      {},
    ]) {
      const append = await call('POST', '/append?run=probe&file=d21', '{"n":1}', headers);
      expect(append.statusCode).toBe(403);
      const read = await call('GET', '/read?run=probe&file=d21', undefined, headers);
      expect(read.statusCode).toBe(403);
      const fixture = await call('GET', '/fixture?name=spike-tickets', undefined, headers);
      expect(fixture.statusCode).toBe(403);
    }
    expect(existsSync(join(root, 'probe'))).toBe(false);
  });
});

describe('the plugin', () => {
  it('is named ratchet:dev-results-writer, applies only to vite dev and mounts on /dev-api', async () => {
    const plugin = devResultsWriter({ root, repoRoot: REPO_ROOT });
    expect(plugin.name).toBe('ratchet:dev-results-writer');
    expect(plugin.apply).toBe('serve');

    const mounts: { path: string; handle: Parameters<DevApiServer['middlewares']['use']>[1] }[] =
      [];
    plugin.configureServer({
      middlewares: { use: (path, handle) => mounts.push({ path, handle }) },
    });
    expect(mounts.map((m) => m.path)).toEqual(['/dev-api']);

    const response = fakeResponse();
    let nextCalled = false;
    await mounts[0]?.handle(
      fakeRequest('POST', '/put?run=probe&file=mounted', '{"ok":true}'),
      response,
      () => {
        nextCalled = true;
      },
    );
    expect(response.statusCode).toBe(200);
    expect(nextCalled).toBe(false);
    expect(JSON.parse(readFileSync(join(root, 'probe', 'mounted.json'), 'utf8'))).toEqual({
      ok: true,
    });
  });
});
