// Order IDs in Ratchet's own labels never break at their hyphen (finish review L4): "NWO-58210"
// stays on one line, so a narrow chip never prints "NWO-" over "58210)". Only labels Ratchet writes
// use it, such as the sample subjects; ticket text is never touched, so it stays exactly as
// received (WORK-01). Text renders as text nodes only. Fixture-safe: no imports beyond Preact.
import { Fragment } from 'preact';

const ORDER_ID = /(NWO-\d+)/;

export function WholeIds({ text }: { text: string }) {
  return (
    <>
      {text.split(ORDER_ID).map((part, index) =>
        // split() with a capture group puts each ID at an odd index.
        index % 2 === 1 ? (
          <span key={`id-${index}`} class="keep-whole">
            {part}
          </span>
        ) : (
          <Fragment key={`text-${index}`}>{part}</Fragment>
        ),
      )}
    </>
  );
}
