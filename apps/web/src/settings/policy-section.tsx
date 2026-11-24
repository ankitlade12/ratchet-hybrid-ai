// S5, How Ratchet decides (UI-SPEC §13; D-37): the routing policy, read-only, as plain sentences,
// each with where its value came from ("set remotely", "built-in default", "held at its limit", or
// from Phase 4 the team's lead, D-31) and the term help it needs. The bundled defaults show at
// once, before the runtime has read Remote Config (§18 loading), and the rows change in place on a
// Remote Config update or a team snapshot (D-30, D-31). No prompt version, thinking level, symbol
// or model ID reaches it.
import { useId, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { bundledPolicy, policyRevision } from '../platform/policy-source.ts';
import { POLICY_FOOTER, policySentences } from './settings-text.ts';
import { WithHelp } from './with-help.tsx';

export function PolicySection({ runtime }: { runtime: WorkspaceRuntime | null }) {
  const titleId = useId();
  const [bundled] = useState(bundledPolicy);
  const source = runtime?.policy ?? bundled;
  // Read while drawing, so a change of the policy draws the rows again.
  policyRevision(source).value;
  const applied = source.teamPolicy();
  const rows = policySentences(source.snapshot(), source.sources(), applied?.team.role ?? null);
  return (
    <section class="card settings-section" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        How Ratchet decides
      </h2>
      <ul class="policy-rows">
        {rows.map((row) => (
          <li key={row.key} class="policy-row">
            <span class="policy-row-text">
              {row.help === null ? (
                row.text
              ) : (
                <WithHelp text={row.text} term={row.help} values={row.values} />
              )}
            </span>
            <span class="policy-row-source">{row.source}</span>
          </li>
        ))}
      </ul>
      <p class="settings-line is-secondary">{POLICY_FOOTER}</p>
    </section>
  );
}
