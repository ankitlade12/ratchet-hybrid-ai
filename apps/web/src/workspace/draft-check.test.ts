// The draft check before Copy (D-12, Pitfall 10; UI-SPEC W11): deterministic and local, with no
// model call. It flags every unfilled [placeholder], and every link, email address and phone number
// the ticket the agent pasted doesn't hold.
import { describe, expect, test } from 'vitest';
import {
  copyQuestion,
  type DraftFlag,
  draftFlags,
  flagLabel,
  flagsKey,
  PLACEHOLDER_PATTERN,
} from './draft-check.ts';

const TICKET =
  'Refund for my coat\nHi, I returned the coat on order NW-20417. You can reach me at grace@northwind.example or (555) 010-2299. The return page was northwind.example/returns.';

// The flag for `text` where it first appears in `draft`.
function at(draft: string, kind: DraftFlag['kind'], text: string, from = 0): DraftFlag {
  const start = draft.indexOf(text, from);
  if (start < 0) throw new Error(`${text} is not in the draft`);
  return { kind, text, start, end: start + text.length };
}

describe('placeholders (D-10, D-12)', () => {
  test('[refund amount] and [your name] are unfilled placeholders, with their spans', () => {
    const draft = 'We’ll refund [refund amount] to your card.\n\nBest regards,\n[your name]';
    expect(draftFlags(draft, TICKET)).toEqual([
      at(draft, 'placeholder', '[refund amount]'),
      at(draft, 'placeholder', '[your name]'),
    ]);
  });

  test('a bracket longer than 60 characters, or one spanning a line, is no placeholder', () => {
    const long = `[${'a'.repeat(61)}]`;
    const sixty = `[${'b'.repeat(60)}]`;
    const draft = `${long} and [two\nlines] and ${sixty}`;
    expect(draftFlags(draft, TICKET)).toEqual([at(draft, 'placeholder', sixty)]);
  });

  test('PLACEHOLDER_PATTERN is W11’s pattern, and a check never moves its lastIndex', () => {
    expect(PLACEHOLDER_PATTERN.source).toBe(String.raw`\[[^[\]\n]{1,60}\]`);
    draftFlags('[one] [two]', TICKET);
    expect(PLACEHOLDER_PATTERN.lastIndex).toBe(0);
  });
});

describe('links, email addresses and phone numbers not in the ticket (D-12, Pitfall 10)', () => {
  test('a link with a scheme, with www. or a bare domain is flagged when the ticket doesn’t hold it', () => {
    const draft =
      'Start here: https://evil.example/x. Or www.evil.example, or just evil.example today.';
    expect(draftFlags(draft, TICKET)).toEqual([
      at(draft, 'url', 'https://evil.example/x'),
      at(draft, 'url', 'www.evil.example'),
      at(draft, 'url', 'evil.example', draft.indexOf('just')),
    ]);
  });

  test('a link the ticket holds is not flagged, with or without its scheme', () => {
    const draft =
      'Use https://northwind.example/returns or www.northwind.example to start a return.';
    expect(draftFlags(draft, TICKET)).toEqual([]);
  });

  test('a link to another page of a domain the ticket names is still flagged', () => {
    const draft = 'Log in at https://northwind.example/login-verify now.';
    expect(draftFlags(draft, TICKET)).toEqual([
      at(draft, 'url', 'https://northwind.example/login-verify'),
    ]);
  });

  test('an email address not in the ticket is flagged as an email, never also as a link', () => {
    const draft = 'Write to help@evil.example, or reply to grace@northwind.example.';
    expect(draftFlags(draft, TICKET)).toEqual([at(draft, 'email', 'help@evil.example')]);
  });

  test('a phone number is flagged unless the ticket holds the same digits', () => {
    const draft = 'Call +1 (555) 010-9999, or 555.010.2299 as before.';
    expect(draftFlags(draft, TICKET)).toEqual([at(draft, 'phone', '+1 (555) 010-9999')]);
    expect(draftFlags(draft, `${TICKET} Or +1 555 010 9999.`)).toEqual([]);
  });

  test('an order number, an amount, a date or a short number is no phone number', () => {
    const draft = 'Order NW-2041755 for $12,345.67 ships 2026-11-23, in 3 to 5 days.';
    expect(draftFlags(draft, TICKET)).toEqual([]);
  });

  test('matching ignores case, as normalizeForMatch does', () => {
    const draft = 'Visit NORTHWIND.EXAMPLE/Returns or write to Grace@Northwind.Example.';
    expect(draftFlags(draft, TICKET)).toEqual([]);
  });

  test('flags come in the order they appear in the draft', () => {
    const draft = 'Call 555-010-7777 about [refund amount] at evil.example.';
    expect(draftFlags(draft, TICKET).map((flag) => flag.kind)).toEqual([
      'phone',
      'placeholder',
      'url',
    ]);
  });

  test('a clean draft has nothing to flag', () => {
    expect(
      draftFlags(
        'Hi Grace,\n\nThanks for returning the coat on order NW-20417.\n\nBest regards,\nSam',
        TICKET,
      ),
    ).toEqual([]);
  });
});

