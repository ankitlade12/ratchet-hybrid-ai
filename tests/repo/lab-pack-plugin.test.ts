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
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  carriesPack,
  copyLabPack,
  createLabPackHandler,
  type LabPackRequest,
  type LabPackResponse,
  labPack,
  readVerifiedPack,
} from '../../apps/web/vite/lab-pack.ts';
import {
  isPackManifest,
  MANIFEST_FILE,
  type PackManifest,
  verifyPackEntry,
} from '../../packages/router/src/lab/pack.ts';
import { buildLabPack } from '../../scripts/lab-pack.ts';

// The replay pack's builder and its Vite plugin (plan 05-01, D-01 to D-03, T-05-11). Every case
// builds its own pack into a temp folder through buildLabPack({ out }), never the git-ignored
// apps/web/lab-pack/, so a clean checkout passes. The plugin is driven with plain objects, as the
// dev results writer's tests drive theirs.

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const DATASETS = join(REPO, 'apps/web/public/datasets');
const temps: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'lab-pack-'));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

let template = '';
let manifest: PackManifest;
// The shared pack outlives each case's own temp folders, which afterEach removes.
beforeAll(async () => {
  template = mkdtempSync(join(tmpdir(), 'lab-pack-shared-'));
  manifest = await buildLabPack({ out: template });
}, 60_000);
afterAll(() => rmSync(template, { recursive: true, force: true }));

// A fresh copy of the built pack a case may damage.
async function pack(): Promise<string> {
  const dir = temp();
  await buildLabPack({ out: dir });
  return dir;
}

