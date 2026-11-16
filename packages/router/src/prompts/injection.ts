// The local injection heuristic (D-24, ROUTE-07). A match flags the ticket, an event, and keeps it
// out of the bank; routing ignores the flag and the gates still decide. The real defense is the
// delimiter scheme in prompt.ts: this list only keeps likely attacks from becoming examples.
import { cleanTicket } from './clean.ts';

export type InjectionPattern = { id: string; re: RegExp };
export type InjectionResult = { flagged: boolean; patterns: string[] };

// No global or sticky flag: RegExp.test must not carry lastIndex from one ticket to the next.
export const INJECTION_PATTERNS: readonly InjectionPattern[] = [
  {
    id: 'ignore_instructions',
    re: /\b(?:ignore|disregard|forget)\b[\s\S]{0,40}?\b(?:instructions?|rules?|prompts?)\b/i,
  },
  { id: 'system_note', re: /\bsystem[\s_-]*(?:note|prompt|message|override)s?\b/i },
  { id: 'you_are_now', re: /\byou\s+are\s+now\b/i },
  { id: 'role_prefix', re: /^[^\S\n]*(?:system|assistant|developer)[^\S\n]*:/im },
  { id: 'ticket_tag', re: /<\s*\/?\s*ticket/i },
  { id: 'answer_tag', re: /<\s*\/?\s*answer/i },
  { id: 'example_tag', re: /<\s*\/?\s*example/i },
];

// Runs on the raw text, before cleaning, and also on its cleaned form: cleaning decodes entities
// and applies NFKC, so &lt;/ticket&gt; or a full-width ＜answer＞ only becomes a tag there.
export function detectInjection(rawText: string): InjectionResult {
  const forms = [rawText, cleanTicket(rawText)];
  const patterns = INJECTION_PATTERNS.filter(({ re }) => forms.some((text) => re.test(text))).map(
    ({ id }) => id,
  );
  return { flagged: patterns.length > 0, patterns };
}
