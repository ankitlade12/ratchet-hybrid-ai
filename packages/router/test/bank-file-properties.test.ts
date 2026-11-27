// The property layer for the bank file (plan 05-02; D-22, T-05-03): the validator never throws, and
// refuses every value that is not a well-formed version 1 file, while a well-formed one reads back
// exactly as it was written.
import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import {
  BANK_FILE_FORMAT,
  BANK_FILE_VERSION,
  BANK_FILE_WARNING,
  type BankFile,
  serializeBankFile,
  validateBankFile,
} from '../src/bank-file/index.ts';
import { applyOutcome, emptyTrustState } from '../src/core/trust.ts';
import { versionKey } from '../src/core/version-key.ts';
import type { BankEntry } from '../src/ports.ts';
import {
  CATEGORY_KEYS,
  SENTIMENTS,
  type TriageAnswer,
  URGENCY_KEYS,
} from '../src/prompts/taxonomy.ts';

const settings = { seed: 5252, numRuns: 300 };
const PARTS = {
  teacherModelId: 'gemini-3.8-flash',
  groupHash: 'a'.repeat(64),
  chromeMajor: '157',
  browserBrand: 'Google Chrome',
};

const word = fc.constantFrom('kettle', 'lamp', 'charger', 'jacket', 'order', 'refund', 'late');
const field = fc.oneof(fc.constant(''), word);
const answer: fc.Arbitrary<TriageAnswer> = fc.record({
  category: fc.constantFrom(...CATEGORY_KEYS),
  urgency: fc.constantFrom(...URGENCY_KEYS),
  sentiment: fc.constantFrom(...SENTIMENTS),
  order_id: field,
  product: field,
  customer_name: field,
  amount: field,
});

function example(ticketId: string): fc.Arbitrary<BankEntry> {
  return fc
    .record({
      output: answer,
      text: fc.tuple(word, word, fc.nat(999)).map(([a, b, n]) => `${a} ${b} arrived late ${n}`),
      source: fc.constantFrom('cloud', 'agent', 'device'),
      createdAt: fc.nat(2_000_000_000),
      uses: fc.nat(40),
      agreeCount: fc.nat(40),
      disagreeCount: fc.nat(40),
      excluded: fc.boolean(),
    })
    .map(
      (e): BankEntry => ({
        id: ticketId,
        ticketId,
        task: 'triage',
        inputText: e.text,
        output: e.output,
        source: e.source,
        createdAt: e.createdAt,
        uses: e.uses,
        agreeCount: e.agreeCount,
        disagreeCount: e.disagreeCount,
        excluded: e.excluded,
        version: versionKey('triage', PARTS),
      }),
    );
}

const outcomes = fc.array(
  fc.record({ category: fc.constantFrom(...CATEGORY_KEYS), agree: fc.boolean() }),
  { maxLength: 40 },
);

const trust = outcomes.map((list) => {
  let state = emptyTrustState();
  for (const [i, o] of list.entries()) {
    state = applyOutcome(state, { ticketId: `O${i}`, category: o.category, agree: o.agree, at: i });
  }
  return { group: 'triage' as const, versionKey: versionKey('triage', PARTS), state };
});

const wellFormed: fc.Arbitrary<BankFile> = fc
  .uniqueArray(fc.stringMatching(/^[A-Z][0-9]{1,4}$/), { minLength: 1, maxLength: 6 })
  .chain((ids) => fc.tuple(fc.tuple(...ids.map(example)), fc.option(trust, { nil: undefined })))
  .map(([examples, record]) => ({
    format: BANK_FILE_FORMAT,
    version: BANK_FILE_VERSION,
    exportedAt: '2026-11-25T18:00:00.000Z',
    containsCustomerData: true,
    warning: BANK_FILE_WARNING,
    source: 'export',
    examples,
    ...(record === undefined ? {} : { trust: [record] }),
  }));

test.prop([fc.string()], settings)('validateBankFile never throws on any string', (text) => {
  expect(() => validateBankFile(text)).not.toThrow();
});

test.prop([fc.jsonValue()], settings)(
  'refuses every JSON value that is not a well-formed version 1 file, and never throws',
  (value) => {
    expect(validateBankFile(JSON.stringify(value)).ok).toBe(false);
  },
);

test.prop([wellFormed], settings)(
  'a well-formed file reads back exactly as written',
  (original) => {
    const result = validateBankFile(serializeBankFile(original));
    expect(result.ok && result.file).toEqual(original);
  },
);

test.prop([wellFormed, fc.nat(), fc.string({ maxLength: 3 })], settings)(
  'a well-formed file with a stretch of its text replaced never throws',
  (original, at, junk) => {
    const text = serializeBankFile(original);
    const start = at % text.length;
    expect(() =>
      validateBankFile(text.slice(0, start) + junk + text.slice(start + 3)),
    ).not.toThrow();
  },
);

test.prop([wellFormed], settings)('serializing what was read gives the same bytes', (original) => {
  const result = validateBankFile(serializeBankFile(original));
  expect(result.ok && serializeBankFile(result.file)).toBe(serializeBankFile(original));
});
