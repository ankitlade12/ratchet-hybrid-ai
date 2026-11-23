// The draft check before Copy (D-12, Pitfall 10; UI-SPEC W11): deterministic and local, with no
// model call. It flags every unfilled [placeholder] (D-10's house rules leave one wherever a fact
// isn't in the ticket), and every link, email address and phone number in the draft that the ticket
// the agent pasted doesn't hold, so an injected or invented one can't slip into the reply unnoticed.
// "In the ticket" is read from the ticket text the agent can see after normalizeForMatch, a link
// without its scheme or www., and a phone number by its digits. Pure and fixture-safe: values only
// from the router's dependency-free clean module, by relative path.
import { normalizeForMatch } from '../../../../packages/router/src/prompts/clean.ts';
import { formatCount } from './format.ts';

export type DraftFlagKind = 'placeholder' | 'url' | 'email' | 'phone';
// One flag: what kind, the text as the draft has it, and its span in the draft.
export type DraftFlag = { kind: DraftFlagKind; text: string; start: number; end: number };

// W11's placeholder: a bracketed blank of 1 to 60 characters on one line, brackets included.
export const PLACEHOLDER_PATTERN = /\[[^[\]\n]{1,60}\]/g;

// The other patterns (UI-SPEC W11): an email address; a link with http(s):// or www.; a bare domain,
// with any path; and a phone number candidate, 7 or more digits once counted, with separators.
// Each repeat is bounded (an address part, a domain label, a phone's length), so a long run of
// model output can't make the check slow.
const EMAIL = /\b[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}\b/gi;
const SCHEME_URL = /\b(?:https?:\/\/|www\.)[^\s<>"'()[\]{}]+/gi;
const BARE_DOMAIN =
  /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b(?:\/[^\s<>"'()[\]{}]*)?/gi;
// Never inside a word or an ID such as NW-2041755: no letter, digit or hyphen just before it.
const PHONE = /(?<![a-z0-9-])\+?\(?\d[\d ().-]{0,24}\d/gi;
const PHONE_MIN_DIGITS = 7;
const PHONE_MAX_DIGITS = 15;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
// A link or address at the end of a sentence keeps its full stop out of the link.
const TRAILING = /[.,;:!?]+$/;

type Span = { start: number; end: number; text: string };

function spans(pattern: RegExp, text: string): Span[] {
  // A copy of the pattern, so no caller ever sees its lastIndex move.
  const fresh = new RegExp(pattern.source, pattern.flags);
  return [...text.matchAll(fresh)].map((match) => {
    const start = match.index ?? 0;
    return { start, end: start + match[0].length, text: match[0] };
  });
}

function trimmed(span: Span): Span {
  const text = span.text.replace(TRAILING, '');
  return { ...span, text, end: span.start + text.length };
}

function overlaps(span: Span, taken: readonly Span[]): boolean {
  return taken.some((other) => span.start < other.end && other.start < span.end);
}

// A link as the ticket would hold it: no scheme, no www., no trailing slash.
function linkCore(link: string): string {
  return normalizeForMatch(
    link
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/\/+$/, ''),
  );
}

function digitsOf(text: string): string {
  return text.replace(/\D/g, '');
}

// A run of digits that reads as a phone number: 7 to 15 digits, and not a date.
function phoneDigits(text: string): string | null {
  const digits = digitsOf(text);
  if (digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_MAX_DIGITS) return null;
  return ISO_DATE.test(text) ? null : digits;
}

// The same number, with or without a country code in front.
function sameNumber(a: string, b: string): boolean {
  return a.endsWith(b) || b.endsWith(a);
}

export function draftFlags(draftText: string, ticketText: string): DraftFlag[] {
  const ticket = normalizeForMatch(ticketText);
  const ticketPhones = spans(PHONE, ticketText)
    .map((span) => phoneDigits(span.text))
    .filter((digits) => digits !== null);
  const flags: DraftFlag[] = [];
  for (const span of spans(PLACEHOLDER_PATTERN, draftText)) {
    flags.push({ kind: 'placeholder', ...span });
  }
  // Addresses first, so an address's domain is never a link too; then links with a scheme or www.,
  // so a bare domain inside one is never a second link.
  const taken: Span[] = [];
  for (const span of spans(EMAIL, draftText).map(trimmed)) {
    taken.push(span);
    if (!ticket.includes(normalizeForMatch(span.text))) flags.push({ kind: 'email', ...span });
  }
  for (const pattern of [SCHEME_URL, BARE_DOMAIN]) {
    for (const span of spans(pattern, draftText).map(trimmed)) {
      if (overlaps(span, taken)) continue;
      taken.push(span);
      if (!ticket.includes(linkCore(span.text))) flags.push({ kind: 'url', ...span });
    }
  }
  for (const span of spans(PHONE, draftText)) {
    const digits = phoneDigits(span.text);
    if (digits === null || overlaps(span, taken)) continue;
    if (!ticketPhones.some((known) => sameNumber(known, digits)))
      flags.push({ kind: 'phone', ...span });
  }
  return flags.sort((a, b) => a.start - b.start || a.end - b.end);
}

// W11: each flag named in the "Check before you copy" list.
export function flagLabel(flag: DraftFlag): string {
  switch (flag.kind) {
    case 'placeholder':
      return `${flag.text} isn’t filled in`;
    case 'url':
      return `Link not in the ticket: ${flag.text}`;
    case 'email':
      return `Email address not in the ticket: ${flag.text}`;
    case 'phone':
      return `Phone number not in the ticket: ${flag.text}`;
  }
}

// W11's Copy anyway question: a clause whose count is zero is dropped, and each is pluralized.
export function copyQuestion(flags: readonly DraftFlag[]): string {
  const placeholders = flags.filter((flag) => flag.kind === 'placeholder').length;
  const others = flags.length - placeholders;
  const clauses: string[] = [];
  if (placeholders > 0) {
    clauses.push(
      `${formatCount(placeholders)} unfilled ${placeholders === 1 ? 'placeholder' : 'placeholders'}`,
    );
  }
  if (others > 0) {
    clauses.push(
      others === 1
        ? '1 link, email or phone number that isn’t in the ticket'
        : `${formatCount(others)} links, emails or phone numbers that aren’t in the ticket`,
    );
  }
  return `This draft has ${clauses.join(' and ')}. Copy it anyway?`;
}

// What is flagged, without where: the one acknowledgment holds until this changes (D-12).
export function flagsKey(flags: readonly DraftFlag[]): string {
  return flags.map((flag) => `${flag.kind}:${flag.text}`).join('\n');
}
