// What a view's replays say against the published evaluation (D-06). Every replay a view shows feeds
// a number on the page: an arm's own sheet and line, a held-out pair's row and cells, and Always
// cloud's calls row, which a run view prints though no sheet there is Always cloud's. So every one of
// them is checked against the published digests, counted, and named when it differs or couldn't be
// replayed; a status that said "N of N match" over only the arms would say more than was checked.
// Pure, so it is tested in Node; the TSX only prints it.
import { type EvalDigests, POLICY_LABELS } from '@ratchet/router';
import { type PairName, pairKey, viewArms, viewPairs } from './lab-run.ts';
import { type LabView, replayingHeldOut, sheetName } from './lab-text.ts';

// How one replay stands, as far as the checks read it: finished with its digest, couldn't be
// replayed, or not finished yet.
export type ReplayState =
  | { kind: 'done'; run: { digest: string } }
  | { kind: 'failed' }
  | { kind: 'waiting' | 'running' };

export type ReplayChecks = {
  // The replays the view shows, finished or not.
  shown: number;
  // How many finished with the digest the published evaluation lists for them.
  matched: number;
  // The names of those that finished with another digest (E26).
  differs: string[];
  // The names of those that couldn't be replayed (E25).
  failed: string[];
};

// What a shown replay is called where the status and the notice name it: its sheet's name, its
// policy on the held-out tickets, or its policy's own name for Always cloud on a run view.
function nameOf(pair: PairName, view: LabView, all: boolean): string {
  if (pair.run === 'frozen') return replayingHeldOut(POLICY_LABELS[pair.policy]);
  const arm = viewArms(view, all).find(
    (candidate) => candidate.policy === pair.policy && candidate.run === pair.run,
  );
  return arm === undefined ? POLICY_LABELS[pair.policy] : sheetName(arm.policy, view, arm.role);
}

// Each replay the view shows against the published evaluation's digest for it. A replay the digests
// don't list is neither matched nor differing, and the replay data may list no digests at all.
export function checkReplays({
  digests,
  view,
  all,
  pairs,
}: {
  digests: EvalDigests | null;
  view: LabView;
  all: boolean;
  pairs: Readonly<Record<string, ReplayState>>;
}): ReplayChecks {
  const shown = viewPairs(view, all);
  const checks: ReplayChecks = { shown: shown.length, matched: 0, differs: [], failed: [] };
  const failedPairs = shown.filter((pair) => pairs[pairKey(pair)]?.kind === 'failed');
  // A policy is named once: a held-out replay that failed beside its policy's own shares its cause.
  checks.failed = failedPairs
    .filter(
      (pair) =>
        pair.run !== 'frozen' ||
        !failedPairs.some((other) => other.policy === pair.policy && other.run !== 'frozen'),
    )
    .map((pair) => nameOf(pair, view, all));
  for (const pair of shown) {
    const state = pairs[pairKey(pair)];
    if (state?.kind !== 'done') continue;
    const published = digests?.pairs.find(
      (entry) => entry.policy === pair.policy && entry.run === pair.run,
    );
    if (published === undefined) continue;
    if (published.events === state.run.digest) checks.matched += 1;
    else checks.differs.push(nameOf(pair, view, all));
  }
  return checks;
}
