// The method card (05-UI-SPEC §11 L7, D-11): the lab's one method statement and where the replay was
// recorded. The statement is LAB_CONVENTION, printed openly from the report core: the same constant
// every report carries in meta.labConvention, so the lab and the README state one method in one text.
// No disclosure hides it. When Prefer on device is shown, its plain note follows as its own sentence.
// The provenance reads from the verified stamps and the cloud policy, never from constants.
import { LAB_CONVENTION, LAB_POLICY, SDK_BASELINE_CONVENTION } from '@ratchet/router';
import {
  type BasesInput,
  basesSentences,
  METHOD_TITLE,
  provenanceRows,
  type RecordingStamps,
} from './lab-text.ts';

export type MethodCardProps = {
  stamps: RecordingStamps;
  // When the savings are priced, from a report's cloud measure, or null when no date is known.
  pricedAt: string | null;
  // Whether Prefer on device's arm is shown, which adds its own note and its scoring sentence.
  preferShown?: boolean;
  // Always cloud's replay of the same tickets, once known: the bases' comparison sentence.
  baseline?: BasesInput['baseline'];
  // The "Checked" value, with the replays' match count once they are checked.
  checked?: string;
};

export function MethodCard({
  stamps,
  pricedAt,
  preferShown = false,
  baseline = null,
  checked,
}: MethodCardProps) {
  return (
    <section class="card lab-method" aria-labelledby="lab-method-title">
      <h2 id="lab-method-title" class="card-title">
        {METHOD_TITLE}
      </h2>
      <p class="lab-method-note">{LAB_CONVENTION}</p>
      {preferShown && <p class="lab-method-note">{SDK_BASELINE_CONVENTION}</p>}
      <dl class="lab-provenance">
        {provenanceRows(stamps, LAB_POLICY.cloudModelId).map(([label, value]) => (
          <div key={label} class="lab-provenance-row">
            <dt>{label}</dt>
            <dd>{label === 'Checked' && checked !== undefined ? checked : value}</dd>
          </div>
        ))}
      </dl>
      <p class="lab-bases">{basesSentences({ pricedAt, baseline, preferShown }).join(' ')}</p>
    </section>
  );
}
