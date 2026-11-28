// The term explainers' copy (UI-SPEC §9.13, D-37; 03-DESIGN.md §10 plus the [UIR] additions):
// every technical term the Workspace must use has one, reachable from a "?" beside it. Each entry
// is led by its title in the strong weight; {needed}, {window} and {x} are filled from the policy
// in force, or from the bundled defaults. Fixture-safe: values only from policy.ts.
import { POLICY } from '../../../../packages/router/src/policy.ts';
import { formatCount, formatNeeded } from './format.ts';

// {span}, {base}, {r}, {s} and {priceDate} are the replay lab's (05-UI-SPEC §19.3, §19.4): the
// recording night, Always cloud's calls and retries, the cloud deadline and the pricing date.
export type GlossaryValues = {
  needed?: string;
  window?: string;
  x?: string;
  span?: string;
  base?: string;
  r?: string;
  s?: string;
  priceDate?: string;
};

export type GlossaryEntry = {
  // The popover's name, the term itself.
  label: string;
  // The "?" button's name, a question.
  question: string;
  title: string;
  body: string;
};

export const GLOSSARY = {
  'On-device AI': {
    question: 'What is on-device AI?',
    title: 'On-device AI (Gemini Nano).',
    body: 'Runs inside Chrome on this computer. Ticket text sent to it never leaves the device. Ratchet calls it Nano for short.',
  },
  Trust: {
    question: 'What does trust mean?',
    title: 'Trust needed: {needed}.',
    body: 'Ratchet uses the low end of what Nano’s recent agreement with your final answers could be. Nano answers on its own when that low end reaches {needed}. The number after n is how many reviewed tickets it’s based on.',
  },
  // UI-SPEC §9.13 "The 200-ticket basis": the trust window, whatever its size.
  'Trust basis': {
    question: 'Which reviewed tickets does trust count?',
    title: 'Based on your last {window} reviewed tickets.',
    body: 'Trust counts only your most recent {window} reviewed tickets, so older results stop counting. Until you’ve reviewed {window}, it uses every one so far.',
  },
  'Cloud double-check': {
    question: 'What is a cloud double-check?',
    title: 'Cloud double-check.',
    body: 'Ratchet re-checks some on-device answers in the cloud to keep measuring Nano. The answer shows when it does. About 1 in {x} trusted on-device answers get one.',
  },
  'Urgency check': {
    question: 'What is an urgency check?',
    title: 'Urgency check.',
    body: 'Words like ‘charged twice’ or ‘by Friday’ trigger a cloud check of the urgency, and until it answers the ticket shows as high.',
  },
  'Example bank': {
    question: 'What is the example bank?',
    title: 'Example bank.',
    body: 'Your past final answers, kept in this browser. Nano uses the 3 most similar as examples.',
  },
  'Local only': {
    question: 'What does Local only mean?',
    title: 'Local only.',
    body: 'This ticket’s text never leaves this device: no cloud answers, checks or drafts.',
  },
  Unverified: {
    question: 'What does unverified mean?',
    title: 'Unverified.',
    body: 'Not yet confirmed by the trust rules or a cloud check.',
  },
  'Re-proving trust': {
    question: 'What does re-proving trust mean?',
    title: 'Re-proving trust.',
    body: 'Something changed: the model, the prompts or Chrome. So Ratchet measures Nano again from zero.',
  },
  // Phase 5 (05-UI-SPEC §19.3): the sample inbox's trust label (§13.5) and the side panel's
  // site-access notice (§14).
  'Seeded trust': {
    question: 'What is seeded trust?',
    title: 'Seeded trust.',
    body: 'Part of this trust comes from Ratchet’s sample inbox: matches Gemini Nano earned on synthetic tickets in Ratchet’s recorded replay, not on this device. Trust counts only its last {window} outcomes, so after {window} reviewed tickets that count toward trust, none of the seeded ones remain. Trust is the low end of what Nano’s agreement could be, and n is how many tickets it’s based on.',
  },
  'Site access': {
    question: 'What is site access?',
    title: 'Site access.',
    body: 'Chrome lets you choose which sites an extension may use. When Ratchet may use ratchet-hybrid-ai.web.app, this panel and Ratchet in your tabs share one set of tickets, one example bank and one trust record. When it may not, Chrome keeps the panel’s data apart.',
  },
  // Phase 5 (05-UI-SPEC §19.3): the replay lab's terms, in its words. Each sentence whose value the
  // lab doesn't know yet is left out (see fill), never printed with a placeholder.
  'Recorded replay': {
    question: 'What is a recorded replay?',
    title: 'Recorded replay.',
    body: 'On the night of {span}, Ratchet recorded every answer Gemini Nano and Gemini in the cloud gave on these tickets, on the computer named here. The lab runs Ratchet’s router, the same code the Workspace runs, and plays those answers back with their recorded times. Nothing here calls a model, and no ticket text leaves this browser.',
  },
  'Learning curve': {
    question: 'What does the learning curve show?',
    title: 'Learning curve.',
    body: 'Each point covers the 50 tickets up to it. The top panel shows the local share: answers given on the device that passed every test the policy runs. The bottom one shows how often Nano’s answer matched the final answer, on the tickets where it was scored. Ratchet answers on the device only once Nano’s trust reaches {needed}, so its line starts at zero and climbs as trust is proven.',
  },
  'From ticket 201': {
    question: 'What changes at ticket 201?',
    title: 'From ticket 201.',
    body: 'A new product line, Volt battery-powered gear, appears in 40 of the last 100 tickets, and a battery fault on it counts as a warranty claim, never a damaged item. Similar past tickets from before point the wrong way, so it tests whether trust holds when tickets change.',
  },
  'Who answered': {
    question: 'Who answered each ticket?',
    title: 'Who answered.',
    body: 'Whose answer the agent saw for each of the 300 tickets: Gemini Nano or similar past tickets on the device, or Gemini in the cloud. A ticket is not answered when neither gave an answer in time.',
  },
  'Local share': {
    question: 'What is local share?',
    title: 'Local share.',
    body: 'The share of tickets whose shown answer came from the device and passed every test the policy runs. A policy with no tests counts every on-device answer. Some were double-checked in the cloud afterward; Cloud calls counts those.',
  },
  'Matched the final answer': {
    question: 'What does matched the final answer mean?',
    title: 'Matched the final answer.',
    body: 'How often Nano’s answer agreed with the final answer the simulated agent gave: for triage, the category and the key fields (order ID, product, customer and amount); for urgency, the same level or one higher. Ratchet scores only tickets whose similar past tickets agree on a category, the rule its trust uses; a policy without that test is scored on every ticket Nano answered. The likely range is where the true rate likely is, with 95% confidence.',
  },
  'Wrong on the device': {
    question: 'What does wrong on the device mean?',
    title: 'Wrong on the device.',
    body: 'Of the answers counted in the local share, how many didn’t match the final answer’s category and key fields. Nothing flagged them on screen; an agent would have had to catch them.',
  },
  'Shown below high, unchecked': {
    question: 'What does shown below high, unchecked mean?',
    title: 'Shown below high, unchecked.',
    body: 'Tickets with words like ‘charged twice’ or ‘by Friday’ whose on-device answer showed urgency below high, with no cloud urgency check. Ratchet checks each one in the cloud, or shows it as high until it’s checked. The count is out of the tickets with such words.',
  },
  'Cloud calls': {
    question: 'What are cloud calls compared with?',
    title: 'Cloud calls.',
    body: 'Every request a policy sent to Gemini in the cloud: triage, double-checks and urgency checks. Each is compared with Always cloud’s replay of the same tickets: {base} calls for 300 tickets, {r} of them retries after the {s} s deadline. Savings are estimated at Google’s list price on {priceDate}, from typical token counts for each kind of call. They aren’t a bill.',
  },
  'Time to first answer': {
    question: 'What is time to first answer?',
    title: 'Time to first answer.',
    body: 'From a ticket’s arrival to the first answer shown, in the recorded times. Each ticket counts under the route Ratchet’s router chose for it, even when the other tier’s answer showed first because the cloud missed its deadline. On the device it covers Nano’s whole answer, so it runs longer than the time to category; Ratchet’s README reports both.',
  },
  'Time to category': {
    question: 'What is time to category?',
    title: 'Time to category.',
    body: 'From a ticket’s arrival to its category, as each model recorded it that night: Gemini Nano on the device, Gemini in the cloud. It’s the model’s own speed, the same for every policy that uses that recording; time to first answer is what the policy made of it. Live mode shows this browser’s own times.',
  },
  'Categories Nano kept missing': {
    question: 'What happens when Nano keeps missing a category?',
    title: 'Categories Nano kept missing.',
    body: 'When Nano (or similar past tickets, for a policy with no model) misses the final answer on 2 of its last 10 tickets in one category, that category is marked until it matches 10 in a row. In triage, a policy with a trust test sends a marked category’s tickets to the cloud; a policy without one keeps answering them on the device. In urgency, a mark changes nothing about who answers: Ratchet’s urgency checks keep high urgency safe.',
  },
  'Held-out tickets': {
    question: 'What are the held-out tickets?',
    title: 'Held-out tickets.',
    body: '30 tickets the 300-ticket run never saw. Each policy answers them with the example bank it finished the run with, and nothing is reviewed, so nothing is learned. Answers are scored against the dataset’s correct answers.',
  },
  'Prefer on device': {
    question: 'What is Prefer on device?',
    title: 'Prefer on device.',
    body: 'Firebase AI Logic’s PREFER_ON_DEVICE mode, set up as Firebase’s getting-started guide shows: Gemini Nano answers whenever it’s available, with no example tickets, no tests and no time limit, and Gemini in the cloud answers only when Nano isn’t available. It was recorded the same night, on the same computer.',
  },
  'Matches the published evaluation': {
    question: 'What does matching the published evaluation mean?',
    title: 'Matches the published evaluation.',
    body: 'Ratchet’s evaluation script replays the same recordings with the same code and keeps a fingerprint of every step. This browser’s replay made the same fingerprints, so the numbers here and in Ratchet’s README come from identical replays.',
  },
} as const satisfies Record<string, Omit<GlossaryEntry, 'label'>>;

