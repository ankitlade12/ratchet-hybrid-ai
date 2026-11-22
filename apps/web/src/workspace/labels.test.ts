import { CATEGORY_KEYS, FIELDS, SENTIMENTS, URGENCY_KEYS } from '@ratchet/router';
import { expect, test } from 'vitest';
import {
  CATEGORY_DESCRIPTIONS,
  CATEGORY_KEYCAPS,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  FIELD_LABELS,
  labelFor,
  SENTIMENT_LABELS,
  URGENCY_DESCRIPTIONS,
  URGENCY_LABELS,
} from './labels.ts';

const filled = (text: string | undefined) => typeof text === 'string' && text.trim() !== '';

test('the category order is the taxonomy order', () => {
  expect(CATEGORY_ORDER).toEqual(CATEGORY_KEYS);
});

test('every category has a label, a description and its own keycap', () => {
  for (const category of CATEGORY_KEYS) {
    expect(filled(CATEGORY_LABELS[category]), category).toBe(true);
    expect(filled(CATEGORY_DESCRIPTIONS[category]), category).toBe(true);
    expect(CATEGORY_DESCRIPTIONS[category]?.charAt(0), category).toMatch(/[A-Z]/);
  }
  expect(new Set(Object.values(CATEGORY_KEYCAPS)).size).toBe(CATEGORY_KEYS.length);
  expect(CATEGORY_ORDER.map((category) => CATEGORY_KEYCAPS[category]).join('')).toBe(
    '1234567890-=',
  );
});

test('every urgency has a label and a description', () => {
  for (const urgency of URGENCY_KEYS) {
    expect(filled(URGENCY_LABELS[urgency]), urgency).toBe(true);
    expect(filled(URGENCY_DESCRIPTIONS[urgency]), urgency).toBe(true);
  }
});

test('every sentiment and field has a label', () => {
  for (const sentiment of SENTIMENTS)
    expect(filled(SENTIMENT_LABELS[sentiment]), sentiment).toBe(true);
  for (const field of FIELDS) expect(filled(FIELD_LABELS[field]), field).toBe(true);
});

test('labelFor reads a chip value and refuses one outside the table', () => {
  expect(labelFor(CATEGORY_LABELS, 'damaged_item')).toBe('Damaged item');
  expect(labelFor(CATEGORY_LABELS, 'toString')).toBeNull();
  expect(labelFor(CATEGORY_LABELS, null)).toBeNull();
});
