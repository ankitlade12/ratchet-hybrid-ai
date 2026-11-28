// The replay pack's publish gate (plan 05-04, D-03, D-04, T-05-04): Hosting may upload a lab-pack/
// file only when the committed approval record lists exactly the uploaded lab-pack/ files with the
// same SHA-256, and the uploaded manifest's. While that record is committed, a build with no pack is
// refused too: deploying it would take the live replay data down with every other gate green. The
// gate reads the real upload list, firebase-tools' own listFiles over firebase.json's ignore list,
// so an ignored path never counts, and it refuses, with or without a pack, any upload outside
// lab-pack/ that holds the bytes of the private replay data. Every failure names paths only. Fixtures are temp folders; no approval record is ever written in
// the repo here (D-04: only the user's approval writes one).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { emulatorConfig } from '../../scripts/check-hosting-emulator.ts';
import {
  APPROVAL_FILE,
  approvalFor,
  checkLabPack,
  privateHashesOf,
  writeApproval,
} from '../../scripts/gate-lab-pack.ts';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const config = JSON.parse(readFileSync(join(REPO, 'firebase.json'), 'utf8')) as {
  hosting: { ignore: string[]; predeploy: string[]; rewrites: unknown; headers: unknown };
};
const IGNORE = config.hosting.ignore;
const AT = '2026-11-28T12:00:00.000Z';
const sha256 = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'lab-pack-gate-'));
  temps.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

// A private datasets file, and the sample inbox, whose bytes may never be uploaded outside lab-pack/.
const PRIVATE = '{"tickets":[{"id":"R001","body":"a private ticket"}]}\n';
const SEED = '{"format":"ratchet-example-bank","examples":[{"inputText":"a private ticket"}]}\n';
const PRIVATE_HASHES = new Set([sha256(PRIVATE), sha256(SEED)]);

// A production build: the app, and the datasets Vite copies from public/, which Hosting ignores.
const APP = {
  'index.html': '<div id="app"></div>',
  'sw.js': 'self.addEventListener("fetch", () => {});',
  'assets/index-abc.js': 'console.log("app");',
  'datasets/ratchet-tickets-300.json': PRIVATE,
};

// A pack whose manifest lists its files with their sizes and hashes, as scripts/lab-pack.ts writes it.
function pack(
  files: Record<string, string> = { 'ratchet-tickets-300.json': PRIVATE, 'seed.json': SEED },
) {
  const entries = Object.entries(files)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, text]) => ({ name, bytes: Buffer.byteLength(text), sha256: sha256(text) }));
  const manifest = `${JSON.stringify({
    format: 'ratchet-lab-pack',
    version: 1,
    datasetHash: 'a'.repeat(64),
    lockHash: 'b'.repeat(64),
    files: entries,
  })}\n`;
  return Object.fromEntries([
    ['lab-pack/manifest.json', manifest],
    ...Object.entries(files).map(([name, text]) => [`lab-pack/${name}`, text]),
  ]);
}

const check = (dist: string, approval: unknown) =>
  checkLabPack({ dist, ignore: IGNORE, approval, privateHashes: PRIVATE_HASHES });
const failures = (lines: readonly string[]) => lines.filter((line) => line.startsWith('FAIL '));

// Every failure line any case printed, for the paths-only check.
const printed: string[] = [];
function checked(dist: string, approval: unknown) {
  const result = check(dist, approval);
  printed.push(...failures(result.lines));
  return result;
}

