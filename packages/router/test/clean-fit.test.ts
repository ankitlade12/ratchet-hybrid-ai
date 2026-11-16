import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanTicket, normalizeForMatch, ticketText } from '../src/prompts/clean.ts';
import {
  capExample,
  DEVICE_TOKEN_CAP,
  EXAMPLE_CHAR_CAP,
  estimateTokens,
  fitDevicePrompt,
  OUTPUT_RESERVE,
} from '../src/prompts/fit.ts';
import { answerJson } from '../src/prompts/prompt.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';

// The attribution line the dataset assembler writes, and a latest message that is already clean, so
// every history fixture must clean back to exactly LATEST.
const ATTRIBUTION =
  'On Mon, Nov 9, 2026 at 10:14 AM Northwind Outfitters Support <support@northwind.example> wrote:';
const LATEST = 'Re: Refund for ORD-48213\n\nHi,\nThe refund has not arrived.\nThanks,\nMaya Patel';
const HISTORY = 'Hi Maya,\nWe issued the refund for ORD-11111 today.\nNorthwind Outfitters Support';

type Case = { name: string; input: string; output: string };

const CASES: Case[] = [
  {
    name: 'drops quoted > lines and keeps the subject and the latest message',
    input: 'Subject\n\nHello\n> old line\nThanks',
    output: 'Subject\n\nHello\nThanks',
  },
  {
    name: 'drops a quoted line that is indented',
    input: 'Subject\nHello\n   > indented quote\nBye',
    output: 'Subject\nHello\nBye',
  },
  {
    name: 'drops a one-line On … wrote: attribution and everything after it',
    input: `${LATEST}\n\n${ATTRIBUTION}\n${HISTORY}`,
    output: LATEST,
  },
  {
    name: 'drops an attribution wrapped before the address, with wrote: on the second line',
    input: `${LATEST}\n\nOn Mon, Nov 9, 2026 at 10:14 AM Northwind Outfitters Support\n<support@northwind.example> wrote:\n${HISTORY}`,
    output: LATEST,
  },
  {
    name: 'drops an attribution wrapped before wrote:',
    input: `${LATEST}\n\nOn Mon, Nov 9, 2026 at 10:14 AM Northwind Outfitters Support <support@northwind.example>\nwrote:\n${HISTORY}`,
    output: LATEST,
  },
  {
    name: 'keeps a latest-message line starting with On when the attribution is the next line',
    input: `Subject\nOn Monday I asked for a refund.\n${ATTRIBUTION}\n${HISTORY}`,
    output: 'Subject\nOn Monday I asked for a refund.',
  },
  {
    name: 'keeps a line ending in wrote: that no On line starts',
    input: 'Subject\nMy friend wrote:\nIt works now',
    output: 'Subject\nMy friend wrote:\nIt works now',
  },
  {
    name: 'drops an Outlook From/Sent/To/Subject block and everything after it',
    input: `${LATEST}\n\nFrom: Northwind Outfitters Support <support@northwind.example>\nSent: Monday, November 9, 2026 10:14 AM\nTo: Maya Patel\nSubject: Re: your order\n\n${HISTORY}`,
    output: LATEST,
  },
  {
    name: 'drops a From/Date/Subject block and everything after it',
    input: `${LATEST}\nFrom: support@northwind.example\nDate: Nov 9, 2026\nSubject: Your refund\n${HISTORY}`,
    output: LATEST,
  },
  {
    name: 'keeps a From: line that no header lines follow',
    input: 'Subject\nFrom: the warehouse, it seems\nThe box was empty.',
    output: 'Subject\nFrom: the warehouse, it seems\nThe box was empty.',
  },
  {
    name: 'drops an Original Message separator and everything after it',
    input: `${LATEST}\n-----Original Message-----\n${HISTORY}`,
    output: LATEST,
  },
  {
    name: 'drops a Forwarded message separator and everything after it',
    input: `${LATEST}\n\n---------- Forwarded message ---------\n${HISTORY}`,
    output: LATEST,
  },
  {
    name: 'cuts at a "-- " signature line and everything after it',
    input: `${LATEST}\n-- \nPine Hollow Paddling Club\nOut on the water most weekends`,
    output: LATEST,
  },
  {
    name: 'cuts at a "--" signature line and everything after it',
    input: `${LATEST}\n--\nPine Hollow Paddling Club`,
    output: LATEST,
  },
  {
    name: 'drops a Sent from my line alone',
    input: 'Subject\nHello\nSent from my iPhone\nThanks',
    output: 'Subject\nHello\nThanks',
  },
  {
    name: 'turns paragraphs and line breaks into newlines and strips the tags',
    input: '<p>Hi</p><p>Order<br>ORD-12345</p>',
    output: 'Hi\nOrder\nORD-12345',
  },
  {
    name: 'strips known tags with attributes, self-closing and in upper case',
    input: '<DIV class="x"><span style="color:red">Hi</span><br/><img src="a.png"/>there</DIV>',
    output: 'Hi\nthere',
  },
  {
    name: 'removes head and style elements with their content',
    input:
      '<html><head><title>T</title><style>p { margin: 0; }</style></head><body><p>A</p><style>.x { color: red; }</style><p>B</p></body></html>',
    output: 'A\nB',
  },
  {
    name: 'decodes named and numeric entities',
    input:
      'Tom &amp; Jerry&nbsp;said &#39;hi&#39; and &quot;ok&quot;, 1 &lt; 2 &gt; 0, &apos;&#x41;&#66;',
    output: "Tom & Jerry said 'hi' and \"ok\", 1 < 2 > 0, 'AB",
  },
  {
    name: 'keeps text that only looks like a tag',
    input: 'Subject\nI <3 this lamp\nRef <ticket-ab12> and <abbr>',
    output: 'Subject\nI <3 this lamp\nRef <ticket-ab12> and <abbr>',
  },
  {
    name: 'keeps an out-of-range numeric entity as written',
    input: 'Subject\nCodes &#0; &#xD800; &#99999999;',
    output: 'Subject\nCodes &#0; &#xD800; &#99999999;',
  },
  {
    name: 'applies NFKC to ligatures and full-width characters',
    input: 'ﬁle ＯＲＤ－１２３４５',
    output: 'file ORD-12345',
  },
  {
    name: 'collapses spaces and tabs, trims line ends and keeps at most one blank line',
    input: 'Subject\t \n\nHello   there\t\tfriend  \n\n\n\n\nBye  ',
    output: 'Subject\n\nHello there friend\n\nBye',
  },
  {
    name: 'removes leading and trailing blank lines',
    input: '\n\n  \nSubject\nBody\n\n \n',
    output: 'Subject\nBody',
  },
  {
    name: 'normalizes CRLF and CR line endings',
    input: 'Subject\r\nHello\rBye',
    output: 'Subject\nHello\nBye',
  },
  {
    name: 'keeps a subject starting with Re:',
    input: 'Re: Order ORD-12345\nWhere is it?',
    output: 'Re: Order ORD-12345\nWhere is it?',
  },
  {
    name: 'keeps a subject starting with Fwd:',
    input: 'Fwd: Re: Lamp\nSee the note below.',
    output: 'Fwd: Re: Lamp\nSee the note below.',
  },
  {
    name: 'never drops the first line, which is the subject',
    input: 'Sent from my phone: lamp broken\nThe Lumen Desk Lamp arrived cracked.',
    output: 'Sent from my phone: lamp broken\nThe Lumen Desk Lamp arrived cracked.',
  },
  { name: 'returns the empty string for empty input', input: '', output: '' },
  { name: 'returns the empty string for whitespace-only input', input: ' \n\t ', output: '' },
];

