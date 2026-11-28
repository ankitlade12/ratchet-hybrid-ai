// `npm run eval` on the rig's complete synthetic recordings (plan 05-04, D-16, T-05-14): it writes the
// 17 reports, the digests and the section, and a second run on unchanged recordings writes nothing;
// --check names a changed report by its first differing JSON path and writes nothing; and a planted
// miss, a key-order difference, or a stamp whose dataset or lock hash disagrees refuses with no file
// written. Each case works in its own copy of the rig, with its own reports folder and README.
import {
  cpSync,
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type EvaluateOptions, evaluate } from '../scripts/eval.ts';
import { EVALUATION_END, EVALUATION_START } from '../scripts/evaluation-section.ts';
import { RUN_NAMES } from '../src/lab/pairs.ts';
import { writeRigRecordings } from './recordings-rig.ts';

const LOCK = 'c'.repeat(64);
const COMMIT = { head: 'f'.repeat(40), dirty: false };
// Version keys of the form the router builds: the seed's import refuses any other.
const KEYS = Object.fromEntries(
  (['triage', 'urgency', 'draft'] as const).map((group) => [
    group,
    `${group}|gemini-3.8-flash|${'a'.repeat(64)}|157|Google Chrome|modelVersion-unreported`,
  ]),
);
const README = `# Ratchet\n\n## Evaluation\n\n${EVALUATION_START}\n${EVALUATION_END}\n\n## License\n`;