describe('buildLabPack', () => {
  it('copies the release documents, both stamps and the seven runs byte for byte under flat names', () => {
    const names = manifest.files.map((entry) => entry.name);
    expect(names).toEqual(
      [
        'frozen-30.json',
        'ratchet-tickets-300.json',
        'run-cloud-progress.json',
        'run-cloud-records.jsonl',
        'run-frozen-progress.json',
        'run-frozen-records.jsonl',
        'run-inattentive-progress.json',
        'run-inattentive-records.jsonl',
        'run-shuffled-progress.json',
        'run-shuffled-records.jsonl',
        'run-stream-progress.json',
        'run-stream-records.jsonl',
        'run-stream-repeat-progress.json',
        'run-stream-repeat-records.jsonl',
        'run-zeroshot-progress.json',
        'run-zeroshot-records.jsonl',
        'stamps-end.json',
        'stamps-start.json',
      ].sort(),
    );
    const source = (name: string) =>
      name.startsWith('run-')
        ? join(
            DATASETS,
            'recordings',
            name.replace(/^run-(.+)-(progress|records)\.(json|jsonl)$/, '$1/$2.$3'),
          )
        : name.startsWith('stamps-')
          ? join(DATASETS, 'recordings', name)
          : join(DATASETS, name);
    for (const entry of manifest.files)
      expect(
        readFileSync(join(template, entry.name)).equals(readFileSync(source(entry.name))),
        entry.name,
      ).toBe(true);
  });

  it('lists every file with its size and SHA-256, and the stamps’ dataset and lock hashes', async () => {
    expect(isPackManifest(manifest)).toBe(true);
    for (const entry of manifest.files) {
      const bytes = new Uint8Array(readFileSync(join(template, entry.name))).buffer;
      expect(await verifyPackEntry(entry, bytes), entry.name).toBe(true);
    }
    const stamps = JSON.parse(readFileSync(join(template, 'stamps-start.json'), 'utf8')) as {
      datasetHash: string;
      lockHash: string;
    };
    expect(manifest).toMatchObject({ datasetHash: stamps.datasetHash, lockHash: stamps.lockHash });
  });

  it('keeps the dataset’s notes, the night log and the relabel log out of the pack', () => {
    const present = readdirSync(template);
    for (const name of ['night-log.json', 'DATASET.md', 'relabel-log.json'])
      expect(present).not.toContain(name);
    expect(present.some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('writes the same bytes each time, so builds that run at once agree', async () => {
    const again = temp();
    await buildLabPack({ out: again });
    expect(readFileSync(join(again, MANIFEST_FILE), 'utf8')).toBe(
      readFileSync(join(template, MANIFEST_FILE), 'utf8'),
    );
  });

  it('refuses a folder inside apps/web/public, which every build copies', async () => {
    await expect(buildLabPack({ out: join(REPO, 'apps/web/public/lab-pack') })).rejects.toThrow(
      'must not be inside apps/web/public',
    );
    expect(existsSync(join(REPO, 'apps/web/public/lab-pack'))).toBe(false);
  });

  it('refuses sources it cannot read, naming the file and no path', async () => {
    const empty = temp();
    await expect(buildLabPack({ out: temp(), datasets: empty })).rejects.toThrow(
      'lab-pack: ratchet-tickets-300.json could not be read from the datasets folder',
    );
  });
});

describe('the plugin’s build part', () => {
  const resolved = (mode: string, outDir: string) => ({
    mode,
    root: '/nowhere',
    build: { outDir },
  });
  type Hooks = {
    configResolved(config: unknown): void;
    writeBundle(): Promise<void>;
  };
  const plugin = (packDir: string, env: Record<string, string | undefined> = {}) =>
    labPack({ packDir, env }) as unknown as Hooks;

  it('carries the pack in a test build, in a flagged build, and in no other', () => {
    expect(carriesPack('test', {})).toBe(true);
    expect(carriesPack('production', { RATCHET_PUBLISH_LAB_PACK: '1' })).toBe(true);
    expect(carriesPack('production', {})).toBe(false);
    expect(carriesPack('production', { RATCHET_PUBLISH_LAB_PACK: '0' })).toBe(false);
    expect(carriesPack('production', { RATCHET_PUBLISH_LAB_PACK: 'true' })).toBe(false);
  });

  it('copies the manifest and exactly the files it lists into a test build’s lab-pack/', async () => {
    const dir = await pack();
    writeFileSync(join(dir, 'stray.json'), '{}');
    const out = temp();
    const hooks = plugin(dir);
    hooks.configResolved(resolved('test', out));
    await hooks.writeBundle();
    expect(readdirSync(join(out, 'lab-pack')).sort()).toEqual(
      [MANIFEST_FILE, ...manifest.files.map((entry) => entry.name)].sort(),
    );
    expect(readFileSync(join(out, 'lab-pack', MANIFEST_FILE), 'utf8')).toBe(
      readFileSync(join(dir, MANIFEST_FILE), 'utf8'),
    );
  }, 60_000);

  it('copies nothing in a production build without the flag, and the pack with it', async () => {
    const dir = await pack();
    const plain = temp();
    const hooks = plugin(dir);
    hooks.configResolved(resolved('production', plain));
    await hooks.writeBundle();
    expect(existsSync(join(plain, 'lab-pack'))).toBe(false);
    const flagged = temp();
    const publishing = plugin(dir, { RATCHET_PUBLISH_LAB_PACK: '1' });
    publishing.configResolved(resolved('production', flagged));
    await publishing.writeBundle();
    expect(existsSync(join(flagged, 'lab-pack', MANIFEST_FILE))).toBe(true);
  }, 60_000);

  it('throws when it is asked to carry a pack and there is no pack folder', async () => {
    const hooks = plugin(join(temp(), 'missing'), { RATCHET_PUBLISH_LAB_PACK: '1' });
    hooks.configResolved(resolved('production', temp()));
    await expect(hooks.writeBundle()).rejects.toThrow('lab-pack: manifest.json is missing');
  });

  it('throws when the manifest is not a pack manifest', async () => {
    const dir = temp();
    writeFileSync(join(dir, MANIFEST_FILE), '{"format":"other"}');
    await expect(readVerifiedPack(dir)).rejects.toThrow(
      'lab-pack: manifest.json is not a pack manifest',
    );
  });

  it('throws, naming the file, when one file’s bytes changed or one is gone', async () => {
    const changed = await pack();
    const path = join(changed, 'run-stream-progress.json');
    writeFileSync(path, `${readFileSync(path, 'utf8')} `);
    await expect(copyLabPack(changed, temp())).rejects.toThrow(
      'lab-pack: run-stream-progress.json does not match the manifest',
    );
    const gone = await pack();
    rmSync(join(gone, 'stamps-end.json'));
    await expect(copyLabPack(gone, temp())).rejects.toThrow(
      'lab-pack: stamps-end.json is missing from the pack folder',
    );
  }, 60_000);
});

describe('the dev server’s middleware (T-05-11)', () => {
  type Recorded = LabPackResponse & {
    statusCode: number;
    headers: Map<string, string>;
    body: string;
  };
  const response = (): Recorded => {
    const recorded: Recorded = {
      statusCode: 200,
      headers: new Map(),
      body: '',
      setHeader(name, value) {
        recorded.headers.set(name.toLowerCase(), String(value));
      },
      end(body) {
        recorded.body = body === undefined ? '' : String(body);
      },
    };
    return recorded;
  };
  async function call(dir: string, url: string, method = 'GET') {
    const handler = createLabPackHandler(dir);
    const res = response();
    let passedOn = false;
    await handler({ url, method } as LabPackRequest, res, () => {
      passedOn = true;
    });
    return { res, passedOn };
  }

  it('serves a name the manifest lists with its content type', async () => {
    const { res } = await call(template, '/ratchet-tickets-300.json');
    expect(res.statusCode).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.body).toBe(readFileSync(join(template, 'ratchet-tickets-300.json'), 'utf8'));
    const records = await call(template, '/run-stream-records.jsonl');
    expect(records.res.headers.get('content-type')).toBe('application/x-ndjson');
    expect(records.res.body.length).toBeGreaterThan(1000);
    const first = await call(template, `/${MANIFEST_FILE}?cache=bypass`);
    expect(first.res.statusCode).toBe(200);
    expect(isPackManifest(JSON.parse(first.res.body))).toBe(true);
    expect(first.res.headers.get('cache-control')).toBe('no-cache');
  });

  it.each([
    ['a name the manifest does not list', '/other.json'],
    ['a name with a dot in its stem', '/a.b.json'],
    ['a dotfile', '/.hidden.json'],
    ['a name with a path separator', '/sub/seed.json'],
    ['a parent folder', '/../manifest.json'],
    ['an encoded parent folder', '/%2e%2e%2fmanifest.json'],
    ['an encoded separator', '/..%2Fmanifest.json'],
    ['a backslash', '/..%5Cmanifest.json'],
    ['a name that does not decode', '/%E0%A4%A.json'],
    ['the folder', '/'],
    ['no name at all', ''],
    ['a file of another type', '/manifest.js'],
  ])('answers 404 to %s', async (_what, url) => {
    const { res } = await call(template, url);
    expect(res.statusCode).toBe(404);
    expect(res.body).toBe('');
  });

  it('never serves a file the manifest does not list, though it sits in the folder', async () => {
    const dir = await pack();
    writeFileSync(join(dir, 'secret.json'), '{"secret":true}');
    const { res } = await call(dir, '/secret.json');
    expect(res.statusCode).toBe(404);
    expect(res.body).toBe('');
  }, 60_000);

  it('answers 404 everywhere when there is no pack or its manifest is not one', async () => {
    expect((await call(join(temp(), 'missing'), '/manifest.json')).res.statusCode).toBe(404);
    const dir = temp();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, MANIFEST_FILE), '<!doctype html>');
    expect((await call(dir, '/manifest.json')).res.statusCode).toBe(404);
  });

  it('answers only GET and HEAD, and gives HEAD no body', async () => {
    expect((await call(template, '/manifest.json', 'POST')).res.statusCode).toBe(404);
    expect((await call(template, '/manifest.json', 'PUT')).res.statusCode).toBe(404);
    const head = await call(template, '/manifest.json', 'HEAD');
    expect(head.res.statusCode).toBe(200);
    expect(head.res.body).toBe('');
  });

  it('is mounted at /lab-pack by the plugin, and only while serving', () => {
    const mounted: string[] = [];
    const hooks = labPack({ packDir: template, env: {} }) as unknown as {
      configureServer(server: unknown): void;
    };
    hooks.configureServer({
      middlewares: {
        use(path: string) {
          mounted.push(path);
        },
      },
    });
    expect(mounted).toEqual(['/lab-pack']);
  });
});
