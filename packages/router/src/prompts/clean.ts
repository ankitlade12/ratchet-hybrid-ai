// The one deterministic ticket cleaner (D-25, WORK-14). The router's prompts and Gate 3 grounding,
// the dataset validator and the recording harness all read cleanTicket's output, so it is pure: no
// I/O, no locale, and no lookbehind, which keeps Chrome and Node on the same string. Every length
// rule downstream counts JavaScript string length (UTF-16 code units) of this NFKC-normalized text.

// Only these tags are removed; anything else in angle brackets (`<3`, `<ticket-ab12>`) is text.
const KNOWN_TAG =
  /<\/?(?:html|head|body|p|br|div|span|a|b|i|u|em|strong|ul|ol|li|table|tbody|thead|tr|td|th|font|img|meta|blockquote|hr|h[1-6])(?=[\s/>])[^<>]*>/gi;
const HIDDEN_ELEMENT = /<(style|head)(?=[\s/>])[^>]*>[\s\S]*?<\/\1\s*>/gi;
const LINE_BREAK_TAG = /<br(?=[\s/>])[^<>]*>|<\/(?:p|div|li|tr)\s*>/gi;
const ENTITY = /&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d+)|#[xX]([0-9a-fA-F]+));/g;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const SEPARATOR = /^-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}$/i;
// How many lines after a `From:` line may hold the rest of an Outlook header block.
const HEADER_REACH = 4;

export function cleanTicket(text: string): string {
  const html = decodeEntities(
    normalize(text)
      .replace(HIDDEN_ELEMENT, '')
      .replace(LINE_BREAK_TAG, '\n')
      .replace(KNOWN_TAG, ''),
  );
  // Normalized again: a decoded entity can be a carriage return or a compatibility character.
  const lines = normalize(html).split('\n');
  // The first line is the subject (ticketText); no line rule drops or cuts it.
  const latest = cutAt(cutHistory(lines), isSignatureSeparator).filter(
    (line, index) => index === 0 || !(isQuoted(line) || isMobileFooter(line)),
  );
  return latest
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

// NFKC, trimmed, every whitespace run as one space, lower case: how extracted values are compared.
export function normalizeForMatch(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

// The text a ticket is cleaned, matched and prompted as: its subject line, then its body.
export function ticketText(subject: string, body: string): string {
  return `${subject}\n${body}`;
}

function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n').normalize('NFKC');
}

function decodeEntities(text: string): string {
  return text.replace(ENTITY, (match, name?: string, decimal?: string, hex?: string) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? match;
    const code = decimal !== undefined ? Number(decimal) : Number.parseInt(hex ?? '', 16);
    return isScalarValue(code) ? String.fromCodePoint(code) : match;
  });
}

// A Unicode scalar value other than NUL; anything else stays as written rather than throwing.
function isScalarValue(code: number): boolean {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

// Everything from the first history marker on is quoted history.
function cutHistory(lines: string[]): string[] {
  for (let index = 1; index < lines.length; index += 1) {
    if (startsHistory(lines, index)) return lines.slice(0, index);
  }
  return lines;
}

function startsHistory(lines: string[], index: number): boolean {
  const line = (lines[index] ?? '').trim();
  if (SEPARATOR.test(line)) return true;
  if (line.startsWith('On ')) {
    if (line.endsWith('wrote:')) return true;
    // Wrapped over two lines: wrote: ends the next line, which is not an attribution of its own.
    const next = (lines[index + 1] ?? '').trim();
    return next.endsWith('wrote:') && !next.startsWith('On ');
  }
  return (
    line.startsWith('From:') && isOutlookHeader(lines.slice(index + 1, index + 1 + HEADER_REACH))
  );
}

function isOutlookHeader(following: string[]): boolean {
  const heads = following.map((line) => line.trim());
  const sent = heads.some((line) => line.startsWith('Sent:') || line.startsWith('Date:'));
  const to = heads.some((line) => line.startsWith('To:') || line.startsWith('Subject:'));
  return sent && to;
}

function cutAt(lines: string[], isCut: (line: string) => boolean): string[] {
  const index = lines.findIndex((line, at) => at > 0 && isCut(line));
  return index === -1 ? lines : lines.slice(0, index);
}

function isSignatureSeparator(line: string): boolean {
  return line === '-- ' || line === '--';
}

function isQuoted(line: string): boolean {
  return line.trimStart().startsWith('>');
}

function isMobileFooter(line: string): boolean {
  return line.trimStart().startsWith('Sent from my ');
}
