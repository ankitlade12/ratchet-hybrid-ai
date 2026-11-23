// The draft check before Copy (D-12, Pitfall 10; UI-SPEC W11): deterministic and local, with no
// model call. It flags every unfilled [placeholder] (D-10's house rules leave one wherever a fact
// isn't in the ticket), and every link, email address and phone number in the draft that the ticket
// the agent pasted doesn't hold, so an injected or invented one can't slip into the reply unnoticed.
// "In the ticket" means a whole value the ticket text holds, read with the draft's own patterns and
// compared whole, never as a piece of a longer one (code review B WR-04): an address after
// normalizeForMatch, a link without its scheme, www. or trailing slash (a bare domain also passes
// when the ticket links to a page on it), and a phone number by its digits, with or without a
// "+" country code in front. Both texts are read as NFKC reads them, as browsers do, so a fullwidth
// or other compatibility form of a value is the value it shows (code review B IN-03). Pure and
// fixture-safe: values only from the router's dependency-free clean module, by relative path.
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

// A link as the ticket would hold it, read as NFKC reads it: no scheme, no www., no trailing slash.
function linkCore(link: string): string {
  return normalizeForMatch(link)
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

// A link's domain: its core up to the first path, query or fragment.
function hostOf(core: string): string {
  return core.split(/[/?#]/, 1)[0] ?? core;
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

// A phone number by its digits, and whether it is written with a "+" country code.
type Phone = { digits: string; international: boolean };

// The same number: the same digits, or one written with a "+" country code of 1 to 3 digits in
// front of the other's own digits. Never one cut short: "555-0142" is not "+1 (415) 555-0142".
function sameNumber(a: Phone, b: Phone): boolean {
  if (a.digits === b.digits) return true;
  const [long, short] = a.digits.length > b.digits.length ? [a, b] : [b, a];
  const extra = long.digits.length - short.digits.length;
  return (
    long.international && !short.international && extra <= 3 && long.digits.endsWith(short.digits)
  );
}

// A text as NFKC reads it, one code point at a time, with where each of its code units came from:
// the start and the end of that code point in the text as written. A span found in the folded text
// maps back to the characters the text itself holds, whatever NFKC lengthened or shortened.
type Folded = { text: string; start: number[]; end: number[] };

function fold(text: string): Folded {
  const folded: Folded = { text: '', start: [], end: [] };
  let at = 0;
  for (const char of text) {
    const unit = char.normalize('NFKC');
    folded.text += unit;
    for (let i = 0; i < unit.length; i += 1) {
      folded.start.push(at);
      folded.end.push(at + char.length);
    }
    at += char.length;
  }
  return folded;
}

// A folded span as the characters of the text as written.
function unfolded<T extends Span>(span: T, folded: Folded, text: string): T {
  const start = folded.start[span.start] ?? span.start;
  const end = folded.end[span.end - 1] ?? span.end;
  return { ...span, start, end, text: text.slice(start, end) };
}

type Values = { emails: Span[]; links: Span[]; phones: (Span & Phone)[] };

// The email addresses, links and phone numbers a text holds, by one set of rules for the draft and
// the ticket: addresses first, so an address's domain is never a link too; then links with a scheme
// or www., so a bare domain inside one is never a second link; then phone numbers outside both.
// Read on the folded text, each span given back as the text writes it.
function valuesIn(written: string): Values {
  const folded = fold(written);
  const text = folded.text;
  const emails = spans(EMAIL, text).map(trimmed);
  const taken: Span[] = [...emails];
  const links: Span[] = [];
  for (const pattern of [SCHEME_URL, BARE_DOMAIN]) {
    for (const span of spans(pattern, text).map(trimmed)) {
      if (overlaps(span, taken)) continue;
      taken.push(span);
      links.push(span);
    }
  }
  const phones: (Span & Phone)[] = [];
  for (const span of spans(PHONE, text)) {
    const digits = phoneDigits(span.text);
    if (digits === null || overlaps(span, taken)) continue;
    phones.push({ ...span, digits, international: span.text.startsWith('+') });
  }
  const back = <T extends Span>(span: T): T => unfolded(span, folded, written);
  return { emails: emails.map(back), links: links.map(back), phones: phones.map(back) };
}

export function draftFlags(draftText: string, ticketText: string): DraftFlag[] {
  const ticket = valuesIn(ticketText);
  const emails = new Set(ticket.emails.map((span) => normalizeForMatch(span.text)));
  const links = new Set(ticket.links.map((span) => linkCore(span.text)));
  const hosts = new Set([...links].map(hostOf));
  const flags: DraftFlag[] = [];
  for (const span of spans(PLACEHOLDER_PATTERN, draftText)) {
    flags.push({ kind: 'placeholder', ...span });
  }
  const draft = valuesIn(draftText);
  for (const span of draft.emails) {
    if (!emails.has(normalizeForMatch(span.text))) flags.push({ kind: 'email', ...span });
  }
  for (const span of draft.links) {
    const core = linkCore(span.text);
    const bare = hostOf(core) === core;
    if (!links.has(core) && !(bare && hosts.has(core))) flags.push({ kind: 'url', ...span });
  }
  for (const { start, end, text, ...number } of draft.phones) {
    if (!ticket.phones.some((known) => sameNumber(known, number))) {
      flags.push({ kind: 'phone', start, end, text });
    }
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
