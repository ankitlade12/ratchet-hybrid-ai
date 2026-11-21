import type { UrgencyState } from '../events.ts';
import type { Source } from '../ports.ts';
import type { Urgency } from '../prompts/taxonomy.ts';

// Frozen spike-001 data (D-13). Never tune on the evaluation dataset.
export const CUE_LEXICON =
  /\b(in|within) (\d+|one|two|three|24|48) (hours?|days?)\b|\bby (mon|tues|wednes|thurs|fri|satur|sun)day\b|\btomorrow\b|\b(wedding|birthday|funeral|flight|gift)\b|\b(charged twice|double[- ]charged|overdraft|unauthori[sz]ed|fraud)\b|\b(injur|burn|fire|smok|shock|unsafe|hazard)\w*|\b(third|fourth|several|multiple) times\b|\bstill no (reply|response|answer)\b/i;
export function cueFires(cleaned: string): boolean {
  return CUE_LEXICON.test(cleaned);
}
export function needsCueCheck(cleaned: string, shown: Urgency): boolean {
  return shown !== 'high' && cueFires(cleaned);
}
export function sortsAsHigh(state: UrgencyState, urgency: Urgency): boolean {
  return urgency === 'high' || state === 'high_check_pending' || state === 'high_unverified';
}
export function isUncheckedDowngrade(t: {
  cueFired: boolean;
  displayed: Urgency;
  state: UrgencyState;
  source: Source | 'vote' | 'none';
}): boolean {
  return (
    t.cueFired &&
    t.displayed !== 'high' &&
    t.state === 'as_answered' &&
    (t.source === 'on_device' || t.source === 'vote')
  );
}
