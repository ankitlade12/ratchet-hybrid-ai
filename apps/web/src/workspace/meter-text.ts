// The practice meter's words (UI-SPEC W10; WORK-10, D-22, DF-05): on every cloud answer, how Nano's
// practice on this device stands, from the live trust snapshot ("matched 13 of 13 · trust 84% of
// the 90% needed · about 8 more matches to go"), and after a review how this ticket counted. With
// no Nano it says so, with no whisker and no made-up progress. It never names Nano's practice
// category for this ticket, so a practice answer can't be mistaken for the shown one. Pure and
// fixture-safe: types from the router, values only from dependency-free modules.
import type { Availability, Category, TrustSnapshot } from '@ratchet/router';
import { RECOVERY_STREAK } from '../../../../packages/router/src/core/trust.ts';
import { nanoDetail, shortReason } from './explain-text.ts';
import { formatCount, formatNeeded, observedZero, plural } from './format.ts';
import { CATEGORY_LABELS } from './labels.ts';
import { downloadPercent } from './on-device-state.ts';
import { type StripSurface, settingsHref } from './strip-items.ts';
import { STRAIGHT_CAP, type TrustNumbers, trustNumbers } from './trust-numbers.ts';
import type { WorkspaceView } from './view-model.ts';

export { WATCHDOG_SECONDS } from './explain-text.ts';

export type MeterInput = {
  view: WorkspaceView;
  // The live triage snapshot for this browser's version key; null while it loads.
  snapshot: Pick<TrustSnapshot, 'bound' | 'n' | 'agree' | 'demoted'> | null;
  policy: { tau: number; window: number };
  // Nano's availability in this browser; null in fixture mode, where the ticket's record says it.
  availability: Availability | 'checking' | null;
  // Download progress from 0 to 1, while downloading.
  download?: number | null;
  // What reset trust, in W18's short form ("Chrome updated to 158"), while n is 0 after a reset.
  resetCause?: string | null;
  // The ?surface= hint the page keeps on its links (§7); the tab's, none, by default.
  surface?: StripSurface;
  // How many of the scored outcomes are Ratchet's sample inbox's (D-26): 0 or absent when none are,
  // and in fixture mode.
  seeded?: number;
};

export type MeterLines = {
  title: string;
  whisker: TrustNumbers | null;
  // The answer's category is in the cloud for now: the whisker's point is drawn as an outline.
  demoted: boolean;
  lines: string[];
  action: { label: string; href: string } | null;
  // How this ticket counted toward trust once it was reviewed, or null.
  outcome: string | null;
  // The title's "?": Seeded trust while the trust it shows includes the sample inbox's outcomes.
  help: 'Trust' | 'Seeded trust';
};

export const METER_TITLE = 'Nano’s practice on this device';
const SET_UP_LABEL = 'Set up on-device AI';

// The Copy dwell in seconds (core/finalize.ts MIN_DWELL_MS, which is not fixture-safe; a test pins
// them equal).
export const DWELL_SECONDS = 5;

type NanoState = 'available' | 'downloadable' | 'downloading' | 'unavailable';

// The runtime's availability, or in fixture mode (and while it is still being checked) the
// ticket's own record: Nano was missing for it.
function nanoState({ availability, view }: MeterInput): NanoState {
  if (availability !== null && availability !== 'checking') return availability;
  return view.device.unavailable?.reason === 'nano_missing' ? 'unavailable' : 'available';
}

// "matched 13 of 13", or the zero rule's "observed 0 matches in 5".
function matched(numbers: TrustNumbers): string {
  return numbers.a === 0
    ? observedZero('matches', numbers.n)
    : `matched ${formatCount(numbers.a)} of ${formatCount(numbers.n)}`;
}

// "about 8 more matches to go", "about 1 more match to go", "about 500+ more matches to go".
function toGo(k: number): string {
  const more =
    k > STRAIGHT_CAP ? `${STRAIGHT_CAP}+ more matches` : plural(k, 'more match', 'more matches');
  return `about ${more} to go`;
}

// The match count, then "{s} of them seeded" while the sample inbox's outcomes count (§13.5, §19.5).
function practiceLine(
  numbers: TrustNumbers,
  view: WorkspaceView,
  tau: number,
  seeded: number,
): string {
  const counted =
    seeded > 0 ? `${matched(numbers)} · ${formatCount(seeded)} of them seeded` : matched(numbers);
  if (numbers.trusted) {
    const reason = view.routeReasons[0];
    const because = reason === undefined ? '' : ` because ${shortReason(reason, view, { tau })}`;
    return `${counted} · trusted ${numbers.low}% (n=${formatCount(numbers.n)}) · trusted enough, but this ticket went to the cloud${because}`;
  }
  return `${counted} · trust ${numbers.low}% of the ${formatNeeded(tau)} needed · ${toGo(numbers.k)}`;
}