describe('cleanTicket', () => {
  // A plain loop, not it.each: Vitest cuts interpolated $name values to 40 characters.
  for (const { name, input, output } of CASES) {
    it(name, () => {
      expect(cleanTicket(input)).toBe(output);
    });
  }

  it('is idempotent on every fixture', () => {
    for (const { input } of CASES) expect(cleanTicket(cleanTicket(input))).toBe(cleanTicket(input));
  });

  it('returns NFKC-normalized text, so lengths count UTF-16 units of the normalized string', () => {
    for (const { input } of CASES) {
      const cleaned = cleanTicket(input);
      expect(cleaned).toBe(cleaned.normalize('NFKC'));
    }
  });
});

describe('normalizeForMatch', () => {
  it('applies NFKC, trims, collapses whitespace runs to one space and lowercases', () => {
    expect(normalizeForMatch('  Maya\n PATEL ')).toBe('maya patel');
    expect(normalizeForMatch('ＭＡＹＡ\tPatel')).toBe('maya patel');
  });
});

describe('ticketText', () => {
  it('joins the subject and the body with one newline', () => {
    expect(ticketText('Lamp broken', 'It arrived cracked.')).toBe(
      'Lamp broken\nIt arrived cracked.',
    );
  });
});

// Prompt fitting (plan 02-09; D-26, WORK-14). Boundaries come from the formula: a prompt fits when
// ceil((system + schema + prompt characters) / 3) is at most 9,216 - 512 = 8,704 tokens, so at most
// 3 x 8,704 = 26,112 characters.
const BUDGET_CHARS = 3 * (9216 - 512);

describe('the device budget constants (D-26)', () => {
  it("holds Nano's 9,216-token cap, the 512-token output reserve and the 1,500-character example cap", () => {
    expect(DEVICE_TOKEN_CAP).toBe(9216);
    expect(OUTPUT_RESERVE).toBe(512);
    expect(EXAMPLE_CHAR_CAP).toBe(1500);
  });
});

