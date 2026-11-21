// The example vote, Gates 1 to 3 and the streaming enum scanner (plan 02-09; D-05, D-06, D-07, D-10;
// ROUTE-03). Every gate is a pure function, so its boundaries are pinned here directly; the router's
// use of them is in route-flow.test.ts.
import { describe, expect, it } from 'vitest';
import {
  completedEnumFields,
  exampleVote,
  type Gate1Input,
  gate1,
  gate2,
  gate3,
  parseTriage,
  ungroundedFields,
} from '../src/core/gates.ts';
import type { RouterConfig, TrustSnapshot } from '../src/ports.ts';
import { answerJson } from '../src/prompts/prompt.ts';
import { type Category, FIELDS, TRIAGE_KEYS, type TriageAnswer } from '../src/prompts/taxonomy.ts';

const ALL_ON: RouterConfig = {
  name: 'gates-test',
  retrieval: true,
  gates: { trust: true, vote: true, validity: true },
  shadow: false,
  answerer: 'model',
  route: 'device-first',
};

function config(off: { retrieval?: false; trust?: false; vote?: false; validity?: false }) {
  return {
    ...ALL_ON,
    retrieval: off.retrieval ?? true,
    gates: {
      trust: off.trust ?? true,
      vote: off.vote ?? true,
      validity: off.validity ?? true,
    },
  } satisfies RouterConfig;
}

const TAU = 0.9;
const TRUSTED: TrustSnapshot = { bound: 0.95, n: 200, agree: 196, demoted: [] };

// Every Gate 1 check holds: a test breaks one at a time.
function gate1Input(overrides: Partial<Gate1Input> = {}): Gate1Input {
  return {
    killSwitch: false,
    availability: 'available',
    zombie: false,
    tooLong: false,
    bankSize: 3,
    bankMin: 3,
    trust: TRUSTED,
    tau: TAU,
    config: ALL_ON,
    ...overrides,
  };
}

const CLEANED =
  'Refund for my boots\nHi, I returned the Trail Boots on ORD-48213 and want my $49.99 back.\nThanks,\nMaya Patel';

const ANSWER: TriageAnswer = {
  category: 'refund_request',
  urgency: 'medium',
  sentiment: 'negative',
  order_id: 'ORD-48213',
  product: 'Trail Boots',
  customer_name: 'Maya Patel',
  amount: '$49.99',
};

const NO_FIELDS: TriageAnswer = {
  ...ANSWER,
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};

const A: Category = 'refund_request';
const B: Category = 'damaged_item';
const C: Category = 'shipping_delay';

describe('exampleVote (D-06)', () => {
  it('gives the category that at least 2 of the top 3 examples share', () => {
    expect(exampleVote([A, A, B])).toBe(A);
    expect(exampleVote([B, A, A])).toBe(A);
    expect(exampleVote([A, B, A])).toBe(A);
    expect(exampleVote([A, A, A])).toBe(A);
    expect(exampleVote([A, A])).toBe(A);
  });

  it('gives null for a 1-1-1 split, two different examples, one example or none', () => {
    expect(exampleVote([A, B, C])).toBeNull();
    expect(exampleVote([A, B])).toBeNull();
    expect(exampleVote([A])).toBeNull();
    expect(exampleVote([])).toBeNull();
  });

  it('counts the top 3 only', () => {
    expect(exampleVote([A, B, C, C])).toBeNull();
  });
});