// The answer's category, when trust keeps that category in the cloud for now.
function demotedCategory(input: MeterInput): Category | null {
  const category = input.view.shown?.category ?? null;
  return category !== null && (input.snapshot?.demoted ?? []).includes(category) ? category : null;
}

// Why a reviewed ticket gave no trust outcome, derived from its log (TRUST-02's eligibility).
function uncountedWhy(view: WorkspaceView): string | null {
  if (!view.device.done) return 'Nano couldn’t run';
  const second = view.gates[2];
  if (second === null) return 'Nano’s answer was incomplete';
  const vote = second.reasons.some(
    (reason) => reason === 'vote_disagreed' || reason === 'vote_no_majority',
  );
  return vote ? 'the similar past tickets didn’t agree on a category' : null;
}

// W10's per-ticket outcome line, after the ticket is reviewed.
function outcomeLine(view: WorkspaceView): string | null {
  const agree = view.trustOutcomes.triage;
  if (agree !== undefined) {
    return agree
      ? 'This ticket: Nano matched your final answer.'
      : 'This ticket: Nano didn’t match your final answer.';
  }
  if (view.finalized === null) {
    return view.copies.some((copy) => !copy.counted)
      ? `This ticket doesn’t count yet: it was copied within ${DWELL_SECONDS} s of the answer.`
      : null;
  }
  const why = uncountedWhy(view);
  return why === null ? null : `This ticket didn’t count toward trust: ${why}.`;
}

function noPractice(line: string, action: MeterLines['action'] = null): MeterLines {
  return {
    title: METER_TITLE,
    whisker: null,
    demoted: false,
    lines: [line],
    action,
    outcome: null,
    help: 'Trust',
  };
}

export function meterLines(input: MeterInput): MeterLines {
  const { view, policy, snapshot } = input;
  switch (nanoState(input)) {
    case 'unavailable':
      return noPractice(
        'Nano isn’t available in this browser, so it can’t practice here. The cloud answers every ticket.',
      );
    case 'downloadable':
      return noPractice('Nano isn’t downloaded on this device, so it can’t practice yet.', {
        label: SET_UP_LABEL,
        href: settingsHref(input.surface ?? 'tab', '#on-device-ai'),
      });
    case 'downloading': {
      // The strip's and the card's percent: never 100% before the download is done; once every
      // byte is in, Chrome unpacks the model (§17.4, O6; code review B WR-12).
      const progress = input.download ?? null;
      if (progress !== null && progress >= 1) {
        return noPractice('Nano is being unpacked, so it can’t practice yet.');
      }
      const share = progress === null ? '' : ` (${downloadPercent(progress)}%)`;
      return noPractice(`Nano is downloading${share}, so it can’t practice yet.`);
    }
    case 'available':
      break;
  }
  const outcome = outcomeLine(view);
  if (snapshot === null) {
    return {
      title: METER_TITLE,
      whisker: null,
      demoted: false,
      lines: [],
      action: null,
      outcome,
      help: 'Trust',
    };
  }
  const seeded = input.seeded ?? 0;
  const numbers = trustNumbers(snapshot, policy.tau, policy.window);
  const demoted = demotedCategory(input);
  const lines: string[] = [];
  if (numbers.n === 0) {
    const fresh =
      input.resetCause == null
        ? 'No practice yet on this device (n=0).'
        : `Practice restarted after ${input.resetCause} (n=0).`;
    lines.push(
      `${fresh} ${plural(numbers.k0, 'match', 'matches')} in a row let Nano answer on its own.`,
    );
  } else if (view.routeReasons.includes('kill_switch')) {
    lines.push(
      `On-device answers are paused by policy. Nano still practices: ${matched(numbers)}.`,
    );
  } else {
    const failed = view.device.unavailable;
    if (failed?.reason === 'nano_unavailable') {
      lines.push(
        `Nano couldn’t practice on this ticket (${nanoDetail(failed.detail)}). It doesn’t count against trust.`,
      );
    }
    if (demoted !== null) {
      lines.push(
        `${CATEGORY_LABELS[demoted]} is in the cloud until Nano matches ${RECOVERY_STREAK} in a row.`,
      );
    }
    lines.push(practiceLine(numbers, view, policy.tau, seeded));
  }
  return {
    title: METER_TITLE,
    whisker: numbers,
    demoted: demoted !== null,
    lines,
    action: null,
    outcome,
    help: seeded > 0 && numbers.n > 0 ? 'Seeded trust' : 'Trust',
  };
}
