// The route receipt (WORK-06, D-21; UI-SPEC W7): three facts on every answer, every word from
// receiptLines. Line 1 says who answered; line 2 where the text went, from the send ledger and the
// cloud events, never from the route or the SDK's reported source; line 3 trust with its n beside
// the small whisker, or why the cloud answered. On a cloud answer the practice meter follows it.
// Text renders through Preact text nodes only. Fixture-safe: types from the router and the
// runtime, values only from dependency-free modules; with runtime null the view carries
// everything a live runtime would read.
import { Fragment } from 'preact';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { online } from '../platform/connectivity.ts';
import { PracticeMeter } from './practice-meter.tsx';
import { CAUTION_TAGS, receiptLines, receiptPolicy } from './receipt-text.ts';
import { TrustWhisker } from './trust-whisker.tsx';
import type { WorkspaceView } from './view-model.ts';
import './receipt.css';

export type ReceiptProps = {
  view: WorkspaceView;
  runtime: Pick<
    WorkspaceRuntime,
    'adapterKind' | 'policy' | 'stores' | 'versionKeys' | 'availability' | 'clock'
  > | null;
  explainerOpen: boolean;
  onToggleExplainer: () => void;
  interactive: boolean;
};

export function Receipt({ view, runtime, interactive }: ReceiptProps) {
  const live = interactive && runtime !== null;
  const policy = receiptPolicy(runtime?.policy.snapshot() ?? null);
  const { line1, line2, line3 } = receiptLines({
    view,
    policy,
    // Queued cloud work waits for the connection as it is now; a fixture uses its own record.
    online: live ? online.value : view.online,
    adapterKind: runtime?.adapterKind ?? null,
    availability: runtime?.availability.value ?? null,
  });
  const hasLine3 = line3.text !== '' || line3.tags.length > 0;
  return (
    <>
      <div class="receipt">
        <p class={`receipt-line receipt-who${line1.dot === null ? '' : ` is-${line1.dot}`}`}>
          <span class="receipt-dot" aria-hidden="true" />
          {line1.text}
        </p>
        <p class="receipt-line receipt-where">{line2.text}</p>
        {hasLine3 && (
          <p class="receipt-line receipt-trust">
            {line3.whisker !== null && (
              <TrustWhisker numbers={line3.whisker} tau={policy.tau} size="receipt" />
            )}
            <span class="receipt-trust-text">
              {line3.text}
              {line3.tags.map((tag, index) => (
                <Fragment key={tag}>
                  {index > 0 || line3.text !== '' ? ' · ' : null}
                  <span class={CAUTION_TAGS.has(tag) ? 'receipt-tag is-caution' : 'receipt-tag'}>
                    {tag}
                  </span>
                </Fragment>
              ))}
            </span>
          </p>
        )}
      </div>
      {view.answer?.source === 'in_cloud' && (
        <PracticeMeter
          view={view}
          runtime={runtime}
          snapshot={view.trust.triage ?? view.trustAtRouting}
          interactive={interactive}
        />
      )}
    </>
  );
}
