// The README's evaluation section (plan 05-04, D-16, D-17, LAB-05), built from the committed recordings'
// replays: the caption names the computer, the browser, both models, the night and the commit, each
// table repeats the computer and the Nano version, the policies come in one fixed order, and a figure
// with nothing to score says so instead of printing 0%. The splice keeps every byte outside the markers.
import { beforeAll, describe, expect, it } from 'vitest';
import {
  EVALUATION_END,
  EVALUATION_START,
  evaluationSection,
  reportKey,
  type SectionInput,
  sectionOf,
  spliceSection,
} from '../scripts/evaluation-section.ts';
import { DEFAULT_RECORDINGS, openRecordings } from '../scripts/replay.ts';
import { createChannelTurn } from '../src/lab/macrotask.ts';
import { POLICY_LABELS, POLICY_ORDER } from '../src/lab/names.ts';
import { DIGESTS_FORMAT, SEED_FILE } from '../src/lab/pack.ts';
import {
  COVERAGE,
  type MeasuredReport,
  planPair,
  type Recordings,
  replayPair,
  reportFor,
} from '../src/lab/pairs.ts';

const HEAD = '0123456789abcdef0123456789abcdef01234567';
let recordings: Recordings;
let input: SectionInput;

beforeAll(async () => {
  recordings = await openRecordings(DEFAULT_RECORDINGS);
  const reports = new Map<string, MeasuredReport>();
  const channel = createChannelTurn();
  try {
    for (const { policy, run } of COVERAGE) {
      const plan = planPair(recordings, policy, run, { kind: 'all' });
      reports.set(
        reportKey(policy, run),
        reportFor(plan, await replayPair(plan, { macrotask: channel.turn })),
      );
    }
  } finally {
    channel.close();
  }
  input = {
    reports,
    digests: {
      format: DIGESTS_FORMAT,
      version: 1,
      sourceCommit: { head: HEAD, dirty: false },
      pairs: [],
      seed: { name: SEED_FILE, sha256: 'b'.repeat(64) },
    },
    stamps: { start: recordings.stamps('start'), end: recordings.stamps('end') },
    liveFigure: null,
  };
}, 120_000);

// The cells of a table's row whose first cell is the name.
// A table line's cells, without the padding that aligns the columns.
const cellsOf = (line: string): string[] =>
  line
    .slice(2, -2)
    .split(' | ')
    .map((cell) => cell.trim());

function rowOf(section: string, heading: string, name: string): string[] {
  const block = section.slice(section.indexOf(heading));
  const line = block.split('\n').find((text) => text.startsWith('| ') && cellsOf(text)[0] === name);
  if (line === undefined) throw new Error(`no row ${name} under ${heading}`);
  return cellsOf(line);
}

describe('the caption', () => {
  it('names the computer, the browser, both models, the night and the commit, all read from the stamps and reports', () => {
    const section = evaluationSection(input);
    for (const label of [
      'Apple M4 (Mac16,12), 16 GB, macOS 26.5.2',
      'Google Chrome 157.0.8103.79',
      'Gemini Nano 2025.8.8.1141 (base v3Nano 2025.06.30.1229)',
      '`gemini-3.8-flash` at thinking level LOW',
      'Nov 21–22, 2026 (UTC)',
      'at commit `0123456`',
      'They are recorded, not live.',
    ])
      expect(section, label).toContain(label);
  });

  it('says when the commit had changes not yet committed', () => {
    const dirty = evaluationSection({
      ...input,
      digests: { ...input.digests, sourceCommit: { head: HEAD, dirty: true } },
    });
    expect(dirty).toContain('at commit `0123456` (with changes not yet committed)');
  });

  it('prints the lab’s method note, Prefer on device’s suffix included', () => {
    const section = evaluationSection(input);
    expect(section).toContain('Recorded answers, played back with their recorded times');
    expect(section).toContain('For Prefer on device, Nano has no time limit');
  });

  it('refuses stamps that name no computer or no Nano version, rather than print an unlabeled number', () => {
    const start = recordings.stamps('start');
    if (start === null) throw new Error('no start stamps');
    expect(() =>
      evaluationSection({
        ...input,
        stamps: { ...input.stamps, start: { ...start, device: null } },
      }),
    ).toThrow('the stamps name no computer');
    expect(() =>
      evaluationSection({
        ...input,
        stamps: { ...input.stamps, start: { ...start, nanoVersion: null } },
      }),
    ).toThrow('the stamps name no Gemini Nano version');
  });
});