describe('gate1 (D-05)', () => {
  it('passes when every check holds', () => {
    expect(gate1(gate1Input())).toEqual({ pass: true, reasons: [] });
  });

  it('passes with a trust bound exactly at tau and fails with trust_low just below it', () => {
    const at = gate1(gate1Input({ trust: { ...TRUSTED, bound: TAU } }));
    const below = gate1(gate1Input({ trust: { ...TRUSTED, bound: TAU - 1e-12 } }));
    expect(at).toEqual({ pass: true, reasons: [] });
    expect(below).toEqual({ pass: false, reasons: ['trust_low'] });
  });

  it('passes with exactly bank_min_size entries and fails with bank_too_small at one fewer', () => {
    expect(gate1(gate1Input({ bankSize: 3, bankMin: 3 }))).toEqual({ pass: true, reasons: [] });
    expect(gate1(gate1Input({ bankSize: 2, bankMin: 3 }))).toEqual({
      pass: false,
      reasons: ['bank_too_small'],
    });
  });

  it('fails with kill_switch when the kill switch is on', () => {
    expect(gate1(gate1Input({ killSwitch: true }))).toEqual({
      pass: false,
      reasons: ['kill_switch'],
    });
  });

  it('fails with nano_missing for every availability other than available', () => {
    for (const availability of ['downloadable', 'downloading', 'unavailable'] as const) {
      expect(gate1(gate1Input({ availability }))).toEqual({
        pass: false,
        reasons: ['nano_missing'],
      });
    }
  });

  it('fails with nano_unavailable when a zombie holds the device lane', () => {
    expect(gate1(gate1Input({ zombie: true }))).toEqual({
      pass: false,
      reasons: ['nano_unavailable'],
    });
  });

  it('fails with too_long_for_device when no prompt fits the device', () => {
    expect(gate1(gate1Input({ tooLong: true }))).toEqual({
      pass: false,
      reasons: ['too_long_for_device'],
    });
  });

  it('lists every failure in the fixed order: kill_switch, nano_missing, nano_unavailable, too_long_for_device, bank_too_small, trust_low', () => {
    const result = gate1({
      killSwitch: true,
      availability: 'unavailable',
      zombie: true,
      tooLong: true,
      bankSize: 0,
      bankMin: 3,
      trust: { bound: 0.1, n: 0, agree: 0, demoted: [] },
      tau: TAU,
      config: ALL_ON,
    });
    expect(result).toEqual({
      pass: false,
      reasons: [
        'kill_switch',
        'nano_missing',
        'nano_unavailable',
        'too_long_for_device',
        'bank_too_small',
        'trust_low',
      ],
    });
  });

  it('checks trust_low only with the trust gate on, and bank_too_small only with retrieval on', () => {
    const low = { bound: 0.1, n: 0, agree: 0, demoted: [] };
    expect(gate1(gate1Input({ trust: low, config: config({ trust: false }) }))).toEqual({
      pass: true,
      reasons: [],
    });
    expect(gate1(gate1Input({ bankSize: 0, config: config({ retrieval: false }) }))).toEqual({
      pass: true,
      reasons: [],
    });
  });
});

describe('gate2 (D-05, D-06, D-10)', () => {
  it('passes a category that equals the vote and is not demoted, with voteAgreed true', () => {
    expect(gate2({ category: A, vote: A, demoted: [], config: ALL_ON })).toEqual({
      pass: true,
      reasons: [],
      voteAgreed: true,
    });
  });

  it('fails a null vote with vote_no_majority and voteAgreed false', () => {
    expect(gate2({ category: A, vote: null, demoted: [], config: ALL_ON })).toEqual({
      pass: false,
      reasons: ['vote_no_majority'],
      voteAgreed: false,
    });
  });

  it('fails a category other than the vote with vote_disagreed and voteAgreed false', () => {
    expect(gate2({ category: A, vote: B, demoted: [], config: ALL_ON })).toEqual({
      pass: false,
      reasons: ['vote_disagreed'],
      voteAgreed: false,
    });
  });

  it('fails a demoted category equal to the vote with category_demoted and keeps voteAgreed true', () => {
    expect(gate2({ category: A, vote: A, demoted: [A], config: ALL_ON })).toEqual({
      pass: false,
      reasons: ['category_demoted'],
      voteAgreed: true,
    });
  });

  it('lists the vote reason before category_demoted', () => {
    expect(gate2({ category: A, vote: B, demoted: [A], config: ALL_ON })).toEqual({
      pass: false,
      reasons: ['vote_disagreed', 'category_demoted'],
      voteAgreed: false,
    });
  });

  it('ignores another demoted category', () => {
    expect(gate2({ category: A, vote: A, demoted: [B, C], config: ALL_ON })).toEqual({
      pass: true,
      reasons: [],
      voteAgreed: true,
    });
  });

  it('checks the vote only with the vote gate on, and voteAgreed is then true', () => {
    const off = config({ vote: false });
    for (const vote of [null, B]) {
      expect(gate2({ category: A, vote, demoted: [], config: off })).toEqual({
        pass: true,
        reasons: [],
        voteAgreed: true,
      });
    }
  });

  it('checks demotion only with the trust gate on', () => {
    expect(gate2({ category: A, vote: A, demoted: [A], config: config({ trust: false }) })).toEqual(
      { pass: true, reasons: [], voteAgreed: true },
    );
  });
});

