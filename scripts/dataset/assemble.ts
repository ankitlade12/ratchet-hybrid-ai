import { cleanTicket, ticketText } from '../../packages/router/src/prompts/clean.ts';
import { type Messiness, rng } from './specs.ts';

// Builds a ticket's raw body from what the model wrote (D-30's messy shapes). The latest message
// always comes first and every wrapper is one cleanTicket strips (D-25), so a messy ticket cleans
// back to its latest message. Pure: the same input gives the same body.

export const ATTRIBUTION =
  'On Mon, Nov 9, 2026 at 10:14 AM Northwind Outfitters Support <support@northwind.example> wrote:';
// A club and a tagline, naming no person and no phone number.
export const SIGNATURE_LINES = [
  'Pine Hollow Paddling Club',
  'Out on the water most weekends',
] as const;
export const LONG_INTRO = 'Pasting my trip notes below in case they help:';
const OUTLOOK_FROM = 'From: Northwind Outfitters Support <support@northwind.example>';
const OUTLOOK_SENT = 'Sent: Monday, November 9, 2026 10:14 AM';
const FILLER_LINE_MAX = 300;

export type AssembleInput = {
  body: string;
  earlier: string;
  kind: Messiness | null;
  customerName: string;
  long?: { subject: string; targetChars: number; seed: number };
};

export function assembleRaw({ body, earlier, kind, customerName, long }: AssembleInput): string {
  switch (kind) {
    case null:
      return body;
    case 'quoted_reply':
      return `${body}\n\n${quoted(earlier)}`;
    case 'on_wrote':
      return `${body}\n\n${ATTRIBUTION}\n${quoted(earlier)}`;
    case 'outlook_forward':
      return [
        body,
        '',
        OUTLOOK_FROM,
        OUTLOOK_SENT,
        `To: ${customerName || 'Customer'}`,
        'Subject: Re: your order',
        '',
        earlier,
      ].join('\n');
    case 'signature':
      return [body, '-- ', ...SIGNATURE_LINES].join('\n');
    case 'mobile':
      return `${body}\n\nSent from my iPhone`;
    case 'html':
      return html(body);
    case 'long':
      return padded(body, long);
  }
}

