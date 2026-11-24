// A fraction in parentheses, "(213 of 221)", never breaks inside its parentheses: a narrow table cell
// or a measure that stops a sentence mid-line prints "(116" over "of 221)" otherwise (finish round, as
// workspace/whole-ids.tsx does for an order ID). Only text the dashboard writes goes through it. The
// words are unchanged and render as text nodes only. Fixture-safe: no imports beyond Preact.
import { Fragment } from 'preact';

const FRACTION = /(\(\d[\d,]* of \d[\d,]*\))/;

export function WholeFractions({ text }: { text: string }) {
  return (
    <>
      {text.split(FRACTION).map((part, index) =>
        // split() with a capture group puts each fraction at an odd index.
        index % 2 === 1 ? (
          <span key={`fraction-${index}`} class="keep-whole">
            {part}
          </span>
        ) : (
          <Fragment key={`text-${index}`}>{part}</Fragment>
        ),
      )}
    </>
  );
}