describe('parseTriage (D-07)', () => {
  it('accepts escaped keys and enum values', () => {
    const escaped = answerJson(ANSWER)
      .replace('category', 'cate\\u0067ory')
      .replace('refund_request', 'refund\\u005frequest');
    expect(parseTriage(escaped)).toEqual({ ok: true, answer: ANSWER });
  });

  it('ignores nested enums and quoted key-looking text in extra fields', () => {
    const text = JSON.stringify({
      extra: [{ category: 'wrong_item', urgency: 'high', sentiment: 'positive' }],
      note: 'a backslash \\ and "category":"wrong_item" with } { punctuation',
      ...ANSWER,
    });
    expect(parseTriage(text)).toEqual({ ok: true, answer: ANSWER });
  });

  it('rejects contradictory middle duplicates even when first and last values agree', () => {
    for (const [key, other] of [
      ['category', 'wrong_item'],
      ['urgency', 'high'],
      ['sentiment', 'positive'],
    ] as const) {
      const text = `{"${key}":"${ANSWER[key]}","${key}":"${other}",${answerJson(ANSWER).slice(1)}`;
      expect(parseTriage(text), key).toEqual({ ok: false });
    }
  });

  it('accepts repeated identical decoded enum values', () => {
    const text = `{"cate\\u0067ory":"refund\\u005frequest",${answerJson(ANSWER).slice(1)}`;
    expect(parseTriage(text)).toEqual({ ok: true, answer: ANSWER });
  });

  it('accepts all 7 keys as strings, with empty field values', () => {
    expect(parseTriage(answerJson(ANSWER))).toEqual({ ok: true, answer: ANSWER });
    expect(parseTriage(answerJson(NO_FIELDS))).toEqual({ ok: true, answer: NO_FIELDS });
  });

  it('strips a leading Markdown json code fence and its closing fence, as spike 001 parseAnswer does', () => {
    for (const text of [
      `\`\`\`json\n${answerJson(ANSWER)}\n\`\`\``,
      `\`\`\`JSON ${answerJson(ANSWER)}\`\`\``,
      `  \`\`\`\n${answerJson(ANSWER)}\n\`\`\`\n`,
    ]) {
      expect(parseTriage(text)).toEqual({ ok: true, answer: ANSWER });
    }
  });

  it('ignores keys outside the 7', () => {
    expect(parseTriage(JSON.stringify({ ...ANSWER, note: 'extra' }))).toEqual({
      ok: true,
      answer: ANSWER,
    });
  });

  it('rejects an answer missing any of the 7 keys', () => {
    for (const key of TRIAGE_KEYS) {
      const partial: Record<string, unknown> = { ...ANSWER };
      delete partial[key];
      expect(parseTriage(JSON.stringify(partial)), key).toEqual({ ok: false });
    }
  });

  it('rejects a null or numeric field value', () => {
    for (const key of FIELDS) {
      for (const value of [null, 49.99]) {
        expect(parseTriage(JSON.stringify({ ...ANSWER, [key]: value })), key).toEqual({
          ok: false,
        });
      }
    }
  });

  it('rejects a category, urgency or sentiment outside the taxonomy', () => {
    for (const bad of [{ category: 'teleport' }, { urgency: 'urgent' }, { sentiment: 'angry' }]) {
      expect(parseTriage(JSON.stringify({ ...ANSWER, ...bad }))).toEqual({ ok: false });
    }
  });

  it('rejects text that is not one JSON object', () => {
    for (const text of [
      '',
      'Sure! The category is refund_request.',
      answerJson(ANSWER).slice(0, -1),
      'null',
      '42',
      '"refund_request"',
      '[]',
      JSON.stringify([ANSWER]),
    ]) {
      expect(parseTriage(text), text).toEqual({ ok: false });
    }
  });

  it('rejects an answer whose repeated enum key contradicts the value its stream showed first', () => {
    const repeated = `{"category":"damaged_item",${answerJson(ANSWER).slice(1)}`;
    expect(JSON.parse(repeated).category).toBe('refund_request');
    expect(parseTriage(repeated)).toEqual({ ok: false });
  });
});

describe('ungroundedFields (D-07)', () => {
  it('lists each non-empty field whose value is absent from the cleaned text, in field order', () => {
    const answer = { ...ANSWER, amount: '$50.00', order_id: 'ORD-48218' };
    expect(ungroundedFields(answer, CLEANED)).toEqual(['order_id', 'amount']);
  });

  it('matches across case, whitespace and NFKC differences', () => {
    const answer = {
      ...ANSWER,
      order_id: 'ＯＲＤ－４８２１３',
      product: 'TRAIL   boots',
      customer_name: ' maya\npatel ',
    };
    expect(ungroundedFields(answer, CLEANED)).toEqual([]);
  });

  it('compares strings by substring with no numeric coercion, so $49.99 does not ground $49.990', () => {
    expect(ungroundedFields({ ...ANSWER, amount: '$49.990' }, CLEANED)).toEqual(['amount']);
    expect(ungroundedFields({ ...ANSWER, amount: '$49.9' }, CLEANED)).toEqual([]);
  });

  it('always lets empty field values pass', () => {
    expect(ungroundedFields(NO_FIELDS, 'Help\nMy order is late.')).toEqual([]);
    expect(ungroundedFields(NO_FIELDS, '')).toEqual([]);
  });
});

