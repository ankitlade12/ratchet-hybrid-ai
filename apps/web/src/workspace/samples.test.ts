import { cleanTicket, cueFires, detectInjection } from '@ratchet/router';
import { describe, expect, test } from 'vitest';
import frozen from '../../public/datasets/frozen-30.json' with { type: 'json' };
import stream from '../../public/datasets/ratchet-tickets-300.json' with { type: 'json' };
import { SAMPLES, type Sample, sampleById } from './samples.ts';

// The five sample tickets (UI-SPEC W3, D-03): new Northwind Outfitters texts bundled in app code,
// never taken from the evaluation datasets, which stay unpublished.
const TABLE = [
  ['charged-twice', 'Two charges on my card for one order', 'Shows the urgency check'],
  ['missing-order', 'Still waiting on my tent', 'Shows a missing order number'],
  [
    'messy-thread',
    'Re: Re: Fwd: Return for my Kestrel trail runners',
    'Shows a messy email thread',
  ],
  [
    'every-field',
    'Marlow Canvas Duffel arrived torn (order NWO-58210)',
    'Shows every field filled in',
  ],
  [
    'product-question',
    'Is the Wren Packable Hammock machine washable?',
    'Shows a calm product question',
  ],
] as const;

// Every product, person, company and place name each body uses.
const NAMES: Record<(typeof TABLE)[number][0], readonly string[]> = {
  'charged-twice': ['Alder Camp Stove', 'Grace Whitfield'],
  'missing-order': ['Bramble 2-Person Tent', 'Theo Lindgren'],
  'messy-thread': [
    'Kestrel Trail Runners',
    'Odile Brennan',
    'Hollis & Grey',
    'Larkspur Lane',
    'Fairhaven',
  ],
  'every-field': ['Marlow Canvas Duffel', 'Marisol Vega'],
  'product-question': ['Wren Packable Hammock', 'Jonah Ferreira'],
};

const ORDER_ID = /\b[A-Z]{2,5}-\d{3,}\b/g;

function sample(id: string): Sample {
  const found = sampleById(id);
  expect(found, `no sample ${id}`).toBeDefined();
  return found as Sample;
}

describe('the sample tickets (W3)', () => {
  test('five samples, in order, with their subjects as first lines and their captions', () => {
    expect(SAMPLES.map(({ id, subject, caption }) => [id, subject, caption])).toEqual(TABLE);
    for (const { text, subject } of SAMPLES) expect(text.split('\n')[0]).toBe(subject);
  });

  test('only the charged-twice ticket fires the urgency check', () => {
    expect(SAMPLES.map(({ text }) => cueFires(cleanTicket(text)))).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
    // Not even in the quoted history the cleaner drops.
    for (const { text } of SAMPLES.slice(1)) expect(cueFires(text)).toBe(false);
  });

  test('no sample looks like instructions to an AI', () => {
    expect(SAMPLES.map(({ text }) => detectInjection(text).flagged)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  test('order IDs use the NWO- prefix, and the missing-order ticket has none', () => {
    expect(SAMPLES.map(({ text }) => [...new Set(text.match(ORDER_ID) ?? [])])).toEqual([
      ['NWO-30417'],
      [],
      ['NWO-44182'],
      ['NWO-58210'],
      [],
    ]);
  });

  test('the messy thread runs to 4,000 characters at most, the others to 1,500', () => {
    expect(SAMPLES.length).toBe(5);
    for (const { id, text } of SAMPLES)
      expect(text.length).toBeLessThanOrEqual(id === 'messy-thread' ? 4000 : 1500);
  });

  test('the messy thread cleans down to its newest message', () => {
    const { text } = sample('messy-thread');
    for (const history of ['wrote:', '> ', 'Forwarded message', 'Sent from my iPhone']) {
      expect(text).toContain(history);
    }
    const cleaned = cleanTicket(text);
    expect(cleaned).toContain('return label');
    expect(cleaned).toContain('NWO-44182');
    for (const dropped of [
      'wrote:',
      'Forwarded message',
      'Sent from my iPhone',
      'Larkspur Lane',
      '(555)',
    ]) {
      expect(cleaned).not.toContain(dropped);
    }
    expect(cleaned.length).toBeLessThan(text.length / 2);
  });

  test('the every-field ticket holds all four field values, as written', () => {
    const cleaned = cleanTicket(sample('every-field').text);
    for (const value of ['NWO-58210', 'Marlow Canvas Duffel', 'Marisol Vega', '$64.50']) {
      expect(cleaned).toContain(value);
    }
  });

  test('no subject, order ID, product or name occurs in either evaluation dataset', () => {
    const corpus = [...stream.tickets, ...frozen.tickets]
      .map((ticket) => `${ticket.subject}\n${ticket.body}`.toLowerCase())
      .join('\n');
    expect(corpus.length).toBeGreaterThan(100_000);
    for (const { id, subject, text } of SAMPLES) {
      const names = NAMES[id as keyof typeof NAMES];
      const terms = [subject, ...(text.match(ORDER_ID) ?? []), ...names];
      for (const term of terms) {
        // The list stays honest: every name it checks is in the sample.
        expect(text).toContain(term);
        expect(corpus.includes(term.toLowerCase()), `${id}: "${term}" is in a dataset`).toBe(false);
      }
    }
  });

  test('every capitalized name in a sample is new to both datasets, except the store’s and dates', () => {
    const corpus = [...stream.tickets, ...frozen.tickets]
      .map((ticket) => `${ticket.subject}\n${ticket.body}`.toLowerCase())
      .join('\n');
    // Runs of two or more capitalized words: people, products, companies, places.
    const PHRASE = /\b[A-Z][a-z]+(?: (?:& )?[A-Z][A-Za-z]+)+/g;
    // The made-up store is every ticket's store; greetings and weekdays are not names.
    const SHARED =
      /^(?:(?:Hello|Hi|On|The|Your|My) )?(?:Northwind Outfitters(?: Support| Orders)?|Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/;
    for (const { id, text } of SAMPLES) {
      for (const phrase of new Set(text.match(PHRASE) ?? [])) {
        if (SHARED.test(phrase)) continue;
        expect(corpus.includes(phrase.toLowerCase()), `${id}: "${phrase}" is in a dataset`).toBe(
          false,
        );
      }
    }
  });

  test('sampleById finds each sample by its id, and nothing else', () => {
    for (const [id] of TABLE) expect(sampleById(id)?.id).toBe(id);
    for (const id of ['nope', '', 'CHARGED-TWICE', '__proto__', 'constructor', 'toString']) {
      expect(sampleById(id)).toBeUndefined();
    }
  });
});
