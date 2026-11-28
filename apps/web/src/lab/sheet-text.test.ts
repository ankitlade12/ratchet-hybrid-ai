/// <reference types="node" />
// The arm sheets' words (05-UI-SPEC §11 L5, §10.2; D-09, D-10): every line printed from the shared
// outcome row and the committed reports, never typed in. The committed reports are the numbers the
// README prints, so these pins hold the lab and the README to one set of digits.
import { readFileSync } from 'node:fs';
import { type MeasuredReport, outcomeRow, type PolicyName } from '@ratchet/router';
import { describe, expect, it } from 'vitest';
import {
  comparisonSentence,
  demotionLines,
  heldOutCells,
  heldOutItems,
  lineText,
  priceDateOf,
  rowHeads,
  rowLines,
  type SheetItem,
  type SheetRow,
  sheetName,
  sheetRows,
  tableCells,
  whoAnswered,
  windowShare,
} from './lab-text.ts';

const report = (name: string): MeasuredReport =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../packages/router/reports/${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as MeasuredReport;

const RATCHET = report('ratchet-stream');
const CLOUD = report('always-cloud-stream');
const PREFER = report('firebase-default-zeroshot');
const RATCHET_FROZEN = report('ratchet-frozen');
const INATTENTIVE = report('inattentive-inattentive');

function rows(policy: PolicyName, own: MeasuredReport, frozen?: MeasuredReport): SheetRow[] {
  const row = outcomeRow(own, { baseline: CLOUD, frozen });
  return sheetRows({
    policy,
    view: 'stream',
    report: own,
    row,
    compared: true,
    priceDate: priceDateOf(own.cloud.pricedAt),
  });
}

const lines = (sheet: SheetRow[], id: SheetRow['id']): string[] =>
  rowLines(sheet.find((row) => row.id === id) ?? { id, label: '', term: null, items: [] });

describe('Ratchet’s sheet, arrival order', () => {
  const sheet = rows('ratchet', RATCHET, RATCHET_FROZEN);

  it('says who answered: on the device and in the cloud, with the thin bar', () => {
    expect(lines(sheet, 'R1')).toEqual(['107 on the device', '193 in the cloud']);
    const bar = sheet[0]?.items[0];
    expect(bar).toEqual({
      kind: 'bar',
      parts: [
        { arm: 'device', value: 107 },
        { arm: 'cloud', value: 193 },
        { arm: 'rest', value: 0 },
      ],
    });
  });

  it('prints the local share with its count, and the unverified answers beside it', () => {
    expect(lines(sheet, 'R2')).toEqual([
      '34.3% · 103 of 300',
      '4 more shown unverified, when the cloud didn’t answer',
    ]);
  });

  it('prints Nano’s agreement with n and the likely range, a whisker under each', () => {
    expect(lines(sheet, 'R3')).toEqual([
      'Triage 95.8% · 160 of 167',
      'likely 91.6–98.0%',
      'Urgency 88.5% · 116 of 131',
      'likely 82.0–92.9%',
    ]);
    const whiskers = sheet[2]?.items.filter((item) => item.kind === 'whisker');
    expect(whiskers).toEqual([
      { kind: 'whisker', a: 160, n: 167 },
      { kind: 'whisker', a: 116, n: 131 },
    ]);
  });

  it('prints the answers wrong on the device, of those counted in the local share', () => {
    expect(lines(sheet, 'R4')).toEqual(['3.9% · 4 of 103', 'likely 1.5–9.6%']);
  });

  it('shows no urgency cue ticket below high unchecked, and the checks that ran', () => {
    expect(lines(sheet, 'R5')).toEqual(['observed 0 in 85', '11 urgency checks ran in the cloud']);
  });

  it('names the categories Nano kept missing at 1-based tickets, never as sent to the cloud', () => {
    expect(lines(sheet, 'R6')).toEqual([
      'Triage: none, before or after the Volt line.',
      'Urgency: Billing charge from ticket 24 and Warranty claim from ticket 298; neither recovered.',
    ]);
    expect(lines(sheet, 'R6').find((text) => text.startsWith('Urgency'))).not.toMatch(/cloud/);
  });

  it('counts the cloud calls against Always cloud, by kind, with the estimated difference', () => {
    expect(lines(sheet, 'R7')).toEqual([
      '229 made · 77 fewer than Always cloud',
      '197 triage · 21 double-checks · 11 urgency checks',
      'about $0.06 less, estimated at list price on Nov 21, 2026',
    ]);
  });

  it('names every recorded time’s measure, tier or route, and n', () => {
    expect(lines(sheet, 'R8')).toEqual([
      'Time to category',
      'On the device: 6.99 s median · 9 in 10 within 8.91 s (n=296)',
      'In the cloud: 1.70 s median · 9 in 10 within 3.68 s (n=330)',
      'Time to first answer, by route',
      'Routed to the device: 9.58 s median · 9 in 10 within 11.57 s (n=103)',
      'Routed to the cloud: 2.54 s median · 9 in 10 within 10.96 s (n=197)',
    ]);
  });

  it('prints the held-out tickets from the frozen pair', () => {
    const held = heldOutItems(
      'ratchet',
      outcomeRow(RATCHET, { baseline: CLOUD, frozen: RATCHET_FROZEN }),
    );
    expect(held.flatMap((item) => (item.kind === 'line' ? [lineText(item)] : []))).toEqual([
      'Triage right: 100.0% · 30 of 30 · likely 88.6–100.0%',
      'Urgency right: 93.3% · 28 of 30 · likely 78.7–98.2%',
      'Local share: 20 of 30',
    ]);
  });

  it('sets each row’s lead figure apart, and its other lines in label size', () => {
    const local = sheet[1]?.items[0] as SheetItem & { kind: 'line' };
    expect(local).toMatchObject({ pre: '', strong: '34.3%', post: ' · 103 of 300', size: 'md' });
    const calls = sheet[6]?.items[0] as SheetItem & { kind: 'line' };
    expect(calls).toMatchObject({ strong: '229', size: 'md' });
  });
});

describe('Prefer on device’s sheet', () => {
  const sheet = rows('firebase-default', PREFER);

  it('answers on the device on every ticket it can, with no tests', () => {
    expect(lines(sheet, 'R1')).toEqual([
      '298 on the device',
      'In the cloud: observed 0 in 300',
      '2 not answered',
    ]);
    expect(lines(sheet, 'R2')).toEqual([
      '99.3% · 298 of 300',
      'This policy runs no tests, so every on-device answer counts.',
    ]);
  });

  it('does not hide its unchecked urgency downgrades', () => {
    expect(lines(sheet, 'R5')).toEqual(['22 of 85', 'This policy has no urgency checks.']);
  });

  it('prints its agreement, its wrong answers and its calls', () => {
    expect(lines(sheet, 'R3')).toEqual([
      'Triage 90.6% · 270 of 298',
      'likely 86.8–93.4%',
      'Urgency 86.8% · 184 of 212',
      'likely 81.6–90.7%',
    ]);
    expect(lines(sheet, 'R4')).toEqual(['9.4% · 28 of 298', 'likely 6.6–13.2%']);
    expect(lines(sheet, 'R7')[0]).toBe('0 made · 306 fewer than Always cloud');
  });

  it('says a policy without a trust test kept answering its marked categories on the device', () => {
    expect(lines(sheet, 'R6')).toEqual([
      'Triage: Billing charge from ticket 22, Warranty claim from ticket 172, Address change from ticket 193, Product question from ticket 227, Wrong item from ticket 282 and Damaged item from ticket 298; none recovered. With no trust test, this policy kept answering them on the device.',
      'Urgency: Billing charge from ticket 23, Shipping delay from ticket 232, Product question from ticket 253 and Damaged item from ticket 298; none recovered.',
    ]);
  });

  it('times the device it ran on and says the cloud was never asked', () => {
    expect(lines(sheet, 'R8')).toEqual([
      'Time to category',
      'On the device: 3.93 s median · 9 in 10 within 4.83 s (n=298)',
      'In the cloud: not asked in this run.',
      'Time to first answer, by route',
      'Routed to the device: 5.99 s median · 9 in 10 within 7.75 s (n=298)',
      'Routed to the cloud: observed 0 tickets',
    ]);
  });

  it('matched 39 of its last 50 tickets', () => {
    expect(comparisonSentence('Prefer on device', PREFER.series, 298)).toBe(
      'Prefer on device’s local share over the last 50 was 50 of 50, with Nano matching 39 of 50.',
    );
  });
});

describe('Always cloud’s sheet', () => {
  const sheet = rows('always-cloud', CLOUD);

  it('reads observed 0 on the device, with nothing to score', () => {
    expect(lines(sheet, 'R1')).toEqual([
      'On the device: observed 0 in 300',
      '294 in the cloud',
      '6 not answered',
    ]);
    expect(lines(sheet, 'R2')).toEqual(['observed 0 in 300']);
    expect(lines(sheet, 'R3')).toEqual(['No on-device answers to score.']);
    expect(lines(sheet, 'R4')).toEqual(['No on-device answers.']);
    expect(lines(sheet, 'R5')).toEqual([
      'observed 0 in 85',
      'The cloud answers every ticket’s urgency.',
    ]);
    expect(lines(sheet, 'R6')).toEqual(['Triage: Nano isn’t asked.', 'Urgency: Nano isn’t asked.']);
    expect(lines(sheet, 'R7')).toEqual(['306 made · the comparison for the others', '306 triage']);
    expect(lines(sheet, 'R8').slice(1, 3)).toEqual([
      'On the device: Nano isn’t asked.',
      'In the cloud: 1.70 s median · 9 in 10 within 3.68 s (n=330)',
    ]);
  });

  it('reads observed 0 in 300 in the curve’s summary', () => {
    expect(comparisonSentence('Always cloud', CLOUD.series, 0)).toBe(
      'Always cloud’s local share was observed 0 in 300.',
    );
  });
});

describe('the other arms’ particular lines', () => {
  it('counts the inattentive agent’s copied wrong answers, and never ran it on the held-out tickets', () => {
    const sheet = rows('inattentive', INATTENTIVE);
    expect(lines(sheet, 'R4')).toEqual([
      '3.9% · 4 of 102',
      'likely 1.5–9.7%',
      'Copied wrong answers: 5 of 228 copies.',
    ]);
    const held = heldOutItems('inattentive', null);
    expect(held.flatMap((item) => (item.kind === 'line' ? [lineText(item)] : []))).toEqual([
      'Not run on the held-out tickets.',
    ]);
  });

  it('says nothing was scored where answers ran on the device but no trust test scored them', () => {
    const own = {
      ...RATCHET,
      groups: {
        triage: { agree: 0, n: 0, rate: null, ci: [0, 1] as [number, number] },
        urgency: { agree: 0, n: 0, rate: null, ci: [0, 1] as [number, number] },
      },
    };
    const sheet = sheetRows({
      policy: 'vote-only',
      view: 'stream',
      report: own,
      row: outcomeRow(own, { baseline: CLOUD }),
      compared: true,
      priceDate: 'Nov 21, 2026',
    });
    expect(lines(sheet, 'R3')).toEqual(['Nothing scored.']);
  });

  it('says similar tickets where a policy has no model', () => {
    expect(rowHeads('vote-only', 'stream').map((head) => head.label)).toContain(
      'Similar tickets matched the final answer',
    );
    expect(rowHeads('vote-only', 'stream').map((head) => head.label)).toContain(
      'Categories similar tickets kept missing',
    );
    expect(rowHeads('ratchet', 'shuffled').map((head) => head.id)).not.toContain('R9');
  });

  it('says no triage mark on the shuffled order without naming the Volt line', () => {
    const row = outcomeRow(report('ratchet-shuffled'), { baseline: CLOUD });
    expect(demotionLines('ratchet', 'shuffled', row)[0]).toBe('Triage: none.');
  });

  it('names one or several unrecovered categories, and a partial recovery', () => {
    const base = outcomeRow(RATCHET, { baseline: CLOUD });
    const one = {
      ...base,
      demotions: [
        { group: 'urgency' as const, category: 'billing_charge' as const, from: 24, to: null },
      ],
    };
    expect(demotionLines('ratchet', 'stream', one)[1]).toBe(
      'Urgency: Billing charge from ticket 24; it didn’t recover.',
    );
    const some = {
      ...base,
      demotions: [
        { group: 'triage' as const, category: 'wrong_item' as const, from: 30, to: 61 },
        { group: 'triage' as const, category: 'billing_charge' as const, from: 40, to: null },
      ],
    };
    expect(demotionLines('ratchet', 'stream', some)[0]).toBe(
      'Triage: Wrong item from ticket 30 to 61 and Billing charge from ticket 40; Billing charge didn’t recover. This policy sent them to the cloud while marked.',
    );
  });

  it('leaves out the comparison when Always cloud’s replay isn’t known', () => {
    const sheet = sheetRows({
      policy: 'ratchet',
      view: 'stream',
      report: RATCHET,
      row: outcomeRow(RATCHET, { baseline: RATCHET }),
      compared: false,
      priceDate: 'Nov 21, 2026',
    });
    expect(lines(sheet, 'R7')).toEqual([
      '229 made',
      '197 triage · 21 double-checks · 11 urgency checks',
    ]);
  });

  it('says so when the cost table gives no estimate', () => {
    const row = outcomeRow(RATCHET, { baseline: CLOUD });
    const sheet = sheetRows({
      policy: 'ratchet',
      view: 'stream',
      report: RATCHET,
      row: { ...row, calls: { ...row.calls, avoidedMicro: null } },
      compared: true,
      priceDate: 'Nov 21, 2026',
    });
    expect(lines(sheet, 'R7').at(-1)).toBe('Estimated cost isn’t available in this build.');
  });
});

describe('names and windows', () => {
  it('names a run view’s sheets by their order', () => {
    expect(sheetName('ratchet', 'stream', 'lead')).toBe('Ratchet');
    expect(sheetName('ratchet', 'shuffled', 'lead')).toBe('Ratchet · shuffled order');
    expect(sheetName('ratchet', 'shuffled', 'reference')).toBe('Ratchet · arrival order');
    expect(sheetName('ratchet', 'stream-repeat', 'lead')).toBe('Ratchet · second recording');
    expect(sheetName('ratchet', 'stream-repeat', 'reference')).toBe('Ratchet · first recording');
  });

  it('counts who answered from the series', () => {
    expect(whoAnswered(RATCHET.series)).toEqual({ device: 107, cloud: 193, none: 0, total: 300 });
  });

  it('prints a window’s share, its zero and its nothing scored', () => {
    expect(windowShare(33, 50)).toBe('66.0%');
    expect(windowShare(0, 50)).toBe('observed 0 in 50');
    expect(windowShare(0, 0)).toBe('nothing scored');
    expect(windowShare(4, 5)).toBe('4 of 5');
  });
});

describe('the outcome tables (§11 L6)', () => {
  it('print the sheets’ strings in one row per policy', () => {
    const row = outcomeRow(RATCHET, { baseline: CLOUD, frozen: RATCHET_FROZEN });
    const cells = tableCells({
      policy: 'ratchet',
      view: 'stream',
      report: RATCHET,
      row,
      compared: true,
      priceDate: 'Nov 21, 2026',
    });
    expect(cells.outcomes).toEqual({
      local: ['34.3% · 103 of 300'],
      triage: ['Triage 95.8% · 160 of 167', 'likely 91.6–98.0%'],
      urgency: ['Urgency 88.5% · 116 of 131', 'likely 82.0–92.9%'],
      wrong: ['3.9% · 4 of 103', 'likely 1.5–9.6%'],
      unchecked: ['observed 0 in 85'],
      missing: [
        'Triage: none · Urgency: Billing charge from ticket 24, Warranty claim from ticket 298',
      ],
    });
    expect(cells.calls).toEqual({
      calls: ['229', '197 triage · 21 double-checks · 11 urgency checks'],
      compared: ['77 fewer'],
      savings: ['about $0.06 less, estimated at list price on Nov 21, 2026'],
      deviceCategory: ['6.99 s median · 9 in 10 within 8.91 s (n=296)'],
      cloudCategory: ['1.70 s median · 9 in 10 within 3.68 s (n=330)'],
      routedDevice: ['9.58 s median · 9 in 10 within 11.57 s (n=103)'],
      routedCloud: ['2.54 s median · 9 in 10 within 10.96 s (n=197)'],
    });
    expect(heldOutCells(row)).toEqual([
      ['100.0% · 30 of 30', 'likely 88.6–100.0%'],
      ['93.3% · 28 of 30', 'likely 78.7–98.2%'],
      ['20 of 30'],
    ]);
  });

  it('say Always cloud is the comparison and was never asked on the device', () => {
    const cells = tableCells({
      policy: 'always-cloud',
      view: 'stream',
      report: CLOUD,
      row: outcomeRow(CLOUD, { baseline: CLOUD }),
      compared: true,
      priceDate: 'Nov 21, 2026',
    });
    expect(cells.outcomes.triage).toEqual(['No on-device answers to score.']);
    expect(cells.outcomes.missing).toEqual([
      'Triage: Nano isn’t asked · Urgency: Nano isn’t asked',
    ]);
    expect(cells.calls.compared).toEqual(['the comparison for the others']);
    expect(cells.calls.savings).toEqual([]);
    expect(cells.calls.deviceCategory).toEqual(['Nano isn’t asked.']);
  });
});