export type GlossaryTerm = keyof typeof GLOSSARY;

const DEFAULTS: GlossaryValues = {
  needed: formatNeeded(POLICY.trust_tau.default),
  window: formatCount(POLICY.trust_window.default),
  x: formatCount(Math.round(1 / POLICY.shadow_rate.default)),
};

const PLACEHOLDER = /\{(needed|window|x|span|base|r|s|priceDate)\}/g;

// The text with its values filled in. A sentence that names a value nobody gave (the lab's numbers
// before its replays finish) is left out whole, so no reader ever sees a "{base}".
function fill(text: string, values: GlossaryValues): string {
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) =>
      [...sentence.matchAll(PLACEHOLDER)].every(
        (match) => values[match[1] as keyof GlossaryValues] !== undefined,
      ),
    )
    .map((sentence) =>
      sentence.replace(PLACEHOLDER, (_, key: keyof GlossaryValues) => values[key] ?? ''),
    )
    .join(' ');
}

// A term's copy with its values filled in.
export function glossaryEntry(term: GlossaryTerm, values: GlossaryValues = {}): GlossaryEntry {
  const given = Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as GlossaryValues;
  const filled = { ...DEFAULTS, ...given };
  const entry = GLOSSARY[term];
  return {
    label: term,
    question: entry.question,
    title: fill(entry.title, filled),
    body: fill(entry.body, filled),
  };
}
