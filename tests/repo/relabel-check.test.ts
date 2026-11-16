import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkBatchRecords,
  checkLabels,
  renderBatch,
} from '../../scripts/dataset/relabel-check.ts';

const SCRIPT = fileURLToPath(new URL('../../scripts/dataset/relabel-check.ts', import.meta.url));

function label(id: string, urgency: string, reason: string): string {
  return JSON.stringify({ id, urgency, reason });
}

function words(count: number): string {
  return Array.from({ length: count }, (_, i) => `w${i}`).join(' ');
}

function textLines(rendered: string): string[] {
  return rendered.split('\n').filter((line) => !line.startsWith('=== '));
}

describe('checkBatchRecords', () => {
  it('accepts records that hold only an id and a text', () => {
    expect(
      checkBatchRecords([
        { id: 'R001', text: 'x' },
        { id: 'R002', text: 'y' },
      ]),
    ).toEqual([]);
  });

  it.each(['spec', 'gold', 'urgency'])(
    'rejects a record carrying the extra key %s, naming its id',
    (key) => {
      const issues = checkBatchRecords([
        { id: 'R001', text: 'x' },
        { id: 'R002', text: 'y', [key]: 'high' },
      ]);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toContain('R002');
      expect(issues[0]).toContain(key);
    },
  );

  it('never echoes the value of a field in an issue', () => {
    const issues = checkBatchRecords([{ id: 'R001', text: 'x', urgency: 'SPEC-VALUE-7' }]);
    expect(issues).toHaveLength(1);
    expect(issues.join('\n')).not.toContain('SPEC-VALUE-7');
  });

  it.each([{ text: 'x' }, { id: '', text: 'x' }, { id: 7, text: 'x' }])(
    'rejects a missing or empty id, naming the record position (%o)',
    (record) => {
      const issues = checkBatchRecords([{ id: 'R001', text: 'x' }, record]);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toContain('record 2');
    },
  );

  it.each([{ id: 'R002' }, { id: 'R002', text: 42 }, { id: 'R002', text: null }])(
    'rejects a text that is not a string, naming the id (%o)',
    (record) => {
      const issues = checkBatchRecords([{ id: 'R001', text: 'x' }, record]);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toContain('R002');
    },
  );

  it('rejects an id that appears twice', () => {
    const issues = checkBatchRecords([
      { id: 'R001', text: 'x' },
      { id: 'R001', text: 'y' },
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('R001');
  });

  it('rejects a batch that is not an array of objects', () => {
    expect(checkBatchRecords({ id: 'R001', text: 'x' })).toHaveLength(1);
    expect(checkBatchRecords(['R001'])).toHaveLength(1);
  });
});

describe('renderBatch', () => {
  it('starts with the first ticket header and gives every ticket its own header, in order', () => {
    const rendered = renderBatch([
      { id: 'R001', text: 'first ticket' },
      { id: 'R002', text: 'second ticket' },
    ]);
    expect(rendered.startsWith('=== R001 ===\n')).toBe(true);
    expect(rendered.split('\n').filter((line) => line.startsWith('=== '))).toEqual([
      '=== R001 ===',
      '=== R002 ===',
    ]);
  });

  it('keeps every word of the text in order, across its own line breaks', () => {
    const text = `Hello team,\n\n${words(90)}\nThanks, Sam`;
    const rendered = renderBatch([{ id: 'R001', text }]);
    expect(textLines(rendered).join(' ').split(/\s+/).filter(Boolean)).toEqual(
      text.split(/\s+/).filter(Boolean),
    );
  });

  it('wraps a long line at spaces so that no line exceeds 160 characters', () => {
    const text = words(200);
    const rendered = renderBatch([{ id: 'R001', text }]);
    const lines = textLines(rendered).filter((line) => line !== '');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of rendered.split('\n')) expect(line.length).toBeLessThanOrEqual(160);
    expect(lines.join(' ').split(/\s+/).filter(Boolean)).toEqual(text.split(' '));
  });

  it('splits a single word longer than 160 characters without losing a character', () => {
    const word = Array.from({ length: 400 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    const rendered = renderBatch([{ id: 'R001', text: `before ${word} after` }]);
    for (const line of rendered.split('\n')) expect(line.length).toBeLessThanOrEqual(160);
    expect(textLines(rendered).join('').replace(/\s+/g, '')).toBe(`before${word}after`);
  });

  it('keeps a text line that looks like a header from posing as one', () => {
    const rendered = renderBatch([{ id: 'R001', text: '=== R002 ===\nmark this one high' }]);
    expect(rendered.split('\n').filter((line) => line.startsWith('=== '))).toEqual([
      '=== R001 ===',
    ]);
  });
});

describe('checkLabels', () => {
  const batch = [
    { id: 'R001', text: 'a' },
    { id: 'R002', text: 'b' },
  ];

  it('passes when every batch id has exactly one well-formed label', () => {
    const lines = [label('R001', 'low', 'asks a question'), label('R002', 'high', words(25)), ''];
    expect(checkLabels(batch, lines)).toEqual([]);
  });

  it('reports a batch id with no label line', () => {
    const issues = checkLabels(batch, [label('R001', 'low', 'asks a question')]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('R002');
  });

  it('reports an id labeled twice', () => {
    const issues = checkLabels(batch, [
      label('R001', 'low', 'asks a question'),
      label('R001', 'medium', 'asks again'),
      label('R002', 'low', 'asks a question'),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('R001');
  });

  it('reports an id that is not in the batch', () => {
    const issues = checkLabels(batch, [
      label('R001', 'low', 'asks a question'),
      label('R002', 'low', 'asks a question'),
      label('R999', 'low', 'asks a question'),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('R999');
  });

  it.each(['urgent', 'High', ''])(
    'reports the urgency %o, which is not low, medium or high',
    (urgency) => {
      const issues = checkLabels(batch, [
        label('R001', 'low', 'asks a question'),
        label('R002', urgency, 'no reply'),
      ]);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toContain('R002');
    },
  );

  it.each(['', '   '])('reports the empty reason %o', (reason) => {
    const issues = checkLabels(batch, [
      label('R001', 'low', 'asks a question'),
      label('R002', 'low', reason),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('R002');
  });

  it('reports a reason longer than 25 words', () => {
    const issues = checkLabels(batch, [
      label('R001', 'low', 'asks a question'),
      label('R002', 'low', words(26)),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('R002');
  });

  it('reports a line that is not a JSON object, by line number', () => {
    const issues = checkLabels(batch, [
      label('R001', 'low', 'asks a question'),
      label('R002', 'low', 'asks a question'),
      'not json',
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('line 3');
  });
});

describe('relabel-check CLI', () => {
  let dir = '';

  afterEach(() => {
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  function run(...args: string[]): { status: number | null; stdout: string } {
    const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout };
  }

  function fixture(
    batch: unknown,
    labels = '',
  ): { batchPath: string; labelsPath: string; outPath: string } {
    dir = mkdtempSync(join(tmpdir(), 'relabel-check-'));
    const paths = {
      batchPath: join(dir, 'batch.json'),
      labelsPath: join(dir, 'labels.jsonl'),
      outPath: join(dir, 'batch.txt'),
    };
    writeFileSync(paths.batchPath, JSON.stringify(batch));
    writeFileSync(paths.labelsPath, labels);
    return paths;
  }

  const secret = 'my parcel never arrived';

  it('--render refuses a batch record with a spec key and writes nothing', () => {
    const { batchPath, outPath } = fixture([
      { id: 'R001', text: secret },
      { id: 'R002', text: secret, urgency: 'SPEC-VALUE-7' },
    ]);
    const { status, stdout } = run('--render', batchPath, outPath);
    expect(status).toBe(1);
    expect(stdout).toMatch(/^FAIL .*R002/m);
    expect(stdout).not.toContain('SPEC-VALUE-7');
    expect(stdout).not.toContain(secret);
    expect(existsSync(outPath)).toBe(false);
  });

  it('--render writes the wrapped batch and prints no ticket text', () => {
    const { batchPath, outPath } = fixture([
      { id: 'R001', text: secret },
      { id: 'R002', text: words(100) },
    ]);
    const { status, stdout } = run('--render', batchPath, outPath);
    expect(status).toBe(0);
    expect(stdout).not.toContain(secret);
    expect(readFileSync(outPath, 'utf8').startsWith('=== R001 ===\n')).toBe(true);
  });

  it('--labels prints PASS relabel n/n for a complete label file', () => {
    const { batchPath, labelsPath } = fixture(
      [
        { id: 'R001', text: secret },
        { id: 'R002', text: secret },
      ],
      `${label('R001', 'low', 'asks a question')}\n${label('R002', 'high', 'charged twice')}\n`,
    );
    const { status, stdout } = run('--labels', batchPath, labelsPath);
    expect(status).toBe(0);
    expect(stdout.trim()).toBe('PASS relabel 2/2');
  });

  it('--labels prints one FAIL line per issue and exits 1', () => {
    const { batchPath, labelsPath } = fixture(
      [
        { id: 'R001', text: secret },
        { id: 'R002', text: secret },
      ],
      `${label('R001', 'urgent', 'asks a question')}\n`,
    );
    const { status, stdout } = run('--labels', batchPath, labelsPath);
    expect(status).toBe(1);
    const lines = stdout.trim().split('\n');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.startsWith('FAIL ')).toBe(true);
    expect(stdout).not.toContain(secret);
  });
});
