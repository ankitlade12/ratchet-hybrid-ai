// RED stub (plan 02-08): the contract only.
import type { TicketEvent } from '../events.ts';
import type { FinalizeDecision, TriageResult } from '../ports.ts';
import type { TriageAnswer } from '../prompts/taxonomy.ts';

export type LabTicket = { id: string; subject: string; body: string; gold: TriageAnswer };

export type Agent = {
  decide(
    ticket: LabTicket,
    shown: TriageResult,
    events: readonly TicketEvent[],
    at: number,
  ): FinalizeDecision | null;
};

export const attentiveAgent: Agent = {
  decide: () => null,
};
