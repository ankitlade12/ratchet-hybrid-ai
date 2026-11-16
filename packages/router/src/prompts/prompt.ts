// RED stub (plan 02-03 Task 1): the contract only. GREEN replaces every body.
import type { TriageAnswer } from './taxonomy.ts';

export type PromptTicket = { text: string; nonce: string };
export type PromptExample = { ticket: PromptTicket; label: TriageAnswer };

export const SYSTEM_PROMPT_TRIAGE = '';
export const SYSTEM_PROMPT_URGENCY = '';

export function answerJson(_answer: TriageAnswer): string {
  return '';
}

export function escapeTicketText(text: string): string {
  return text;
}

export function ticketBlock(ticket: PromptTicket): string {
  return ticket.text;
}

export async function nonceOf(_text: string): Promise<string> {
  return '';
}

export function buildTriagePrompt(
  _target: PromptTicket,
  _examples: readonly PromptExample[],
): string {
  return '';
}

export function buildCloudTriagePrompt(_target: PromptTicket): string {
  return '';
}

export function buildCuePrompt(_target: PromptTicket): string {
  return '';
}