describe('the policy tables', () => {
  it('list the 8 policies in the one fixed order under the lab’s names, in both tables', () => {
    const section = evaluationSection(input);
    const names = POLICY_ORDER.map((policy) => POLICY_LABELS[policy]);
    for (const heading of [
      '### Outcomes by policy',
      '### Cloud calls and time to first answer by policy',
    ]) {
      const block = section.slice(section.indexOf(heading)).split('\n\n').slice(0, 3).join('\n\n');
      const listed = block
        .split('\n')
        .filter(
          (line) =>
            line.startsWith('| ') && !line.startsWith('| Policy') && !line.startsWith('| ---'),
        )
        .map((line) => cellsOf(line)[0]);
      expect(listed, heading).toEqual(names);
    }
  });

  it('are laid out as the repo’s formatter lays out Markdown: every column as wide as its widest cell', () => {
    const tables = evaluationSection(input)
      .split('\n\n')
      .filter((block) => block.startsWith('| '));
    expect(tables).toHaveLength(2);
    for (const block of tables) {
      const lines = block.trimEnd().split('\n');
      // Each line as long as the head, and its bars at the head's columns.
      const bars = (line: string) => [...line].flatMap((char, at) => (char === '|' ? [at] : []));
      for (const line of lines) expect(bars(line)).toEqual(bars(lines[0] ?? ''));
      expect(lines[1]).toMatch(/^\| -{3,}( \| -{3,})* \|$/);
    }
  });

  it('repeat the computer and the Nano version under each heading', () => {
    const section = evaluationSection(input);
    const label =
      '_Recorded on the Apple M4 Mac with Gemini Nano 2025.8.8.1141 · 300 tickets in arrival order._';
    expect(section.split(label)).toHaveLength(3);
  });

  it('prints Ratchet’s figures with their n and likely ranges, through the lab’s formatter', () => {
    const section = evaluationSection(input);
    expect(rowOf(section, '### Outcomes by policy', 'Ratchet')).toEqual([
      'Ratchet',
      '34.3% · 103 of 300 · likely 29.2–39.9%',
      '95.8% · 160 of 167 · likely 91.6–98.0%',
      '88.5% · 116 of 131 · likely 82.0–92.9%',
      '3.9% · 4 of 103 · likely 1.5–9.6%',
      'observed 0 in 85',
    ]);
    expect(rowOf(section, '### Cloud calls', 'Ratchet')).toEqual([
      'Ratchet',
      '229 made: 197 triage, 21 double-checks, 11 urgency checks',
      '77 fewer',
      'about $0.06 less',
      '9.58 s median · 9 in 10 within 11.57 s (n=103)',
      '2.54 s median · 9 in 10 within 10.96 s (n=197)',
    ]);
  });

  it('gives Always cloud no on-device figures: n = 0 in words, never 0%', () => {
    const section = evaluationSection(input);
    const [, local, triage, urgency, wrong] = rowOf(
      section,
      '### Outcomes by policy',
      'Always cloud',
    );
    expect(local).toBe('observed 0 in 300 · likely 0.0–1.3%');
    expect(triage).toBe('no on-device answers to score (n = 0)');
    expect(urgency).toBe('no on-device answers to score (n = 0)');
    expect(wrong).toBe('no on-device answers (n = 0)');
    expect(section).not.toMatch(/\| 0(\.0)?% /);
  });

  it('says Similar tickets only had nothing scored, because it answered on the device without a trust test', () => {
    const section = evaluationSection(input);
    const [, , triage] = rowOf(section, '### Outcomes by policy', 'Similar tickets only');
    expect(triage).toBe('nothing scored (n = 0)');
  });

  it('labels the savings as an estimate at list price on the recording night’s date', () => {
    const section = evaluationSection(input);
    expect(section).toContain('Savings, estimated at list price on Nov 21, 2026');
    expect(rowOf(section, '### Cloud calls', 'Always cloud')[2]).toBe(
      'the comparison for the others',
    );
  });

  it('gives the same bytes for the same inputs', () => {
    expect(evaluationSection(input)).toBe(evaluationSection(input));
  });
});

describe('the splice', () => {
  const readme = `# Title\n\nIntro.\n\n## Evaluation\n\n${EVALUATION_START}\nold\n${EVALUATION_END}\n\n## License\n`;

  it('replaces only what lies between the markers, and reads it back', () => {
    const spliced = spliceSection(readme, 'new text\n');
    expect(spliced).toBe(
      `# Title\n\nIntro.\n\n## Evaluation\n\n${EVALUATION_START}\nnew text\n${EVALUATION_END}\n\n## License\n`,
    );
    expect(sectionOf(spliced)).toBe('new text\n');
    expect(spliceSection(spliced, 'new text\n')).toBe(spliced);
  });

  it('refuses a README whose markers are missing, repeated or out of order', () => {
    expect(() => spliceSection('# Title\n', 'x\n')).toThrow('evaluation markers');
    expect(() => spliceSection(`${readme}${EVALUATION_START}\n`, 'x\n')).toThrow(
      'evaluation markers',
    );
    expect(() => spliceSection(`${EVALUATION_END}\n${EVALUATION_START}\n`, 'x\n')).toThrow(
      'evaluation markers',
    );
  });
});
