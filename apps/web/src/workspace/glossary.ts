// The term explainers' copy (UI-SPEC §9.13, D-37; 03-DESIGN.md §10 plus the [UIR] additions):
// every technical term the Workspace must use has one, reachable from a "?" beside it. Each entry
// is led by its title in the strong weight; {needed}, {window} and {x} are filled from the policy
// in force, or from the bundled defaults. Fixture-safe: values only from policy.ts.
import { POLICY } from '../../../../packages/router/src/policy.ts';
import { formatCount, formatNeeded } from './format.ts';

export type GlossaryValues = { needed?: string; window?: string; x?: string };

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
} as const satisfies Record<string, Omit<GlossaryEntry, 'label'>>;

export type GlossaryTerm = keyof typeof GLOSSARY;

const DEFAULTS: Required<GlossaryValues> = {
  needed: formatNeeded(POLICY.trust_tau.default),
  window: formatCount(POLICY.trust_window.default),
  x: formatCount(Math.round(1 / POLICY.shadow_rate.default)),
};

function fill(text: string, values: Required<GlossaryValues>): string {
  return text.replace(/\{(needed|window|x)\}/g, (_, key: keyof GlossaryValues) => values[key]);
}

// A term's copy with its values filled in.
export function glossaryEntry(term: GlossaryTerm, values: GlossaryValues = {}): GlossaryEntry {
  const filled = { ...DEFAULTS, ...values };
  const entry = GLOSSARY[term];
  return {
    label: term,
    question: entry.question,
    title: fill(entry.title, filled),
    body: fill(entry.body, filled),
  };
}
