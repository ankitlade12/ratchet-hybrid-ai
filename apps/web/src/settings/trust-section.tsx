// S2, Trust on this device (UI-SPEC §13, §10; D-17, D-22): Nano's trust for triage, urgency and
// drafts under this browser's version keys, each drawn as a 160px whisker against the trust needed
// printed at its line (amendment A1), with its words and the "Trust" help; the categories held in
// the cloud for now; and which Chrome, browser and cloud model the keys name, so a reset reads as
// the honest consequence of a change. Every number comes from the live trust store, read again
// whenever the bank or trust changes here or in another Ratchet tab or panel. While Ratchet's sample
// inbox's outcomes count (D-26, UI-SPEC §13.5), Triage and Urgency say "· seeded" and a note under
// the rows says how many and when they leave the window.
import type { FieldGroup, TrustSnapshot } from '@ratchet/router';
import { useId, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { readSeededTrust, type SeededTrust } from '../app/seed-label.ts';
import { bundledPolicy } from '../platform/policy-source.ts';
import { formatCount, formatNeeded } from '../workspace/format.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import { trustNumbers } from '../workspace/trust-numbers.ts';
import { TrustWhisker } from '../workspace/trust-whisker.tsx';
import { ReadFailed, SkeletonRows } from './card-states.tsx';
import {
  demotedLine,
  NO_NANO_TRUST,
  seededNote,
  trustRowText,
  versionLine,
} from './settings-text.ts';
import { useStoreRead } from './use-store-read.ts';
import { WithHelp } from './with-help.tsx';

export type TrustSectionProps = {
  runtime: WorkspaceRuntime | null;
  // Moves whenever the bank or trust may have changed.
  changes: number;
};

const ROWS: readonly { group: FieldGroup; label: string }[] = [
  { group: 'triage', label: 'Triage' },
  { group: 'urgency', label: 'Urgency' },
  { group: 'draft', label: 'Drafts' },
];

type TrustRead = { snapshots: TrustSnapshot[]; seeded: SeededTrust | null };

export function TrustSection({ runtime, changes }: TrustSectionProps) {
  const titleId = useId();
  const trust = useStoreRead<TrustRead>(
    'trust read',
    runtime === null
      ? null
      : async () => {
          const [snapshots, seeded] = await Promise.all([
            Promise.all(
              ROWS.map(({ group }) =>
                runtime.stores.trust.snapshot(group, runtime.versionKeys[group]),
              ),
            ),
            readSeededTrust(runtime.db, runtime.versionKeys, runtime.policy.snapshot().window),
          ]);
          return { snapshots, seeded };
        },
    changes,
  );
  // Before the runtime starts, and for good when it can't, the bundled policy, as How Ratchet decides
  // reads it: the help never says "your last 0 reviewed tickets" (code review B WR-14).
  const [bundled] = useState(bundledPolicy);
  const { tau, window } = (runtime?.policy ?? bundled).snapshot();
  const noNano = runtime?.availability.value === 'unavailable';
  const snapshots = trust.value?.snapshots ?? null;
  const seeded = trust.value?.seeded ?? null;
  const demoted = snapshots === null ? null : demotedLine(snapshots[0]?.demoted ?? []);
  const note = seeded === null ? null : seededNote(seeded, seeded.loadedAt, window);
  const isSeeded = (group: FieldGroup) =>
    seeded !== null && group !== 'draft' && seeded[group].seeded > 0;

  return (
    <section class="card settings-section" aria-labelledby={titleId}>
      <h2 class="card-title">
        <span id={titleId}>Trust on this device</span>
        <TermHelp term="Trust basis" values={{ window: formatCount(window) }} />
      </h2>
      {noNano ? (
        <p class="settings-line">{NO_NANO_TRUST}</p>
      ) : snapshots === null || runtime === null ? (
        trust.failed ? (
          <ReadFailed />
        ) : (
          <SkeletonRows />
        )
      ) : (
        <>
          <ul class="trust-rows">
            {ROWS.map(({ group, label }, index) => {
              const snapshot = snapshots[index];
              if (snapshot === undefined) return null;
              const numbers = trustNumbers(snapshot, tau, window);
              return (
                <li key={group} class="trust-row">
                  <span class="trust-row-label">{label}</span>
                  <TrustWhisker numbers={numbers} tau={tau} size="settings" />
                  <span class="trust-row-text">
                    <WithHelp
                      text={trustRowText(group, numbers, tau, isSeeded(group))}
                      term="Trust"
                      values={{ needed: formatNeeded(tau) }}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
          {note !== null && <p class="settings-line is-secondary">{note}</p>}
          {demoted !== null && <p class="settings-line">{demoted}</p>}
          <p class="settings-line is-secondary">
            <WithHelp text={versionLine(runtime.versionParts)} term="Re-proving trust" />
          </p>
        </>
      )}
    </section>
  );
}