describe('checkLabPack', () => {
  it('passes a build with no replay pack and no approval record, though Vite copied the datasets into it: Hosting ignores them', () => {
    const result = checked(folder(APP), null);
    expect(result.ok).toBe(true);
    expect(result.lines).toContain('PASS gate-lab-pack: no replay pack in this build');
  });

  // A build made without RATCHET_PUBLISH_LAB_PACK=1 carries no pack. While the record says publish,
  // Hosting would replace the live site with one that has none, and nothing else would object.
  it('fails a build with no replay pack while the approval record is committed, and says how to go on', () => {
    const approval = approvalFor(folder({ ...APP, ...pack() }), { ignore: IGNORE, approvedAt: AT });
    const result = checked(folder(APP), approval);
    expect(result.ok).toBe(false);
    expect(failures(result.lines)).toEqual([
      `FAIL ${APPROVAL_FILE} is committed but this build carries no replay pack, so deploying it would unpublish the lab’s replay data: build with RATCHET_PUBLISH_LAB_PACK=1, or remove ${APPROVAL_FILE} in a commit if unpublishing is intended`,
    ]);
    expect(result.lines.some((line) => line.startsWith('PASS'))).toBe(false);
  });

  // A file that is there but is no approval record (readApproval gives {} for one that isn't JSON)
  // is still the committed file: it is fixed or removed, never read as a choice to unpublish.
  it.each([
    ['a file that is not JSON', {}],
    ['a decision other than publish', { format: 'ratchet-lab-pack-approval', decision: 'not yet' }],
  ])('fails a build with no replay pack while the committed file is %s', (_name, record) => {
    const result = checked(folder(APP), record);
    expect(result.ok).toBe(false);
    expect(failures(result.lines)).toHaveLength(1);
    expect(failures(result.lines)[0]).toContain(`${APPROVAL_FILE} is committed but this build`);
  });

  it('names the private data copied outside lab-pack/ and the committed record, in that order, for a build with no pack', () => {
    const approval = approvalFor(folder({ ...APP, ...pack() }), { ignore: IGNORE, approvedAt: AT });
    const result = checked(folder({ ...APP, 'assets/data-x1.json': PRIVATE }), approval);
    expect(failures(result.lines)).toEqual([
      'FAIL assets/data-x1.json holds the bytes of private replay data outside lab-pack/',
      expect.stringContaining(`FAIL ${APPROVAL_FILE} is committed but this build`),
    ]);
  });

  it('passes a pack the approval record lists file for file, with the same SHA-256 and the manifest’s', () => {
    const dist = folder({ ...APP, ...pack() });
    const result = checked(dist, approvalFor(dist, { ignore: IGNORE, approvedAt: AT }));
    expect(result).toEqual({
      ok: true,
      lines: ['PASS gate-lab-pack: 3 replay pack files match the approval record'],
    });
  });

  it('fails a pack file changed by one byte, naming it', () => {
    const dist = folder({ ...APP, ...pack() });
    const approval = approvalFor(dist, { ignore: IGNORE, approvedAt: AT });
    writeFileSync(join(dist, 'lab-pack/seed.json'), SEED.replace('a private', 'b private'));
    const result = checked(dist, approval);
    expect(result.ok).toBe(false);
    expect(failures(result.lines)).toEqual([
      'FAIL lab-pack/seed.json differs from the approval record',
    ]);
  });

  it('fails a lab-pack file the record doesn’t list, and a listed one that isn’t uploaded', () => {
    const dist = folder({ ...APP, ...pack() });
    const approval = approvalFor(dist, { ignore: IGNORE, approvedAt: AT });
    writeFileSync(join(dist, 'lab-pack/extra.json'), '{}\n');
    rmSync(join(dist, 'lab-pack/seed.json'));
    expect(failures(checked(dist, approval).lines)).toEqual([
      'FAIL lab-pack/extra.json is uploaded but the approval record does not list it',
      'FAIL lab-pack/seed.json is in the approval record but not uploaded',
    ]);
  });

  it('fails a pack with no approval record', () => {
    const result = checked(folder({ ...APP, ...pack() }), null);
    expect(result.ok).toBe(false);
    expect(failures(result.lines)).toEqual([
      `FAIL ${APPROVAL_FILE} is missing: a build that carries the replay pack needs the approval record`,
    ]);
  });

  it('fails a record whose manifest SHA-256 differs from the uploaded manifest’s', () => {
    const dist = folder({ ...APP, ...pack() });
    const approval = approvalFor(dist, { ignore: IGNORE, approvedAt: AT });
    expect(failures(checked(dist, { ...approval, manifestSha256: '0'.repeat(64) }).lines)).toEqual([
      'FAIL lab-pack/manifest.json is not the manifest the approval record names',
    ]);
  });

  it.each([
    ['another format', { format: 'something-else' }],
    ['another version', { version: 2 }],
    ['a decision other than publish', { decision: 'not yet' }],
    ['no approval time', { approvedAt: 'soon' }],
    ['a file entry without a hash', { files: [{ path: 'lab-pack/seed.json' }] }],
  ])('fails a record that isn’t an approval: %s', (_name, change) => {
    const dist = folder({ ...APP, ...pack() });
    const approval = approvalFor(dist, { ignore: IGNORE, approvedAt: AT });
    expect(failures(checked(dist, { ...approval, ...change }).lines)).toEqual([
      `FAIL ${APPROVAL_FILE} is not an approval record`,
    ]);
  });

  it('fails the private data copied under another name outside lab-pack/, with or without a pack', () => {
    const copied = folder({ ...APP, 'assets/data-x1.json': PRIVATE, 'notes/inbox.txt': SEED });
    expect(failures(checked(copied, null).lines)).toEqual([
      'FAIL assets/data-x1.json holds the bytes of private replay data outside lab-pack/',
      'FAIL notes/inbox.txt holds the bytes of private replay data outside lab-pack/',
    ]);
    const dist = folder({ ...APP, ...pack(), 'assets/data-x1.json': PRIVATE });
    const approval = approvalFor(dist, { ignore: IGNORE, approvedAt: AT });
    expect(failures(checked(dist, approval).lines)).toEqual([
      'FAIL assets/data-x1.json holds the bytes of private replay data outside lab-pack/',
    ]);
  });

  it('counts only what Hosting uploads: an ignored file under lab-pack/ is no pack file', () => {
    const dist = folder({ ...APP, ...pack(), 'lab-pack/.notes': 'not uploaded' });
    const approval = approvalFor(dist, { ignore: IGNORE, approvedAt: AT });
    expect(approval.files.map((file) => file.path)).not.toContain('lab-pack/.notes');
    expect(checked(dist, approval).ok).toBe(true);
  });

  it('prints paths only: no failure line holds a SHA-256 or any file’s text', () => {
    expect(printed.length).toBeGreaterThan(5);
    for (const line of printed) {
      expect(line).not.toMatch(/[0-9a-f]{64}/);
      expect(line).not.toContain('private ticket');
    }
  });
});

