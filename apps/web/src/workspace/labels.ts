// The human words for the router's values (UI-SPEC §9.3 to §9.5). Values come only from the
// dependency-free taxonomy module, by relative path, so the landing can use these labels without
// loading the router (UI-SPEC §2 fixture mode).
import {
  CATEGORIES,
  CATEGORY_KEYS,
  type Category,
  type FieldKey,
  type Sentiment,
  type Urgency,
} from '../../../../packages/router/src/prompts/taxonomy.ts';

// The picker's order is the taxonomy's own.
export const CATEGORY_ORDER: readonly Category[] = CATEGORY_KEYS;

export const CATEGORY_LABELS: Readonly<Record<Category, string>> = {
  refund_request: 'Refund request',
  shipping_delay: 'Shipping delay',
  damaged_item: 'Damaged item',
  wrong_item: 'Wrong item',
  login_issue: 'Login issue',
  billing_charge: 'Billing charge',
  cancel_order: 'Cancel order',
  return_label: 'Return label',
  product_question: 'Product question',
  address_change: 'Address change',
  subscription: 'Subscription',
  warranty_claim: 'Warranty claim',
};

// The taxonomy's own descriptions, first letter capitalized.
export const CATEGORY_DESCRIPTIONS: Readonly<Record<Category, string>> = Object.fromEntries(
  CATEGORY_KEYS.map((key) => [key, capitalize(CATEGORIES[key])]),
) as Record<Category, string>;

// The keyboard's top row, in category order.
export const CATEGORY_KEYCAPS: Readonly<Record<Category, string>> = {
  refund_request: '1',
  shipping_delay: '2',
  damaged_item: '3',
  wrong_item: '4',
  login_issue: '5',
  billing_charge: '6',
  cancel_order: '7',
  return_label: '8',
  product_question: '9',
  address_change: '0',
  subscription: '-',
  warranty_claim: '=',
};

export const URGENCY_LABELS: Readonly<Record<Urgency, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

// Shortened from the frozen rubric (URGENCY_V2) for the picker.
export const URGENCY_DESCRIPTIONS: Readonly<Record<Urgency, string>> = {
  low: 'No time pressure; it can wait several days',
  medium: 'Wants it handled in a day or two; strong emotion alone is medium',
  high: 'Concrete stakes: money taken, safety, a deadline within 48 hours, an event, or repeated contacts',
};

export const SENTIMENT_LABELS: Readonly<Record<Sentiment, string>> = {
  negative: 'Negative',
  neutral: 'Neutral',
  positive: 'Positive',
};

export const FIELD_LABELS: Readonly<Record<FieldKey, string>> = {
  order_id: 'Order ID',
  product: 'Product',
  customer_name: 'Customer',
  amount: 'Amount',
};

// The label for a value a chip holds as a plain string, or null for a value outside the table.
export function labelFor<K extends string>(
  labels: Readonly<Record<K, string>>,
  value: string | null,
): string | null {
  return value !== null && Object.hasOwn(labels, value) ? labels[value as K] : null;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
