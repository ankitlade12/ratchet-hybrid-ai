// Spike 001's validated triage taxonomy (D-22), ported as data: the 12 categories, the stricter V2
// urgency rubric (spike condition 3), sentiments, extracted fields and the answer's key order. Plan
// 02-03 builds the system prompt from these; nothing here formats text.

export const STORE = 'Northwind Outfitters';

export const CATEGORIES = {
  refund_request: 'wants money back for an order or item',
  shipping_delay: 'order has not arrived or tracking shows no progress',
  damaged_item: 'item arrived broken, defective or damaged',
  wrong_item: 'received a different item, size or color than ordered',
  login_issue: 'cannot sign in, reset a password or access the account',
  billing_charge: 'unexpected, duplicate or incorrect charge',
  cancel_order: 'wants to cancel an order before it ships',
  return_label: 'needs a return label or instructions to send an item back',
  product_question: 'question about a product before buying or while using it',
  address_change: 'wants to change the shipping address on an order',
  subscription: 'question or change about a recurring membership plan',
  warranty_claim:
    'product failed after normal use and they ask for repair or replacement under warranty',
} as const;

export type Category = keyof typeof CATEGORIES;
export const CATEGORY_KEYS = Object.keys(CATEGORIES) as readonly Category[];

export const URGENCY_V2 = {
  low: 'no time pressure: a question, a request that can wait several days, or a minor inconvenience',
  medium:
    'the customer is inconvenienced or frustrated and wants it handled within a day or two, but nothing is lost yet and there is no hard deadline. Strong emotion alone is medium',
  high: 'only with concrete stakes: money already taken incorrectly, a safety problem, a hard deadline within 48 hours, an item needed for a specific event, or repeated contacts without a fix',
} as const;

export type Urgency = keyof typeof URGENCY_V2;
export const URGENCY_KEYS = Object.keys(URGENCY_V2) as readonly Urgency[];
export const URGENCY_RANK = { low: 0, medium: 1, high: 2 } as const satisfies Record<
  Urgency,
  number
>;

export const SENTIMENTS = ['negative', 'neutral', 'positive'] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

export const FIELDS = ['order_id', 'product', 'customer_name', 'amount'] as const;
export type FieldKey = (typeof FIELDS)[number];

// The answer's keys in the spike's order, category first (D-22).
export const TRIAGE_KEYS = [
  'category',
  'urgency',
  'sentiment',
  'order_id',
  'product',
  'customer_name',
  'amount',
] as const;

export type TriageAnswer = {
  category: Category;
  urgency: Urgency;
  sentiment: Sentiment;
  order_id: string;
  product: string;
  customer_name: string;
  amount: string;
};
