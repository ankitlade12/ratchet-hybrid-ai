import type { TriageAnswer, Urgency } from '../prompts/taxonomy.ts';

export function fieldF1(_pred: TriageAnswer, _gold: TriageAnswer): number { return 0; }
export function triageAgrees(_pred: TriageAnswer, _final: TriageAnswer): boolean { return false; }
export function urgencyAgrees(_pred: Urgency, _final: Urgency): boolean { return false; }
export function wordEditRatio(_a: string, _b: string): number { return 0; }
export function draftAgrees(_input: { action: 'copied' | 'regenerated'; draft: string; finalText: string }, _ratio: number): boolean { return false; }
