import { normalizeForMatch } from '../prompts/clean.ts';
import { FIELDS, type TriageAnswer, URGENCY_RANK, type Urgency } from '../prompts/taxonomy.ts';

export function fieldF1(pred: TriageAnswer, gold: TriageAnswer): number {
  let hits = 0;
  let values = 0;
  for (const field of FIELDS) {
    const p = normalizeForMatch(pred[field]);
    const g = normalizeForMatch(gold[field]);
    values += Number(p !== '') + Number(g !== '');
    if (p !== '' && p === g) hits += 1;
  }
  return values === 0 ? 1 : (2 * hits) / values;
}

export function triageAgrees(pred: TriageAnswer, final: TriageAnswer): boolean {
  return pred.category === final.category && fieldF1(pred, final) >= 0.8;
}

export function urgencyAgrees(pred: Urgency, final: Urgency): boolean {
  const difference = URGENCY_RANK[pred] - URGENCY_RANK[final];
  return difference === 0 || difference === 1;
}

export function wordEditRatio(a: string, b: string): number {
  const left = a.trim() === '' ? [] : a.trim().split(/\s+/);
  const right = b.trim() === '' ? [] : b.trim().split(/\s+/);
  const length = Math.max(left.length, right.length);
  if (length === 0) return 0;
  let row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (const [i, word] of left.entries()) {
    const next = [i + 1];
    for (const [j, other] of right.entries()) {
      next.push(
        Math.min((next[j] ?? 0) + 1, (row[j + 1] ?? 0) + 1, (row[j] ?? 0) + Number(word !== other)),
      );
    }
    row = next;
  }
  return (row[right.length] ?? 0) / length;
}

export function draftAgrees(
  input: { action: 'copied' | 'regenerated'; draft: string; finalText: string },
  ratio: number,
): boolean {
  return input.action === 'copied' && wordEditRatio(input.draft, input.finalText) <= ratio;
}
