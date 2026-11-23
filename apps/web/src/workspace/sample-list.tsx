// The sample tickets under the empty paste well (UI-SPEC W3, WORK-12): five full-width outline rows,
// each naming its subject and what it shows. One click is the whole gesture: the Workspace starts
// the ticket, labeled Sample, and triages it at once. The list reads no preference of its own;
// the new ticket's Local only flag comes from the Workspace (D-23). Fixture-safe: no Firebase or
// router import.
import { useId } from 'preact/hooks';
import { SAMPLES, type Sample } from './samples.ts';
import { WholeIds } from './whole-ids.tsx';

export type SampleListProps = { onPick(sample: Sample): void };

export function SampleList({ onPick }: SampleListProps) {
  const id = useId();
  return (
    <section class="sample-list" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} class="sample-list-title">
        Or try a sample ticket
      </h2>
      <p class="sample-list-caption">
        Northwind Outfitters is a made-up store. Samples behave like real tickets.
      </p>
      <ul class="sample-rows">
        {SAMPLES.map((sample) => (
          <li key={sample.id}>
            <button
              type="button"
              class="sample-row"
              aria-labelledby={`${id}-${sample.id}`}
              aria-describedby={`${id}-${sample.id}-caption`}
              onClick={() => onPick(sample)}
            >
              <span id={`${id}-${sample.id}`} class="sample-subject">
                <WholeIds text={sample.subject} />
              </span>
              <span id={`${id}-${sample.id}-caption`} class="sample-caption">
                {sample.caption}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
