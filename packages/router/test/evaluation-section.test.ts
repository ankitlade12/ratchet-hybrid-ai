// The README's evaluation section (plan 05-04, D-16, D-17, LAB-05), built from the committed recordings'
// replays: the caption names the computer, the browser, both models, the night and the commit, each
// table repeats the computer and the Nano version, the policies come in one fixed order, and a figure
// with nothing to score says so instead of printing 0%. The splice keeps every byte outside the markers.
import { beforeAll, describe, expect, it } from 'vitest';
import {
  EVALUATION_END,
  EVALUATION_START,
  evaluationSection,
  type LiveFigure,
  parseLiveFigure,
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
    // The 8 policies in two tables, the other runs, the held-out tickets, the shift, the times.
    expect(tables).toHaveLength(6);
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

// ---- The rest of the section (plan 05-04 Task 2; D-15, D-17, D-18) ----

// The live measurement as scripts/live-figure.ts writes it, with Chrome's and the model's files both
// older than the measurement.
const LIVE: LiveFigure = {
  measure: 'Time to category',
  route: 'on the device',
  medianMs: 3400,
  n: 14,
  measuredAt: '2026-11-23T18:25:00.000Z',
  where: 'the deployed app, in Chrome with real Gemini Nano',
  caveats: [
    'The 14 answers mix Nano’s practice samples on tickets the cloud answered, Local only answers and page handoffs.',
    'The model was already loaded: the warm-up before them followed a page reopen, not a fresh Chrome start.',
  ],
  stampsReadAt: '2026-11-28T17:00:00.000Z',
  stamps: {
    chrome: 'Google Chrome 157.0.8103.79',
    chromeFileTime: '2026-11-11T05:25:00.000Z',
    nano: '2025.8.8.1141',
    nanoBase: 'v3Nano 2025.06.30.1229',
    nanoFileTime: '2026-06-01T18:57:30.000Z',
    macos: '26.5.2',
    model: 'Mac16,12',
  },
  versionsKnown: true,
};
// The same measurement after Chrome updated itself.
const UPDATED: LiveFigure = {
  ...LIVE,
  stamps: {
    ...LIVE.stamps,
    chrome: 'Google Chrome 158.0.8127.38',
    chromeFileTime: '2026-11-24T00:00:20.000Z',
  },
  versionsKnown: false,
};

const HEADINGS = [
  '### Outcomes by policy',
  '### Cloud calls and time to first answer by policy',
  '### Ratchet in a shuffled order and on a second recording',
  '### On 30 held-out tickets',
  '### Around the shift at ticket 201',
  '### Time to category, recorded',
  '### Time to category, live',
  '### How to read these numbers',
];

// Every cell of every table, but the first column's names and the heads.
function figureCells(section: string): string[] {
  return section
    .split('\n\n')
    .filter((block) => block.startsWith('| '))
    .flatMap((block) => block.trimEnd().split('\n').slice(2))
    .flatMap((line) => cellsOf(line).slice(1));
}

describe('the whole section', () => {
  it('holds its parts in order: the caption, the 8 policies, the other runs, the held-out tickets, the shift, the recorded times, the live figure apart, then the notes', () => {
    const section = evaluationSection({ ...input, liveFigure: LIVE });
    const at = HEADINGS.map((heading) => section.indexOf(heading));
    expect(at.every((index) => index > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(section.indexOf('Every number in this section')).toBeLessThan(at[0] ?? 0);
  });

  it('prints Ratchet’s shuffled order and second recording as rows of their own, never merged with the arrival order', () => {
    const section = evaluationSection(input);
    const heading = '### Ratchet in a shuffled order and on a second recording';
    const arrival = rowOf(section, heading, 'Ratchet · arrival order');
    const shuffled = rowOf(section, heading, 'Ratchet · shuffled order');
    const second = rowOf(section, heading, 'Ratchet · second recording');
    expect(arrival[1]).toBe('34.3% · 103 of 300 · likely 29.2–39.9%');
    expect(shuffled[1]).toBe('31.3% · 94 of 300 · likely 26.3–36.8%');
    // The same local share as the arrival order, on its own row.
    expect(second[1]).toBe('34.3% · 103 of 300 · likely 29.2–39.9%');
    expect(shuffled[4]).toBe('3.2% · 3 of 94 · likely 1.1–9.0%');
    expect(second.at(-1)).toBe('76 fewer');
    expect(shuffled.at(-1)).toBe('68 fewer');
  });

  it('gives the seven policies’ accuracy on the 30 held-out tickets, against the dataset’s answers', () => {
    const section = evaluationSection(input);
    const heading = '### On 30 held-out tickets';
    expect(rowOf(section, heading, 'Ratchet')).toEqual([
      'Ratchet',
      '100.0% · 30 of 30 · likely 88.6–100.0%',
      '93.3% · 28 of 30 · likely 78.7–98.2%',
      '66.7% · 20 of 30 · likely 48.8–80.8%',
    ]);
    expect(rowOf(section, heading, 'Always cloud')[3]).toBe('observed 0 in 30 · likely 0.0–11.4%');
    const block = section.slice(section.indexOf(heading)).split('### ')[1] ?? '';
    expect(block).not.toContain('| Ratchet, inattentive agent');
    expect(block).toContain('Ratchet, inattentive agent wasn’t run on the held-out tickets.');
  });

  it('shows the shift at ticket 201 with the measured note: no triage mark for Ratchet, only urgency marks at tickets 24 and 298', () => {
    const section = evaluationSection(input);
    const heading = '### Around the shift at ticket 201';
    expect(rowOf(section, heading, 'Ratchet')).toEqual([
      'Ratchet',
      '60.0% · 30 of 50 · likely 46.2–72.4%',
      '66.0% · 33 of 50 · likely 52.2–77.6%',
      '93.3% · 28 of 30 · likely 78.7–98.2%',
      '97.0% · 32 of 33 · likely 84.7–99.5%',
      'Triage: none · Urgency: Billing charge from ticket 24, Warranty claim from ticket 298',
    ]);
    expect(rowOf(section, heading, 'Always cloud').at(-1)).toBe('Nano isn’t asked');
    expect(section).toContain(
      'Ratchet marked no triage category, before or after ticket 201. Its only marks were in urgency: Billing charge from ticket 24 and Warranty claim from ticket 298; neither recovered.',
    );
  });

  it('gives the recorded time to category by recording and tier, each with its n', () => {
    const section = evaluationSection(input);
    const heading = '### Time to category, recorded';
    expect(rowOf(section, heading, 'Arrival order')).toEqual([
      'Arrival order',
      'Gemini Nano, on the device',
      '6.99 s median · 9 in 10 within 8.91 s (n=296)',
    ]);
    expect(rowOf(section, heading, 'Every run’s cloud calls')).toEqual([
      'Every run’s cloud calls',
      'Gemini in the cloud (`gemini-3.8-flash`)',
      '1.70 s median · 9 in 10 within 3.68 s (n=330)',
    ]);
  });

  it('prints the live figure on its own row: 3.4 s over 14 answers on Nov 23, 2026, with its caveats and versions', () => {
    const section = evaluationSection({ ...input, liveFigure: LIVE });
    const heading = '### Time to category, live';
    const block = section.slice(section.indexOf(heading)).split('\n### ')[0] ?? '';
    const [, median, n, when, versions] = rowOf(
      section,
      heading,
      'Time to category, on the device',
    );
    expect([median, n]).toEqual(['3.4 s', '14']);
    expect(when).toContain('Nov 23, 2026');
    expect(versions).toBe(
      'Google Chrome 157.0.8103.79, Gemini Nano 2025.8.8.1141 (base v3Nano 2025.06.30.1229)',
    );
    for (const caveat of LIVE.caveats) expect(block).toContain(caveat);
    expect(block).toContain('never merged');
    // Nowhere else: the recorded tables carry no live figure.
    expect(section.split('3.4 s')).toHaveLength(2);
  });

  it('says the versions at the time of measurement are unknown when Chrome’s or the model’s files changed after it', () => {
    const section = evaluationSection({ ...input, liveFigure: UPDATED });
    const [, , , , versions] = rowOf(
      section,
      '### Time to category, live',
      'Time to category, on the device',
    );
    expect(versions).toBe(
      'versions at the time of measurement unknown: Chrome changed after it (now Google Chrome 158.0.8127.38)',
    );
  });

  it('names each basis in the notes: the calls, wrong on the device, the price date and what Ratchet scores', () => {
    const section = evaluationSection(input);
    const notes = section.slice(section.indexOf('### How to read these numbers'));
    for (const text of [
      'Always cloud’s replay of the same tickets: 306 calls for 300 tickets, 6 of them retries after the 8 s deadline',
      'estimated at list price on Nov 21, 2026',
      'Similar tickets only answers with every field empty, so by category alone it was wrong on 42 of 216',
      'Ratchet, inattentive agent’s simulated agent copied 228 answers it was shown, 5 of them wrong',
      'Ratchet scores Nano only on tickets whose similar past tickets agree on a category',
      'observed 0 in n',
    ])
      expect(notes, text).toContain(text);
  });

  it('prints no bare percent: every share has its count and n, and its likely range from 10 tickets up', () => {
    const cells = figureCells(evaluationSection({ ...input, liveFigure: LIVE }));
    expect(cells.length).toBeGreaterThan(100);
    const share = /^\d+\.\d% · [\d,]+ of [\d,]+ · likely \d+\.\d–\d+\.\d%$/;
    const zero = /^observed 0 in [\d,]+ · likely 0\.0–\d+\.\d%$/;
    for (const cell of cells.filter((text) => text.includes('%')))
      expect(share.test(cell) || zero.test(cell), cell).toBe(true);
  });
});

describe('the live figure file', () => {
  it('reads back what it holds, and refuses a file whose versions claim more than its file times', () => {
    expect(parseLiveFigure(JSON.stringify(LIVE))).toEqual(LIVE);
    expect(parseLiveFigure(JSON.stringify(UPDATED))).toEqual(UPDATED);
    expect(() => parseLiveFigure(JSON.stringify({ ...UPDATED, versionsKnown: true }))).toThrow(
      'live-figure.json is not a live figure',
    );
    expect(() => parseLiveFigure('{')).toThrow('live-figure.json is not JSON');
  });
});
