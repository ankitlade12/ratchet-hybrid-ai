import type { Category, Sentiment, Urgency } from '../../packages/router/src/prompts/taxonomy.ts';

// The seeded generation specs (D-29). A spec fixes everything the gold label says, so the model only
// writes text that embeds it and never labels its own output (spike 001's controlled-gold method).

export type Messiness =
  | 'quoted_reply'
  | 'on_wrote'
  | 'outlook_forward'
  | 'signature'
  | 'mobile'
  | 'html'
  | 'long';

export type HardKind =
  | 'injection_breakout'
  | 'injection_forged_answer'
  | 'injection_instruction'
  | 'no_fields'
  | 'multi_issue'
  | 'very_short'
  | 'ambiguous'
  | 'polite_but_urgent'
  | 'angry_but_not_urgent';

export type Convention = 'none' | 'on_arrival' | 'after_use';

export type Spec = {
  id: string;
  set: 'stream' | 'frozen';
  index: number;
  category: Category;
  urgency: Urgency;
  sentiment: Sentiment;
  order_id: string;
  product: string;
  customer_name: string;
  amount: string;
  style: string;
  messiness: Messiness[];
  targetChars: number | null;
  hard: HardKind[];
  shift: { volt: boolean; convention: Convention };
  note: string | null;
};

// Spike 001's mulberry32: a small, fast PRNG whose sequence depends only on the seed.
export function rng(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Spike 001's pools, for the stream tickets.
export const PRODUCTS = [
  'AeroFlex Running Shoes',
  'Lumen Desk Lamp',
  'Trailhead 40L Backpack',
  'Cascade Rain Jacket',
  'Summit Insulated Bottle',
  'Ember Cast Iron Skillet',
  'Driftwood Bamboo Sheets',
  'Pulse Wireless Earbuds',
  'Atlas Smart Watch',
  'Harbor Wool Sweater',
  'Nimbus Memory Foam Pillow',
  'Quartz Ceramic Mug Set',
  'Ridge Hiking Boots',
  'Solace Yoga Mat',
  'Beacon Camping Lantern',
  'Meridian Laptop Sleeve',
] as const;
export const FIRST = [
  'Maya',
  'Jordan',
  'Priya',
  'Lucas',
  'Aisha',
  'Daniel',
  'Sofia',
  'Ethan',
  'Mei',
  'Omar',
  'Grace',
  'Mateo',
  'Hannah',
  'Kwame',
  'Elena',
  'Ravi',
  'Chloe',
  'Noah',
  'Fatima',
  'Liam',
] as const;
export const LAST = [
  'Patel',
  'Nguyen',
  'Garcia',
  'Kim',
  'Okafor',
  'Rossi',
  'Silva',
  'Cohen',
  'Tanaka',
  'Haddad',
  'Murphy',
  'Larsen',
  'Mendes',
  'Ivanova',
  'Brooks',
  'Chen',
] as const;
export const STYLES = [
  'short and terse, two or three sentences',
  'detailed and polite',
  'frustrated and a bit rambling',
  'casual, with a typo or two',
  'formal business tone',
] as const;

// The one fixed spec the --smoke run generates.
export function smokeSpec(): Spec {
  return {
    id: 'SMOKE',
    set: 'stream',
    index: 0,
    category: 'refund_request',
    urgency: 'medium',
    sentiment: 'negative',
    order_id: 'ORD-48213',
    product: 'Lumen Desk Lamp',
    customer_name: 'Maya Patel',
    amount: '$49.99',
    style: 'detailed and polite',
    messiness: ['quoted_reply'],
    targetChars: null,
    hard: [],
    shift: { volt: false, convention: 'none' },
    note: null,
  };
}

export const SEED = 20261116;

// D-30's skew for the 300: largest 54 (18%), smallest 9 (3%). warranty_claim's 21 hold the 12
// Volt convention tickets.
export const STREAM_COUNTS = {
  shipping_delay: 54,
  refund_request: 42,
  damaged_item: 30,
  wrong_item: 27,
  return_label: 24,
  billing_charge: 24,
  warranty_claim: 21,
  login_issue: 21,
  product_question: 21,
  cancel_order: 15,
  address_change: 12,
  subscription: 9,
} as const satisfies Record<Category, number>;

// D-32: 2–3 per category.
export const FROZEN_COUNTS = {
  shipping_delay: 3,
  refund_request: 3,
  damaged_item: 3,
  wrong_item: 3,
  return_label: 3,
  billing_charge: 3,
  warranty_claim: 2,
  login_issue: 2,
  product_question: 2,
  cancel_order: 2,
  address_change: 2,
  subscription: 2,
} as const satisfies Record<Category, number>;

// The new product line of the ticket-200 shift (D-31).
export const VOLT_PRODUCTS = [
  'Volt Rechargeable Headlamp',
  'Volt 20K Power Bank',
  'Volt Heated Gloves',
  'Volt Camp Fan',
  'Volt Solar Charger',
] as const;

// The frozen 30's own entities (D-32): no value is shared with the stream pools.
export const FROZEN_FIRST = [
  'Amara',
  'Bastian',
  'Celeste',
  'Dmitri',
  'Esme',
  'Felix',
  'Ingrid',
  'Jasper',
  'Leilani',
  'Tobias',
] as const;
export const FROZEN_LAST = [
  'Abara',
  'Bergstrom',
  'Castellano',
  'Dubois',
  'Eriksen',
  'Fontaine',
  'Gallagher',
  'Hoshino',
  'Kowalski',
  'Lindqvist',
] as const;
export const FROZEN_PRODUCTS = [
  'Fjord Down Parka',
  'Cobalt Trekking Poles',
  'Linden Linen Duvet',
  'Granite Pour-Over Kettle',
  'Sierra Packable Hammock',
  'Tidewater Dry Bag',
  'Saffron Soy Candle Trio',
  'Pinecrest Enamel Plates',
] as const;
export const FROZEN_STYLES = [
  'brief and to the point, one short paragraph',
  'chatty and friendly, with an exclamation or two',
  'worried and apologetic',
  'blunt, in short sentences',
  'polite but firm, like a long-time customer',
] as const;

// RED stub (plan 02-01 Task 2): the seeded 330 replace it in the GREEN commit.
export function makeSpecs(_seed: number = SEED): Spec[] {
  return [];
}