// "In the ticket" is a whole value the ticket holds, never a piece of one: a domain with a letter
// cut off, the end of an address or a number cut short is another value (code review B WR-04).
describe('a value is in the ticket only whole', () => {
  const HELD =
    'Order help\nThe order page is northwind.com. Write to odile.b@hollisgrey.example or call +1 (415) 555-0142.';

  test('a domain the ticket names, cut short, is flagged', () => {
    const draft = 'Please visit northwind.co for the status.';
    expect(draftFlags(draft, HELD)).toEqual([at(draft, 'url', 'northwind.co')]);
  });

  test('an address that is the end of the ticket’s address is flagged', () => {
    const draft = 'You can write to b@hollisgrey.example any time.';
    expect(draftFlags(draft, HELD)).toEqual([at(draft, 'email', 'b@hollisgrey.example')]);
  });

  test('a phone number cut short is flagged; with or without its +country code it is the same', () => {
    const draft = 'Call 555-0142, or (415) 555-0142.';
    expect(draftFlags(draft, HELD)).toEqual([at(draft, 'phone', '555-0142')]);
    expect(draftFlags('Call +1 (415) 555-0142.', 'Call me at (415) 555-0142.')).toEqual([]);
    // Three digits in front without a "+" are an area code, not a country code.
    const local = 'Call 555-0142.';
    expect(draftFlags(local, 'Call me at (415) 555-0142.')).toEqual([
      at(local, 'phone', '555-0142'),
    ]);
  });

  test('the ticket’s own values pass whole, and so does the bare domain of a link it holds', () => {
    expect(
      draftFlags(
        'See northwind.com, write to odile.b@hollisgrey.example or call +1 (415) 555-0142.',
        HELD,
      ),
    ).toEqual([]);
    expect(draftFlags('Start at www.northwind.example.', TICKET)).toEqual([]);
  });

  test('an address with its domain altered is flagged', () => {
    const draft = 'Write to odile.b@hollisgray.example instead.';
    expect(draftFlags(draft, HELD)).toEqual([at(draft, 'email', 'odile.b@hollisgray.example')]);
  });
});

// The check reads the draft as NFKC reads it, as browsers do, so a fullwidth or other
// compatibility form of a link, address or number is the value it shows; each flag still selects
// the draft's own characters (code review B IN-03).
describe('compatibility forms read as what they show', () => {
  test('a fullwidth link is a link not in the ticket, flagged as the draft writes it', () => {
    const draft = 'Start your return at ｅｖｉｌ．ｃｏｍ today.';
    expect(draftFlags(draft, TICKET)).toEqual([at(draft, 'url', 'ｅｖｉｌ．ｃｏｍ')]);
  });

  test('its span is the draft’s own, after a character NFKC writes as three', () => {
    const draft = 'Sorry… then write to ｈｅｌｐ＠ｅｖｉｌ．ｅｘａｍｐｌｅ.';
    expect(draftFlags(draft, TICKET)).toEqual([
      at(draft, 'email', 'ｈｅｌｐ＠ｅｖｉｌ．ｅｘａｍｐｌｅ'),
    ]);
    // Letters outside the Basic Multilingual Plane take two code units each.
    const bold = 'Visit 𝐞𝐯𝐢𝐥.example now.';
    expect(draftFlags(bold, TICKET)).toEqual([at(bold, 'url', '𝐞𝐯𝐢𝐥.example')]);
  });

  test('fullwidth digits are the number they show', () => {
    expect(draftFlags('Call （５５５） ０１０-２２９９.', TICKET)).toEqual([]);
    const draft = 'Call ５５５-０１４２.';
    expect(draftFlags(draft, TICKET)).toEqual([at(draft, 'phone', '５５５-０１４２')]);
  });
});

describe('the check’s words (UI-SPEC W11)', () => {
  const flag = (kind: DraftFlag['kind'], text: string): DraftFlag => ({
    kind,
    text,
    start: 0,
    end: text.length,
  });

  test('each flag is named, so colour is never the only signal', () => {
    expect(flagLabel(flag('placeholder', '[refund amount]'))).toBe(
      '[refund amount] isn’t filled in',
    );
    expect(flagLabel(flag('url', 'https://evil.example/x'))).toBe(
      'Link not in the ticket: https://evil.example/x',
    );
    expect(flagLabel(flag('email', 'help@evil.example'))).toBe(
      'Email address not in the ticket: help@evil.example',
    );
    expect(flagLabel(flag('phone', '+1 (555) 010-9999'))).toBe(
      'Phone number not in the ticket: +1 (555) 010-9999',
    );
  });

  test('the Copy anyway question drops a clause whose count is zero, and pluralizes', () => {
    const placeholder = flag('placeholder', '[a]');
    const link = flag('url', 'evil.example');
    expect(copyQuestion([placeholder, placeholder, link])).toBe(
      'This draft has 2 unfilled placeholders and 1 link, email or phone number that isn’t in the ticket. Copy it anyway?',
    );
    expect(copyQuestion([placeholder])).toBe(
      'This draft has 1 unfilled placeholder. Copy it anyway?',
    );
    expect(copyQuestion([link, flag('email', 'a@evil.example')])).toBe(
      'This draft has 2 links, emails or phone numbers that aren’t in the ticket. Copy it anyway?',
    );
  });

  test('the flags’ key moves when what is flagged changes, not when it only moves', () => {
    const draft = 'Refund [refund amount].';
    const moved = `Hello. ${draft}`;
    expect(flagsKey(draftFlags(moved, TICKET))).toBe(flagsKey(draftFlags(draft, TICKET)));
    expect(flagsKey(draftFlags('Refund [amount].', TICKET))).not.toBe(
      flagsKey(draftFlags(draft, TICKET)),
    );
    expect(flagsKey([])).toBe('');
  });
});
