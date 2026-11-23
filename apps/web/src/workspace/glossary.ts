// RED stub: the contract only; plan 03-04 Task 2 implements it.
export type GlossaryValues = { needed?: string; window?: string; x?: string };
export type GlossaryEntry = { label: string; question: string; title: string; body: string };

export const GLOSSARY: Readonly<Record<string, GlossaryEntry>> = {};
export type GlossaryTerm = keyof typeof GLOSSARY;

export function glossaryEntry(_term: GlossaryTerm, _values: GlossaryValues = {}): GlossaryEntry {
  return { label: '', question: '', title: '', body: '' };
}
