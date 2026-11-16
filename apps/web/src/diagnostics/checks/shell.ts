import type { HandoffMessage, OpenOutcome, ShellFacts } from '@ratchet/bridge';
import type { CheckOutcome } from '../run.ts';

// RED stub: LF only.
export function selectionStats(text: string): { length: number; lines: number } {
  return { length: text.length, lines: text.split('\n').length };
}

// RED stub with spike 002's handoff step: it reports the first 80 characters of the selection.
export function checkSelectionHandoff(
  handoff: Pick<HandoffMessage, 'text' | 'via'> | null,
): CheckOutcome {
  return {
    ok: handoff !== null,
    detail: { received: handoff === null ? null : handoff.text.slice(0, 80) },
  };
}

// RED stub: every open in the session's log counts, whichever run it came from.
export function runOpens(facts: ShellFacts): OpenOutcome[] {
  return facts.opens;
}

// RED stub: the latest menu open of any run decides, and missing facts pass.
export function checkPanelGesture(facts: ShellFacts | null): CheckOutcome {
  if (facts === null) return { ok: true, detail: {} };
  const menu = runOpens(facts).findLast((open) => open.trigger === 'menu');
  return { ok: menu?.ok === true, detail: { menuOk: menu?.ok ?? null } };
}
