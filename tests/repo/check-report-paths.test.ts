// The report path checker (plan 05-01, D-14, D-16): after every regeneration of the committed
// replay reports, only $.meta.labConvention and keys Phase 5 adds may differ from the planning
// commit. It reads two JSON values and names the paths that changed, never their values.
import { describe, expect, it } from 'vitest';
import { checkReportPaths, reportPathDiff } from '../../scripts/check-report-paths.ts';

const report = () => ({
  meta: { policy: 'ratchet', run: 'stream', labConvention: 'old words', seed: 7 },
  series: [
    { index: 0, localShare50: 0, triageBound: null },
    { index: 1, localShare50: 0.5, triageBound: 0.46415888336127786 },
  ],
  groups: { triage: { agree: 3, n: 4, rate: 0.75, ci: [0.3, 0.95] } },
  demotions: [],
  misses: 0,
});

describe('reportPathDiff', () => {
  it('gives no path for identical reports', () => {
    expect(reportPathDiff(report(), report())).toEqual([]);
  });

  it('allows a changed method note at $.meta.labConvention and nothing else in meta', () => {
    const after = report();
    after.meta.labConvention = 'new plain words';
    expect(reportPathDiff(report(), after)).toEqual([]);
    after.meta.seed = 8;
    expect(reportPathDiff(report(), after)).toEqual(['$.meta.seed']);
  });

  it('allows keys the base lacked, anywhere, nested ones included', () => {
    const after = {
      ...report(),
      silentWrong: { agree: 4, n: 103 },
      cloud: { calls: { triage: 197 } },
    };
    (after.groups.triage as Record<string, unknown>).extra = 1;
    (after.series[1] as Record<string, unknown>).added = true;
    expect(reportPathDiff(report(), after)).toEqual([]);
  });

  it('refuses a changed number, naming its path', () => {
    const after = report();
    (after.groups.triage as { agree: number }).agree = 4;
    expect(reportPathDiff(report(), after)).toEqual(['$.groups.triage.agree']);
  });

  it('refuses a changed array element by its index, and a different length', () => {
    const after = report();
    after.series[1] = { index: 1, localShare50: 0.5, triageBound: 0.464158883361278 };
    expect(reportPathDiff(report(), after)).toEqual(['$.series[1].triageBound']);
    const shorter = report();
    shorter.series.pop();
    expect(reportPathDiff(report(), shorter)).toEqual(['$.series']);
  });

  it('refuses a removed key and a value of another type', () => {
    const removed = report() as Record<string, unknown>;
    delete removed.misses;
    expect(reportPathDiff(report(), removed)).toEqual(['$.misses']);
    const retyped = { ...report(), misses: '0' };
    expect(reportPathDiff(report(), retyped)).toEqual(['$.misses']);
  });
});

describe('checkReportPaths', () => {
  const text = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const coverage = [{ policy: 'ratchet', run: 'stream' }];

  it('passes when only the method note and added keys differ', () => {
    const after = { ...report(), silentWrong: { agree: 4, n: 103 } };
    after.meta.labConvention = 'new';
    const result = checkReportPaths({
      files: { 'ratchet-stream.json': text(after) },
      base: (file) => (file === 'ratchet-stream.json' ? text(report()) : null),
      coverage,
    });
    expect(result).toEqual({ refused: [], unexpected: [] });
  });

  it('refuses a report with one changed number, naming its file and path only', () => {
    const after = report();
    (after.groups.triage as { n: number }).n = 5;
    const result = checkReportPaths({
      files: { 'ratchet-stream.json': text(after) },
      base: () => text(report()),
      coverage,
    });
    expect(result.refused).toEqual([{ file: 'ratchet-stream.json', path: '$.groups.triage.n' }]);
    expect(JSON.stringify(result)).not.toMatch(/0\.75|old words/);
  });

  it('allows a file absent at the base only for a coverage pair, digests.json or live-figure.json', () => {
    const files = {
      'ratchet-stream.json': text(report()),
      'digests.json': text({}),
      'live-figure.json': text({}),
      'stray.json': text({}),
    };
    const result = checkReportPaths({ files, base: () => null, coverage });
    expect(result.unexpected).toEqual(['stray.json']);
    expect(result.refused).toEqual([]);
  });

  it('allows the 17 coverage pairs’ own names and nothing shaped like them', () => {
    const result = checkReportPaths({
      files: { 'ratchet-shuffled.json': text({}), 'vote-only-stream.json': text({}) },
      base: () => null,
      coverage: [
        { policy: 'ratchet', run: 'shuffled' },
        { policy: 'vote-only', run: 'stream' },
      ],
    });
    expect(result.unexpected).toEqual([]);
  });
});
