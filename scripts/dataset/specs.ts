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