describe('gate3 (D-07)', () => {
  it('passes a parsed, grounded answer and returns it', () => {
    expect(gate3(answerJson(ANSWER), CLEANED, ALL_ON)).toEqual({
      pass: true,
      reasons: [],
      answer: ANSWER,
    });
  });

  it('fails empty text with invalid_output and no answer', () => {
    expect(gate3('', CLEANED, ALL_ON)).toEqual({
      pass: false,
      reasons: ['invalid_output'],
      answer: null,
    });
  });

  it('fails unparseable text with invalid_output and no answer, with the validity gate off too', () => {
    for (const gates of [ALL_ON, config({ validity: false })]) {
      expect(gate3('{"category":"refund_request",', CLEANED, gates)).toEqual({
        pass: false,
        reasons: ['invalid_output'],
        answer: null,
      });
    }
  });

  it('fails an ungrounded value with ungrounded_value and keeps the parsed answer', () => {
    const invented = { ...ANSWER, order_id: 'ORD-48218' };
    expect(gate3(answerJson(invented), CLEANED, ALL_ON)).toEqual({
      pass: false,
      reasons: ['ungrounded_value'],
      answer: invented,
    });
  });

  it('checks grounding only with the validity gate on', () => {
    const invented = { ...ANSWER, order_id: 'ORD-48218' };
    expect(gate3(answerJson(invented), CLEANED, config({ validity: false }))).toEqual({
      pass: true,
      reasons: [],
      answer: invented,
    });
  });
});

describe('completedEnumFields (ARCHITECTURE section 4)', () => {
  it('ignores nested objects, arrays and string contents before the root enums complete', () => {
    const prefix = JSON.stringify({
      extra: [{ category: 'wrong_item', urgency: 'high', sentiment: 'positive' }],
      note: 'slash \\ quote "category":"wrong_item" and braces } {',
    }).slice(0, -1);
    for (let end = 0; end <= prefix.length; end += 1) {
      expect(completedEnumFields(prefix.slice(0, end))).toEqual({});
    }
    expect(completedEnumFields(`${prefix},"category":"refund_request"`)).toEqual({
      category: 'refund_request',
    });
  });

  it('decodes escaped keys and values only after their closing quote, across every chunk split', () => {
    const text = '{"cate\\u0067ory":"refund\\u005frequest"';
    for (let end = 0; end < text.length; end += 1) {
      expect(completedEnumFields(text.slice(0, end))).toEqual({});
    }
    expect(completedEnumFields(text)).toEqual({ category: 'refund_request' });
  });

  it('keeps the first completed enum when a later duplicate contradicts it', () => {
    expect(completedEnumFields('{"category":"wrong_item","category":"refund_request"}')).toEqual({
      category: 'wrong_item',
    });
  });

  it('returns nothing for a category that is still streaming', () => {
    expect(completedEnumFields('{"category":"refund_req')).toEqual({});
  });

  it('returns the category once its closing quote is in the buffer', () => {
    expect(completedEnumFields('{"category":"refund_request"')).toEqual({
      category: 'refund_request',
    });
  });

  it('returns each enum key as its value completes, while the buffer grows', () => {
    const text = answerJson(ANSWER);
    for (let end = 0; end <= text.length; end += 1) {
      const buffer = text.slice(0, end);
      const expected = Object.fromEntries(
        (['category', 'urgency', 'sentiment'] as const)
          .filter((key) => buffer.includes(`"${key}":"${ANSWER[key]}"`))
          .map((key) => [key, ANSWER[key]]),
      );
      expect(completedEnumFields(buffer), buffer).toEqual(expected);
    }
  });

  it('never returns a value outside the enum, even one with a valid prefix', () => {
    expect(
      completedEnumFields('{"category":"refund_requests","urgency":"urgent","sentiment":"angry"}'),
    ).toEqual({});
    expect(completedEnumFields('{"category":"wrong_item')).toEqual({});
    expect(completedEnumFields('{"subcategory":"wrong_item"')).toEqual({});
  });

  it('reads JSON whitespace around the colon', () => {
    expect(completedEnumFields('{ "category" : "damaged_item" ,\n "urgency":\t"high"')).toEqual({
      category: 'damaged_item',
      urgency: 'high',
    });
  });
});
