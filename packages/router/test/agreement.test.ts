import { expect, test } from 'vitest';
import {
  draftAgrees,
  fieldF1,
  triageAgrees,
  urgencyAgrees,
  wordEditRatio,
} from '../src/core/agreement.ts';
import type { TriageAnswer } from '../src/prompts/taxonomy.ts';

const empty: TriageAnswer = {
  category: 'refund_request',
  urgency: 'low',
  sentiment: 'neutral',
  order_id: '',
  product: '',
  customer_name: '',
  amount: '',
};

test('field F1 skips empty pairs and includes one-sided misses', () => {
  expect(fieldF1(empty, empty)).toBe(1);
  expect(fieldF1({ ...empty, product: 'coat' }, empty)).toBe(0);
  expect(fieldF1(empty, { ...empty, product: 'coat' })).toBe(0);
});
test('triage accepts exactly 0.8 but requires the same category', () => {
  const gold = { ...empty, product: 'coat', customer_name: 'maya' };
  const pred = { ...gold, order_id: '123' };
  expect(fieldF1(pred, gold)).toBe(0.8);
  expect(triageAgrees(pred, gold)).toBe(true);
  expect(triageAgrees(pred, { ...gold, category: 'wrong_item' })).toBe(false);
});
test('normalized values match only under the same field', () => {
  const gold = { ...empty, customer_name: 'maya patel', product: 'coat' };
  expect(fieldF1({ ...gold, customer_name: ' Ｍaya  PATEL ' }, gold)).toBe(1);
  expect(fieldF1({ ...gold, customer_name: 'coat', product: 'maya patel' }, gold)).toBe(0);
});
test.each([
  ['low', 'low', true],
  ['medium', 'low', true],
  ['high', 'medium', true],
  ['low', 'medium', false],
  ['low', 'high', false],
  ['high', 'low', false],
] as const)('urgency %s against %s agrees: %s', (pred, gold, expected) => {
  expect(urgencyAgrees(pred, gold)).toBe(expected);
});
test('word edit distance handles substitution insertion deletion and empty inputs', () => {
  expect(wordEditRatio('a b c', 'a b c')).toBe(0);
  expect(wordEditRatio('a b c', 'a x c')).toBe(1 / 3);
  expect(wordEditRatio('a c', 'a b c')).toBe(1 / 3);
  expect(wordEditRatio('a b c', 'a c')).toBe(1 / 3);
  expect(wordEditRatio('', '')).toBe(0);
  expect(wordEditRatio(' ', 'a')).toBe(1);
});
test('drafts agree only on copy with edits at or below the threshold', () => {
  const draft = 'a b c d e f g h i j';
  expect(draftAgrees({ action: 'copied', draft, finalText: 'x y z d e f g h i j' }, 0.3)).toBe(
    true,
  );
  expect(draftAgrees({ action: 'copied', draft, finalText: 'x y z q e f g h i j' }, 0.3)).toBe(
    false,
  );
  expect(draftAgrees({ action: 'regenerated', draft, finalText: draft }, 0.3)).toBe(false);
});
