// A Settings line that ends with its term help (UI-SPEC §9.13): the "?" stays on the line's last
// row beside its last word, so it never wraps alone at 320px.
import type { GlossaryTerm, GlossaryValues } from '../workspace/glossary.ts';
import { TermHelp } from '../workspace/term-help.tsx';

export function WithHelp({
  text,
  term,
  values,
}: {
  text: string;
  term: GlossaryTerm;
  values?: GlossaryValues;
}) {
  const cut = text.lastIndexOf(' ') + 1;
  return (
    <>
      {text.slice(0, cut)}
      <span class="with-help">
        {text.slice(cut)}
        <TermHelp term={term} values={values} />
      </span>
    </>
  );
}