const temps: string[] = [];
const temp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function edit(path: string, change: (value: Record<string, unknown>) => void): void {
  const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  change(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

// The rig, with the computer the section names and real-form version keys in every run.
let rig = '';
beforeAll(async () => {
  rig = temp('ratchet-eval-rig-');
  await writeRigRecordings(rig);
  for (const phase of ['start', 'end'])
    edit(join(rig, `stamps-${phase}.json`), (stamps) => {
      stamps.macos = '26.5.2';
      stamps.hardware = {
        'hw.model': 'Mac16,12',
        'machdep.cpu.brand_string': 'Apple M4',
        'hw.memsize': '17179869184',
      };
    });
  for (const run of RUN_NAMES)
    edit(join(rig, run, 'progress.json'), (progress) => {
      progress.versionKeys = KEYS;
    });
}, 120_000);

// One case's own recordings, reports folder and README.
function workspace(): { recordings: string; options: EvaluateOptions } {
  const root = temp('ratchet-eval-');
  const recordings = join(root, 'recordings');
  cpSync(rig, recordings, { recursive: true });
  mkdirSync(join(root, 'reports'));
  writeFileSync(join(root, 'README.md'), README);
  return {
    recordings,
    options: {
      recordings,
      reportsDir: join(root, 'reports'),
      readmePath: join(root, 'README.md'),
      liveFigure: null,
      check: false,
      lockHash: LOCK,
      sourceCommit: () => COMMIT,
    },
  };
}

// Every file eval may write, by name, with its bytes.
function snapshot(options: EvaluateOptions): Record<string, string> {
  const files: Record<string, string> = {
    'README.md': readFileSync(options.readmePath, 'utf8'),
  };
  for (const name of readdirSync(options.reportsDir).sort())
    files[name] = readFileSync(join(options.reportsDir, name), 'utf8');
  return files;
}

describe('evaluate', () => {
  it('writes the 17 reports, the digests and the section, and a second run on unchanged recordings writes nothing', async () => {
    const { options } = workspace();
    const first = await evaluate(options);
    expect(first.refusal).toBeNull();
    expect(first.ok).toBe(true);
    expect(first.written).toHaveLength(19);
    expect(first.written).toEqual(expect.arrayContaining(['digests.json', 'README.md']));
    const written = snapshot(options);
    expect(Object.keys(written)).toHaveLength(19);
    expect(written['README.md']).toContain('### Outcomes by policy');
    const second = await evaluate(options);
    expect(second).toMatchObject({ ok: true, written: [], differences: [] });
    expect(snapshot(options)).toEqual(written);
  }, 60_000);

  it('passes --check on what it wrote, and names a report changed by one byte at its first differing path, writing nothing', async () => {
    const { options } = workspace();
    await evaluate(options);
    expect(await evaluate({ ...options, check: true })).toMatchObject({
      ok: true,
      differences: [],
    });
    const path = join(options.reportsDir, 'ratchet-stream.json');
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('"misses": 0,');
    writeFileSync(path, text.replace('"misses": 0,', '"misses": 1,'));
    const before = snapshot(options);
    const check = await evaluate({ ...options, check: true });
    expect(check).toMatchObject({ ok: false, written: [], refusal: null });
    expect(check.differences).toEqual(['ratchet-stream.json differs at $.misses']);
    expect(snapshot(options)).toEqual(before);
  }, 60_000);

  it('refuses a planted miss with nothing written, naming the pairs that drifted', async () => {
    const { recordings, options } = workspace();
    const path = join(recordings, 'stream', 'records.jsonl');
    const records = readFileSync(path, 'utf8').trimEnd().split('\n');
    writeFileSync(path, `${records.filter((_, index) => index !== 2).join('\n')}\n`);
    const before = snapshot(options);
    const result = await evaluate(options);
    expect(result).toMatchObject({ ok: false, written: [] });
    expect(result.refusal).toMatch(/^drifted from the recordings: /);
    expect(result.refusal).toMatch(/ratchet x stream: 1 miss/);
    expect(snapshot(options)).toEqual(before);
  }, 60_000);

  it('refuses a home pair whose device keys come in another order, with nothing written', async () => {
    const { recordings, options } = workspace();
    const path = join(recordings, 'stream', 'records.jsonl');
    const [first = '', second = '', ...rest] = readFileSync(path, 'utf8').trimEnd().split('\n');
    writeFileSync(path, `${[second, first, ...rest].join('\n')}\n`);
    const result = await evaluate(options);
    expect(result).toMatchObject({ ok: false, written: [] });
    expect(result.refusal).toMatch(
      /ratchet x stream: device key order differs from the stream records at index 0/,
    );
    expect(snapshot(options)).toEqual({ 'README.md': README });
  }, 60_000);

  it('refuses stamps whose dataset hash disagrees with the release files, with nothing written', async () => {
    const { recordings, options } = workspace();
    edit(join(recordings, 'stamps-start.json'), (stamps) => {
      stamps.datasetHash = 'd'.repeat(64);
    });
    const result = await evaluate(options);
    expect(result).toMatchObject({ ok: false, written: [] });
    expect(result.refusal).toContain(
      'stamps-start.json: the release files differ from its datasetHash',
    );
    expect(snapshot(options)).toEqual({ 'README.md': README });
  }, 60_000);

  it('refuses recordings made under another prompts lock, and a missing stamp, with nothing written', async () => {
    const { recordings, options } = workspace();
    const other = await evaluate({ ...options, lockHash: 'e'.repeat(64) });
    expect(other.refusal).toContain(
      'stamps-start.json: the prompts lock differs from its lockHash',
    );
    rmSync(join(recordings, 'stamps-end.json'));
    const missing = await evaluate(options);
    expect(missing.refusal).toContain('stamps-end.json is missing');
    expect(snapshot(options)).toEqual({ 'README.md': README });
    expect(existsSync(join(options.reportsDir, 'digests.json'))).toBe(false);
  }, 60_000);

  it('keeps the source commit while the pairs and the sample inbox are unchanged', async () => {
    const { options } = workspace();
    await evaluate(options);
    const digests = readFileSync(join(options.reportsDir, 'digests.json'), 'utf8');
    await evaluate({ ...options, sourceCommit: () => ({ head: '1'.repeat(40), dirty: true }) });
    expect(readFileSync(join(options.reportsDir, 'digests.json'), 'utf8')).toBe(digests);
  }, 60_000);
});
