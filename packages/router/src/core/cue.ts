import type { UrgencyState } from '../events.ts';
import type { Source } from '../ports.ts';
import type { Urgency } from '../prompts/taxonomy.ts';

export const CUE_LEXICON = /$^/;
export function cueFires(_cleaned: string): boolean { return false; }
export function needsCueCheck(_cleaned: string, _shown: Urgency): boolean { return false; }
export function sortsAsHigh(_state: UrgencyState, _urgency: Urgency): boolean { return false; }
export function isUncheckedDowngrade(_t: { cueFired: boolean; displayed: Urgency; state: UrgencyState; source: Source | 'vote' | 'none' }): boolean { return false; }
