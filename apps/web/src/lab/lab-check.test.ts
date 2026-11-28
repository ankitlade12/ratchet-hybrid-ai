/// <reference types="node" />
// What a view's replays say against the published evaluation (D-06). Every replay a view shows feeds
// a number on the page, the held-out pairs and Always cloud's comparison included, so every one is
// checked against the published digests, counted, and named when it differs or couldn't be replayed.
// The published digests are the committed file the README's numbers come from.
import { readFileSync } from 'node:fs';
import { type EvalDigests, type PolicyName, parseDigests, type RunName } from '@ratchet/router';
import { describe, expect, it } from 'vitest';
import { checkReplays, type ReplayState } from './lab-check.ts';
import { pairKey, viewPairs } from './lab-run.ts';
import type { LabView } from './lab-text.ts';

const PUBLISHED = parseDigests(
  readFileSync(
    new URL('../../../../packages/router/reports/digests.json', import.meta.url),
    'utf8',
  ),
) as EvalDigests;

// Every view the lab offers, with how many replays it shows.
const VIEWS: readonly { view: LabView; all: boolean; shown: number }[] = [
  { view: 'stream', all: false, shown: 6 },
  { view: 'stream', all: true, shown: 15 },
  { view: 'shuffled', all: false, shown: 3 },
  { view: 'stream-repeat', all: false, shown: 3 },
];

const published = (policy: PolicyName, run: RunName): string => {
  const entry = PUBLISHED.pairs.find((pair) => pair.policy === policy && pair.run === run);
  if (entry === undefined) throw new Error(`${policy} on ${run} is not published`);
  return entry.events;
};

const done = (digest: string): ReplayState => ({ kind: 'done', run: { digest } });

// Every replay of a view finished with the digest the evaluation published for it.
function finished(view: LabView, all: boolean): Record<string, ReplayState> {
  return Object.fromEntries(
    viewPairs(view, all).map((pair) => [pairKey(pair), done(published(pair.policy, pair.run))]),
  );
}

const key = (policy: PolicyName, run: RunName): string => pairKey({ policy, run });

describe('the replays a view shows, against the published evaluation', () => {
  it.each(VIEWS)(
    'lists every one of the $shown replays of $view (all: $all) in the digests',
    ({ view, all, shown }) => {
      const pairs = viewPairs(view, all);
      expect(pairs).toHaveLength(shown);
      for (const pair of pairs) expect(published(pair.policy, pair.run)).toMatch(/^[0-9a-f]{64}$/);
    },
  );

  it.each(VIEWS)(
    'counts all $shown replays of $view (all: $all) once they match',
    ({ view, all, shown }) => {
      expect(checkReplays({ digests: PUBLISHED, view, all, pairs: finished(view, all) })).toEqual({
        shown,
        matched: shown,
        differs: [],
        failed: [],
      });
    },
  );

  it('names a held-out pair whose fingerprint differs, which no sheet carries', () => {
    const pairs = {
      ...finished('stream', false),
      [key('ratchet', 'frozen')]: done('0'.repeat(64)),
    };
    expect(checkReplays({ digests: PUBLISHED, view: 'stream', all: false, pairs })).toEqual({
      shown: 6,
      matched: 5,
      differs: ['Ratchet on the 30 held-out tickets'],
      failed: [],
    });
  });

  it('names Always cloud on a run view, where it has no sheet but feeds the calls row', () => {
    const pairs = {
      ...finished('shuffled', false),
      [key('always-cloud', 'stream')]: done('0'.repeat(64)),
    };
    expect(checkReplays({ digests: PUBLISHED, view: 'shuffled', all: false, pairs })).toEqual({
      shown: 3,
      matched: 2,
      differs: ['Always cloud'],
      failed: [],
    });
  });

  it('names an arm by its sheet, in a run view by the run beside Ratchet’s', () => {
    const pairs = {
      ...finished('shuffled', false),
      [key('ratchet', 'shuffled')]: done('0'.repeat(64)),
    };
    expect(
      checkReplays({ digests: PUBLISHED, view: 'shuffled', all: false, pairs }).differs,
    ).toEqual(['Ratchet · shuffled order']);
  });

  it('counts a held-out pair that couldn’t be replayed as failed, and not as matched', () => {
    const pairs: Record<string, ReplayState> = {
      ...finished('stream', true),
      [key('vote-only', 'frozen')]: { kind: 'failed' },
    };
    expect(checkReplays({ digests: PUBLISHED, view: 'stream', all: true, pairs })).toEqual({
      shown: 15,
      matched: 14,
      differs: [],
      failed: ['Similar tickets only on the 30 held-out tickets'],
    });
  });

  // Recordings are shared by a policy's two pairs, so one missing answer fails both; the policy is
  // named once, as the status has always named it.
  it('names a policy once when its own replay and its held-out replay both couldn’t be replayed', () => {
    const pairs: Record<string, ReplayState> = {
      ...finished('stream', false),
      [key('always-cloud', 'stream')]: { kind: 'failed' },
      [key('always-cloud', 'frozen')]: { kind: 'failed' },
    };
    expect(checkReplays({ digests: PUBLISHED, view: 'stream', all: false, pairs })).toEqual({
      shown: 6,
      matched: 4,
      differs: [],
      failed: ['Always cloud'],
    });
  });

  it('counts Always cloud failing on a run view, though no sheet shows it', () => {
    const pairs: Record<string, ReplayState> = {
      ...finished('stream-repeat', false),
      [key('always-cloud', 'stream')]: { kind: 'failed' },
    };
    expect(
      checkReplays({ digests: PUBLISHED, view: 'stream-repeat', all: false, pairs }).failed,
    ).toEqual(['Always cloud']);
  });

  it('never counts a replay the digests don’t list as matched, nor as differing', () => {
    const without: EvalDigests = {
      ...PUBLISHED,
      pairs: PUBLISHED.pairs.filter(
        (pair) => !(pair.policy === 'ratchet' && pair.run === 'frozen'),
      ),
    };
    expect(
      checkReplays({
        digests: without,
        view: 'stream',
        all: false,
        pairs: finished('stream', false),
      }),
    ).toEqual({ shown: 6, matched: 5, differs: [], failed: [] });
  });

  it('checks nothing when the replay data lists no digests, and still names what failed', () => {
    const pairs: Record<string, ReplayState> = {
      ...finished('stream', false),
      [key('ratchet', 'frozen')]: { kind: 'failed' },
    };
    expect(checkReplays({ digests: null, view: 'stream', all: false, pairs })).toEqual({
      shown: 6,
      matched: 0,
      differs: [],
      failed: ['Ratchet on the 30 held-out tickets'],
    });
  });

  it('counts a replay still waiting or running as shown, and not as matched', () => {
    const pairs: Record<string, ReplayState> = {
      [key('ratchet', 'stream')]: done(published('ratchet', 'stream')),
      [key('always-cloud', 'stream')]: { kind: 'running' },
    };
    expect(checkReplays({ digests: PUBLISHED, view: 'stream', all: false, pairs })).toEqual({
      shown: 6,
      matched: 1,
      differs: [],
      failed: [],
    });
  });
});
