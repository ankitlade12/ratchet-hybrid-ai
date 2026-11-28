// The practice meter (UI-SPEC W10; WORK-10, D-22): on a cloud answer, inside the record card below
// the receipt, Nano's practice on this device as a card-wide whisker and one line, from the live
// triage trust snapshot, with the "Trust" help after its title. A live meter reads the trust store
// on mount and again whenever this ticket's trust changes; a fixture takes its snapshot as a prop.
// Every word comes from meterLines. Fixture-safe: types from the router and the runtime, values only from
// dependency-free modules; with interactive false it holds no focusable control.
import type { TrustSnapshot } from '@ratchet/router';
import { useEffect, useId, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { reportFailure } from '../platform/errors.ts';
import { recordPolicy } from './explain-text.ts';
import { formatCount, formatNeeded } from './format.ts';
import { meterLines } from './meter-text.ts';
import { surfaceHint } from './strip-items.ts';
import { TermHelp } from './term-help.tsx';
import { TrustWhisker } from './trust-whisker.tsx';
import type { WorkspaceView } from './view-model.ts';

export type PracticeMeterProps = {
  view: WorkspaceView;
  // With onDevice, this page's download shows with its percent (plan 03-08).
  runtime:
    | (Pick<WorkspaceRuntime, 'stores' | 'versionKeys' | 'availability' | 'policy'> &
        Partial<Pick<WorkspaceRuntime, 'onDevice'>>)
    | null;
  // Fixture mode (no runtime): the snapshot a live meter would read.
  snapshot?: Pick<TrustSnapshot, 'bound' | 'n' | 'agree' | 'demoted'> | null;
  interactive: boolean;
  // Why triage trust last restarted, in W18's short form, for the n=0 line (W10).
  resetCause?: string | null;
  // How many of the scored outcomes are Ratchet's sample inbox's (D-26), as the receipt read them;
  // 0 or absent when none are, and in fixture mode.
  seeded?: number;
};

export function PracticeMeter({
  view,
  runtime,
  snapshot,
  interactive,
  resetCause = null,
  seeded = 0,
}: PracticeMeterProps) {
  const titleId = useId();
  const [live, setLive] = useState<TrustSnapshot | null>(null);
  const changed = view.trust.triage;
  useEffect(() => {
    if (runtime === null) return;
    let current = true;
    runtime.stores.trust.snapshot('triage', runtime.versionKeys.triage).then(
      (next) => {
        if (current) setLive(next);
      },
      (error: unknown) => reportFailure('trust read', error),
    );
    return () => {
      current = false;
    };
  }, [runtime, changed]);

  const policy = recordPolicy(runtime?.policy.snapshot() ?? null);
  // A download this page follows reads as downloading, with its percent, even before Chrome's own
  // availability says so (§12, W10).
  const facts = runtime?.onDevice?.value;
  const following = facts?.startedHere === true;
  const meter = meterLines({
    view,
    snapshot: runtime === null ? (snapshot ?? null) : live,
    policy,
    availability: following ? 'downloading' : (runtime?.availability.value ?? null),
    download: following ? (facts?.progress ?? null) : null,
    resetCause,
    // Its "Set up on-device AI" link keeps the panel's hint (§7; code review B WR-13); a fixture
    // draws no link.
    surface: interactive ? surfaceHint(location.search) : 'tab',
    seeded,
  });
  const loading = meter.lines.length === 0;
  return (
    <section
      class="practice-meter"
      aria-labelledby={titleId}
      aria-busy={loading ? 'true' : undefined}
    >
      <p class="meter-title">
        <span id={titleId}>{meter.title}</span>
        <TermHelp
          term={meter.help}
          values={{ needed: formatNeeded(policy.tau), window: formatCount(policy.window) }}
          interactive={interactive}
        />
      </p>
      {meter.whisker !== null && (
        <TrustWhisker
          numbers={meter.whisker}
          tau={policy.tau}
          size="meter"
          demoted={meter.demoted}
        />
      )}
      {loading && <span class="skeleton-line" aria-hidden="true" />}
      {meter.lines.map((line) => (
        <p key={line} class="meter-line">
          {line}
        </p>
      ))}
      {meter.action !== null &&
        (interactive ? (
          <a class="text-button meter-action" href={meter.action.href}>
            {meter.action.label}
          </a>
        ) : (
          <span class="meter-action">{meter.action.label}</span>
        ))}
      {meter.outcome !== null && <p class="meter-outcome">{meter.outcome}</p>}
    </section>
  );
}
