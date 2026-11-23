// The five sample tickets (UI-SPEC W3, D-03, WORK-12): new Northwind Outfitters texts bundled in
// app code. They are not from ratchet-tickets-300 or the frozen 30, which stay unpublished, and
// they behave like real tickets, finalization and learning included. Each text starts with its
// subject line, as a pasted ticket does. samples.test.ts pins the W3 body rules: only
// charged-twice fires the urgency check, nothing reads as instructions to an AI, order IDs use
// NWO-, and no subject, ID or name occurs in either dataset. Fixture-safe (the landing's sample
// chips reuse the subjects and captions): no imports.
export type SampleId =
  | 'charged-twice'
  | 'missing-order'
  | 'messy-thread'
  | 'every-field'
  | 'product-question';

export type Sample = {
  id: SampleId;
  // The button label, and the ticket's first line.
  subject: string;
  // What the sample shows, under its subject.
  caption: string;
  // The whole ticket: the subject line, then the customer's message.
  text: string;
};

const lines = (...parts: string[]) => parts.join('\n');

export const SAMPLES: readonly Sample[] = [
  {
    id: 'charged-twice',
    subject: 'Two charges on my card for one order',
    caption: 'Shows the urgency check',
    text: lines(
      'Two charges on my card for one order',
      'Hello Northwind Outfitters,',
      '',
      'I bought an Alder Camp Stove from you last week (order NWO-30417, $89.00). My card statement now shows I was charged twice for it: two charges of $89.00 on the same day, but only one stove arrived.',
      '',
      'Could you refund the duplicate charge to my card? I can send a screenshot of the statement if that helps.',
      '',
      'Thank you,',
      'Grace Whitfield',
    ),
  },
  {
    id: 'missing-order',
    subject: 'Still waiting on my tent',
    caption: 'Shows a missing order number',
    text: lines(
      'Still waiting on my tent',
      'Hi there,',
      '',
      'I ordered a Bramble 2-Person Tent about two weeks ago and it hasn’t arrived yet. The confirmation email said it would ship within a week, and I haven’t seen a tracking update since.',
      '',
      'I can’t find that email anymore, so I don’t have the order number. Could you look the order up under my name and let me know where the tent is?',
      '',
      'Thanks,',
      'Theo Lindgren',
    ),
  },
  {
    id: 'messy-thread',
    subject: 'Re: Re: Fwd: Return for my Kestrel trail runners',
    caption: 'Shows a messy email thread',
    text: lines(
      'Re: Re: Fwd: Return for my Kestrel trail runners',
      'Hi again,',
      '',
      'Following up on the thread below. Could you send me a return label for the Kestrel Trail Runners from order NWO-44182? They run about half a size small, so I’d like to send them back for a refund.',
      '',
      'Thanks,',
      'Odile',
      '',
      '--',
      'Odile Brennan',
      'Senior Planner, Hollis & Grey',
      '(555) 014-2290',
      '48 Larkspur Lane, Suite 2',
      'Fairhaven, OR 97401',
      '',
      'Sent from my iPhone',
      '',
      'On Tue, Nov 17, 2026 at 9:14 AM Northwind Outfitters Support <support@northwind.example> wrote:',
      '> Hi Odile,',
      '>',
      '> Thanks for getting in touch. We’d be glad to help with a return.',
      '> Could you confirm the order number, and whether the shoes have been worn outdoors?',
      '>',
      '> Best,',
      '> The Northwind Outfitters team',
      '>',
      '> On Mon, Nov 16, 2026 at 6:02 PM Odile Brennan <odile.b@hollisgrey.example> wrote:',
      '>> Hello, I’d like to return my trail runners. The order is forwarded below.',
      '',
      '---------- Forwarded message ---------',
      'From: Odile Brennan <odile.b@hollisgrey.example>',
      'Sent: Monday, November 9, 2026 4:41 PM',
      'To: Northwind Outfitters Orders <orders@northwind.example>',
      'Subject: Your Northwind Outfitters order NWO-44182',
      '',
      'Order NWO-44182',
      'Kestrel Trail Runners, women’s 8, Slate',
      'Qty 1, $118.00',
      'Ships to: 48 Larkspur Lane, Suite 2, Fairhaven, OR 97401',
    ),
  },
  {
    id: 'every-field',
    subject: 'Marlow Canvas Duffel arrived torn (order NWO-58210)',
    caption: 'Shows every field filled in',
    text: lines(
      'Marlow Canvas Duffel arrived torn (order NWO-58210)',
      'Hello,',
      '',
      'My Marlow Canvas Duffel arrived today with a torn shoulder strap and a seam split open along the bottom. I paid $64.50 for it (order NWO-58210).',
      '',
      'Could you send me a replacement? I’m happy to return the damaged bag, or to send photos first if you need them.',
      '',
      'Thanks for your help,',
      'Marisol Vega',
    ),
  },
  {
    id: 'product-question',
    subject: 'Is the Wren Packable Hammock machine washable?',
    caption: 'Shows a calm product question',
    text: lines(
      'Is the Wren Packable Hammock machine washable?',
      'Hi,',
      '',
      'I’m thinking about buying the Wren Packable Hammock for camping this spring. Before I order one: can it go in the washing machine, or should it be washed by hand? And can it go in the dryer, or should it air-dry?',
      '',
      'I’d like to keep it clean between trips without wearing out the fabric.',
      '',
      'Thank you,',
      'Jonah Ferreira',
    ),
  },
];

// The sample with this id, or undefined: /app?sample= takes the id from the URL.
export function sampleById(id: string): Sample | undefined {
  return SAMPLES.find((sample) => sample.id === id);
}