function quoted(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

// Paragraphs as <p>, single line breaks as <br>, Outlook's &nbsp; spacer paragraphs, and the text's
// own &, < and > as entities, inside a head whose style cleaning must remove.
function html(body: string): string {
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`);
  return `<html><head><style>p { margin: 0; }</style></head><body>${paragraphs.join('<p>&nbsp;</p>')}</body></html>`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// A long ticket reaches its length deterministically: seeded trip notes, pasted inside the latest
// message so cleaning keeps them, fill it to the target. One model response cannot be relied on
// for 19,000 to 27,000 characters. Filler lines are already clean, so the cleaned length grows by
// exactly what is appended and lands within one line (at most 300 characters) above the target.
function padded(body: string, long: AssembleInput['long']): string {
  if (!long) throw new Error('assembleRaw: a long ticket needs its subject, target and seed');
  const base = `${body}\n\n${LONG_INTRO}`;
  const need = long.targetChars - cleanTicket(ticketText(long.subject, base)).length - 1;
  return `${base}\n${longFiller(long.seed, need)}`;
}

// --- the trip-notes filler ---
// Neutral lines: places, weather, distances, wildlife, food and generic gear. No word here names a
// product, a person, money, an order, a deadline or an event, so the filler changes no gold value
// and fires no cue (D-13) or injection check (D-24); the numbers vary every word 5-gram, so two
// fillers stay far below the near-duplicate threshold (D-32).

const PLACE_FIRST = [
  'Alder',
  'Birch',
  'Copper',
  'Dune',
  'Elm',
  'Fern',
  'Glen',
  'Heron',
  'Ivy',
  'Kestrel',
  'Larch',
  'Maple',
  'Oak',
  'Pebble',
  'Quarry',
  'Reed',
  'Sage',
  'Thistle',
  'Yarrow',
  'Aspen',
  'Bramble',
  'Clover',
  'Dove',
  'Finch',
  'Hazel',
  'Marsh',
  'Otter',
  'Plover',
  'Rowan',
  'Spruce',
] as const;
const PLACE_SECOND = [
  'Hollow',
  'Creek',
  'Falls',
  'Meadow',
  'Point',
  'Bend',
  'Lake',
  'Pass',
  'Flats',
  'Basin',
  'Fork',
  'Gap',
  'Springs',
  'Woods',
  'Bluff',
  'Cove',
  'Narrows',
  'Knoll',
  'Brook',
  'Landing',
] as const;
const PATHS = [
  'creek path',
  'old logging road',
  'forest track',
  'lakeshore trail',
  'gravel road',
  'service road',
  'boardwalk',
  'switchbacks',
  'river trail',
  'pine track',
  'meadow path',
  'canal towpath',
  'cliff path',
  'sheep track',
  'bridle way',
  'causeway',
  'scree slope',
  'rail trail',
  'dune path',
  'moor track',
] as const;
const WEATHER = [
  'clear sky',
  'high thin cloud',
  'low cloud on the tops',
  'light drizzle',
  'steady drizzle',
  'gusty west wind',
  'calm air',
  'patchy fog',
  'thick fog',
  'bright and cold',
  'mild and grey',
  'humid and still',
  'sleet showers',
  'a short hail shower',
  'frost on the grass',
  'dry and breezy',
  'warm sun',
  'cool shade',
  'wet snow',
  'heavy dew',
] as const;
const ANIMALS = [
  'deer',
  'elk',
  'herons',
  'foxes',
  'marmots',
  'hawks',
  'trout',
  'ducks',
  'goats',
  'owls',
  'woodpeckers',
  'frogs',
  'beavers',
  'pikas',
  'grouse',
  'swallows',
] as const;
const FEATURES = [
  'lookout',
  'footbridge',
  'lake shore',
  'waterfall',
  'hut',
  'spring',
  'saddle',
  'stone wall',
  'old mill',
  'ford',
  'pine grove',
  'quarry pond',
  'ranger cabin',
  'picnic table',
  'gravel bar',
] as const;
const MEALS = [
  'oatmeal',
  'pasta',
  'rice and beans',
  'flatbread',
  'soup',
  'trail mix',
  'noodles',
  'cheese and crackers',
  'apples',
  'tea',
  'cocoa',
  'dried fruit',
  'tortillas',
  'lentils',
] as const;
const GEAR = [
  'tarp',
  'stove',
  'map',
  'compass',
  'tent lines',
  'socks',
  'sun hat',
  'water filter',
  'first aid kit',
  'sunscreen',
  'notebook',
  'binoculars',
  'spare laces',
  'cook pot',
  'sleeping bag',
  'bandana',
  'gaiters',
  'trowel',
  'rope',
  'sit pad',
] as const;
const GEAR_VERBS = [
  'dried the',
  'checked the',
  'repacked the',
  'aired out the',
  'cleaned the',
  'sorted the',
  'hung up the',
  'swapped the',
  'stowed the',
  'shook out the',
] as const;
const PLACE_VERBS = [
  'left',
  'set off from',
  'packed up at',
  'reached',
  'came back to',
  'rested at',
  'stopped near',
  'walked past',
  'climbed toward',
  'dropped down to',
  'turned off at',
  'joined the path at',
] as const;
const ALONG = ['on', 'along', 'by', 'up', 'down'] as const;
const CONDITIONS = [
  'muddy in places',
  'dry and fast',
  'rocky near the top',
  'overgrown past the stile',
  'washed out at one crossing',
  'well marked',
  'loose on the descent',
  'boggy after the footbridge',
  'blocked by a fallen tree',
  'icy in the shade',
  'sandy and slow',
  'steep but firm',
  'full of puddles',
  'smooth and quiet',
] as const;

type Pick = <T>(items: readonly T[]) => T;

export function longFiller(seed: number, minChars: number): string {
  if (minChars <= 0) return '';
  const next = rng(seed);
  const pick: Pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
  const lines: string[] = [];
  let length = -1;
  while (length < minChars) {
    const line = tripLine(pick, int);
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join('\n');
}

function tripLine(pick: Pick, int: (from: number, to: number) => number): string {
  const place = () => `${pick(PLACE_FIRST)} ${pick(PLACE_SECOND)}`;
  const time = () => `${int(5, 21)}:${String(int(0, 11) * 5).padStart(2, '0')}`;
  const km = () => `${int(1, 19)}.${int(0, 9)}`;
  const clauses = [
    () => `${pick(PLACE_VERBS)} ${place()}`,
    () => `${km()} km ${pick(ALONG)} the ${pick(PATHS)}`,
    () => `${pick(WEATHER)} until ${time()}`,
    () => `${pick(WEATHER)} near ${place()}`,
    () => `${int(2, 14)} ${pick(ANIMALS)} near the ${pick(FEATURES)}`,
    () => `${int(2, 12)} walkers at the ${pick(FEATURES)}`,
    () => `${pick(MEALS)} at ${place()}`,
    () => `${pick(MEALS)} by the ${pick(FEATURES)} at ${time()}`,
    () => `${pick(GEAR_VERBS)} ${pick(GEAR)} at ${place()}`,
    () => `the ${pick(PATHS)} ${pick(CONDITIONS)}`,
    () => `${int(-4, 31)} C at ${int(120, 3400)} m`,
    () => `${int(2, 4)} liters of water from the ${pick(FEATURES)}`,
    () => `${int(3, 40)} photos of ${place()}`,
    () => `map said ${km()} km to ${place()}, felt like ${km()}`,
  ];
  const parts = [`${time()}`];
  const count = int(3, 5);
  for (let i = 0; i < count; i += 1) parts.push(pick(clauses)());
  let line = `${parts.join(', ')}.`;
  while (line.length > FILLER_LINE_MAX && parts.length > 2) {
    parts.pop();
    line = `${parts.join(', ')}.`;
  }
  return line;
}