describe('approvalFor', () => {
  it('lists every uploaded lab-pack path with its SHA-256, and the manifest’s SHA-256', () => {
    const files = pack();
    const dist = folder({ ...APP, ...files });
    expect(approvalFor(dist, { ignore: IGNORE, approvedAt: AT })).toEqual({
      format: 'ratchet-lab-pack-approval',
      version: 1,
      approvedAt: AT,
      decision: 'publish',
      manifestSha256: sha256(files['lab-pack/manifest.json'] ?? ''),
      files: Object.keys(files)
        .sort()
        .map((path) => ({ path, sha256: sha256(files[path] ?? '') })),
    });
  });

  it('is written by writeApproval only for a pack that matches its own manifest', () => {
    const dist = folder({ ...APP, ...pack() });
    const out = join(folder({}), APPROVAL_FILE);
    writeApproval(dist, out, { ignore: IGNORE, approvedAt: AT });
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(
      approvalFor(dist, { ignore: IGNORE, approvedAt: AT }),
    );
    expect(() =>
      writeApproval(folder(APP), join(folder({}), APPROVAL_FILE), {
        ignore: IGNORE,
        approvedAt: AT,
      }),
    ).toThrow('no replay pack in this build');
    const broken = folder({ ...APP, ...pack() });
    writeFileSync(join(broken, 'lab-pack/seed.json'), '{}\n');
    expect(() =>
      writeApproval(broken, join(folder({}), APPROVAL_FILE), { ignore: IGNORE, approvedAt: AT }),
    ).toThrow('lab-pack/seed.json does not match the manifest');
  });
});

describe('privateHashesOf', () => {
  it('hashes every non-empty file under the datasets folder, nested or not, and adds the sample inbox’s', () => {
    const datasets = folder({
      'ratchet-tickets-300.json': PRIVATE,
      'recordings/stream/records.jsonl': '{"key":"k"}\n',
      'empty.txt': '',
    });
    const digests = join(
      folder({
        'digests.json': JSON.stringify({ seed: { name: 'seed.json', sha256: sha256(SEED) } }),
      }),
      'digests.json',
    );
    expect(privateHashesOf({ datasets, digests })).toEqual(
      new Set([sha256(PRIVATE), sha256('{"key":"k"}\n'), sha256(SEED)]),
    );
    expect(privateHashesOf({ datasets, digests: join(datasets, 'none.json') })).toEqual(
      new Set([sha256(PRIVATE), sha256('{"key":"k"}\n')]),
    );
  });
});

describe('the gate in the Hosting predeploy', () => {
  it('runs after gate-hosting-artifacts.ts, and both after the build', () => {
    const steps = config.hosting.predeploy;
    const build = steps.indexOf('npm run build -w apps/web');
    const artifacts = steps.indexOf('node scripts/gate-hosting-artifacts.ts');
    const gate = steps.indexOf('node scripts/gate-lab-pack.ts apps/web/dist');
    expect(build).toBeGreaterThan(0);
    expect(artifacts).toBeGreaterThan(build);
    expect(gate).toBeGreaterThan(artifacts);
  });

  it('its CLI refuses a build with a pack the record doesn’t name, and follows the committed record for a build without one', () => {
    const run = (dist: string) =>
      spawnSync(process.execPath, [join(REPO, 'scripts/gate-lab-pack.ts'), dist], {
        cwd: REPO,
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        encoding: 'utf8',
      });
    // The committed record decides a build with no pack: while it stands, the build would
    // unpublish the lab's replay data and fails; once a commit removes it, the same build passes.
    const without = run(folder(APP));
    if (existsSync(join(REPO, APPROVAL_FILE))) {
      expect(without.status).toBe(1);
      expect(without.stderr).toContain(
        `FAIL ${APPROVAL_FILE} is committed but this build carries no replay pack`,
      );
    } else {
      expect(without.status).toBe(0);
      expect(without.stdout).toContain('PASS gate-lab-pack: no replay pack in this build');
    }
    const withPack = run(folder({ ...APP, ...pack() }));
    expect(withPack.status).toBe(1);
    expect(withPack.stderr).toMatch(/^FAIL /m);
  });
});

describe('the Hosting emulator’s config', () => {
  it('copies firebase.json’s ignore list, rewrites and headers verbatim, with the dist as public, port 4304 and no UI', () => {
    expect(emulatorConfig(config, 'apps/web/dist-05-04', 4304)).toEqual({
      hosting: {
        public: 'apps/web/dist-05-04',
        ignore: config.hosting.ignore,
        rewrites: config.hosting.rewrites,
        headers: config.hosting.headers,
      },
      emulators: {
        hosting: { host: '127.0.0.1', port: 4304 },
        ui: { enabled: false },
        singleProjectMode: true,
      },
    });
  });
});