describe('estimateTokens (D-26)', () => {
  it('is ceil(characters / 3): 3 characters are 1 token and 4 are 2', () => {
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcd')).toBe(2);
    expect(estimateTokens('ab')).toBe(1);
    expect(estimateTokens('')).toBe(0);
  });

  it('never rounds down', () => {
    expect(estimateTokens('a'.repeat(3001))).toBe(1001);
    expect(estimateTokens('a'.repeat(3002))).toBe(1001);
  });

  it('estimates its texts together, never rounding each one', () => {
    expect(estimateTokens('a', 'b', 'c')).toBe(1);
    expect(estimateTokens('abcd', 'ab')).toBe(2);
  });
});

describe('capExample (D-26)', () => {
  it('keeps a text of up to 1,500 characters as it is', () => {
    expect(capExample('Short ticket\nIt is late.')).toBe('Short ticket\nIt is late.');
    const exact = `${'word '.repeat(299)}word`;
    expect(exact).toHaveLength(1499);
    expect(capExample(exact)).toBe(exact);
    expect(capExample(`${exact}s`)).toBe(`${exact}s`);
  });

  it('cuts a longer text at the last whitespace before 1,500 and appends " …"', () => {
    expect(capExample(`${'a'.repeat(1490)} ${'b'.repeat(20)}`)).toBe(`${'a'.repeat(1490)} …`);
    expect(capExample(`${'a'.repeat(1499)} ${'b'.repeat(10)}`)).toBe(`${'a'.repeat(1499)} …`);
    // A space at index 1,500 is not before 1,500: the cut falls back to the space at 1,400.
    const late = `${'a'.repeat(1400)} ${'c'.repeat(99)} ${'d'.repeat(10)}`;
    expect(capExample(late)).toBe(`${'a'.repeat(1400)} …`);
  });

  it('cuts at a line break too, and leaves no whitespace before the mark', () => {
    expect(capExample(`${'a'.repeat(1490)}\n\n${'b'.repeat(20)}`)).toBe(`${'a'.repeat(1490)} …`);
  });

  it('cuts at exactly 1,500 characters when no whitespace comes before them', () => {
    expect(capExample('a'.repeat(1600))).toBe(`${'a'.repeat(1500)} …`);
  });
});

describe('fitDevicePrompt (D-26)', () => {
  const system = 'S'.repeat(1982);
  const schema = 'J'.repeat(601);
  const fitting = 'p'.repeat(BUDGET_CHARS - system.length - schema.length);
  const over = `${fitting}p`;

  it('fits a total of exactly 26,112 characters, the 8,704-token budget, and steps down at 26,113', () => {
    expect(estimateTokens(system, schema, fitting)).toBe(8704);
    expect(estimateTokens(system, schema, over)).toBe(8705);
    expect(fitDevicePrompt(system, schema, [{ used: 1, prompt: fitting }])).toEqual({
      ok: true,
      used: 1,
      prompt: fitting,
    });
    expect(
      fitDevicePrompt(system, schema, [
        { used: 2, prompt: over },
        { used: 1, prompt: fitting },
      ]),
    ).toEqual({ ok: true, used: 1, prompt: fitting });
  });

  it('counts the system prompt and the schema text with the prompt', () => {
    const alone = [{ used: 0, prompt: 'p'.repeat(BUDGET_CHARS) }];
    expect(fitDevicePrompt('', '', alone)).toMatchObject({ ok: true, used: 0 });
    expect(fitDevicePrompt('s', '', alone)).toEqual({ ok: false });
    expect(fitDevicePrompt('', 'j', alone)).toEqual({ ok: false });
  });

  it('returns the first candidate that fits, in the order given', () => {
    const candidates = [
      { used: 3, prompt: 'three examples' },
      { used: 2, prompt: 'two' },
    ];
    expect(fitDevicePrompt(system, schema, candidates)).toEqual({
      ok: true,
      used: 3,
      prompt: 'three examples',
    });
  });

  it('returns ok false when no candidate fits, and for no candidates', () => {
    const candidates = [3, 2, 1].map((used) => ({ used, prompt: over }));
    expect(fitDevicePrompt(system, schema, candidates)).toEqual({ ok: false });
    expect(fitDevicePrompt(system, schema, [])).toEqual({ ok: false });
  });
});

describe('OUTPUT_RESERVE, set from measurement (D-26)', () => {
  type SpikeRecord = { id: string; nano3goldV2: { ok: boolean; answer?: TriageAnswer } };

  it("is at least twice the largest estimate of spike 001's recorded Nano answers on the dev fixture", () => {
    const fixture = JSON.parse(
      readFileSync(new URL('./fixtures/spike-001/followup-latest.json', import.meta.url), 'utf8'),
    ) as { records: SpikeRecord[] };
    const answers = fixture.records.flatMap(({ nano3goldV2 }) =>
      nano3goldV2.ok && nano3goldV2.answer !== undefined ? [nano3goldV2.answer] : [],
    );
    expect(answers).toHaveLength(114);
    const largest = Math.max(...answers.map((answer) => estimateTokens(answerJson(answer))));
    // Measured on 2026-11-16: T007's answer is 176 characters, 59 tokens.
    expect(largest).toBe(59);
    expect(OUTPUT_RESERVE).toBeGreaterThanOrEqual(2 * largest);
  });
});
