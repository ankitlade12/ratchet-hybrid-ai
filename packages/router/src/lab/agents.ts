// The lab's simulated agents (D-45, LAB-02). An agent sees what the router showed for a ticket and
// returns the final answer the router learns from, or null to move on without one. The attentive
// agent always finalizes with the gold label: confirmed when the shown answer already equals gold,
// corrected otherwise. The inattentive agent adopts reviews and sometimes copies wrong answers.
import type { TicketEvent } from '../events.ts';
import type { FinalizeDecision, Rng, TriageResult } from '../ports.ts';
import { normalizeForMatch } from '../prompts/clean.ts';
import { FIELDS, type TriageAnswer } from '../prompts/taxonomy.ts';

// A ticket as the lab replays it: the dataset's subject, body and gold label.
export type LabTicket = { id: string; subject: string; body: string; gold: TriageAnswer };

export type Agent = {
  // `at` is the injected clock's time of the decision, and the decision carries it: the router
  // measures the Copy dwell as decision.at minus the answer event's at (D-11, plan 02-10).
  decide(
    ticket: LabTicket,
    shown: TriageResult,
    events: readonly TicketEvent[],
    at: number,
  ): FinalizeDecision | null;
};

export const attentiveAgent: Agent = {
  decide(ticket, shown, _events, at) {
    const gold = ticket.gold;
    const same = shown.answer !== null && sameAnswer(shown.answer, gold);
    return {
      label: { ...gold },
      reason: same ? 'confirmed' : 'corrected',
      at,
      urgencyChanged: shown.answer?.urgency !== gold.urgency,
    };
  },
};

export function inattentiveAgent(rng: Rng): Agent {
  return {
    decide(ticket, shown, events, at) {
      let answer = shown.answer;
      for (const event of events) {
        if (
          event.ticketId !== ticket.id ||
          event.type !== 'check.done' ||
          event.result !== 'changed'
        )
          continue;
        if (event.kind === 'shadow' && event.answer !== null) answer = event.answer;
        if (event.kind === 'cue' && event.urgency !== null && answer !== null)
          answer = { ...answer, urgency: event.urgency };
      }
      const correct = answer === null || (!sameAnswer(answer, ticket.gold) && rng.next() < 0.7);
      return {
        label: { ...(correct || answer === null ? ticket.gold : answer) },
        reason: correct ? 'corrected' : 'copied',
        urgencyChanged: correct && answer?.urgency !== ticket.gold.urgency,
        at,
      };
    },
  };
}

// Equal on all 7 keys: the three enums exactly, the four extracted fields after normalizeForMatch.
function sameAnswer(shown: TriageAnswer, gold: TriageAnswer): boolean {
  return (
    shown.category === gold.category &&
    shown.urgency === gold.urgency &&
    shown.sentiment === gold.sentiment &&
    FIELDS.every((field) => normalizeForMatch(shown[field]) === normalizeForMatch(gold[field]))
  );
}
