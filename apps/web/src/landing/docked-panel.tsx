// The front door's docked example panel (UI-SPEC §24.1; 03-DESIGN.md §9): Ratchet's side panel at
// its true width, docked at the desk's right edge, drawn by the Workspace's own components in
// fixture mode from sample 4's final on-device answer, on the panel's own ground. Top to bottom: the
// "Example" band, the panel's status strip, the ticket cut at six lines, the record card with
// receipt R1 and its whisker, and the top of Nano's draft, which the panel's edge cuts. It is an
// aside whose visual content is hidden from assistive technology behind one visually hidden
// summary, and it holds no focusable control. The summary's words come from the same fixture:
// its numbers through trust.ts, its draft through the draft card's own line.
// Fixture-safe: no Firebase or router runtime.
import { DraftCard, draftLine1 } from '../workspace/draft-card.tsx';
import { recordPolicy } from '../workspace/explain-text.ts';
import { formatCount } from '../workspace/format.ts';
import { RecordCard } from '../workspace/record-card.tsx';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { stripItems } from '../workspace/strip-items.ts';
import { TicketView } from '../workspace/ticket-view.tsx';
import { trustNumbers } from '../workspace/trust-numbers.ts';
import { LANDING_FIXTURES, trustSnapshot } from './fixtures.ts';

export const EXAMPLE_CAPTION = 'Illustrative example. No model runs on this page.';

// The spoken form of what the panel shows (UI-SPEC §24.1, amendment A13), the draft included.
export function panelSummary(): string {
  const policy = recordPolicy(null);
  const trust = trustNumbers(
    trustSnapshot(LANDING_FIXTURES.trust.trusted),
    policy.tau,
    policy.window,
  );
  const drafted = draftLine1(LANDING_FIXTURES.views.panel, false)?.text ?? '';
  const draft =
    drafted === '' ? '' : ` Its reply was ${drafted.charAt(0).toLowerCase()}${drafted.slice(1)}.`;
  return `Example: a damaged-item ticket answered by Nano on this device. The text stayed on this device. Trusted ${trust.low} percent from ${formatCount(trust.n)} tickets.${draft}`;
}

export function DockedPanel() {
  const { panel } = LANDING_FIXTURES.views;
  return (
    <aside class="docked-panel" aria-label="Example of the Ratchet side panel">
      <p class="docked-panel-summary visually-hidden">{panelSummary()}</p>
      <div class="docked-panel-frame" aria-hidden="true">
        <p class="example-band">
          <span class="tag">Example</span>
          <span>{EXAMPLE_CAPTION}</span>
        </p>
        <StatusStrip
          items={stripItems(LANDING_FIXTURES.shells.panel, 'panel')}
          surface="panel"
          interactive={false}
        />
        <div class="docked-panel-body">
          <TicketView view={panel} now={panel.createdAt} purged={false} interactive={false} />
          <RecordCard view={panel} runtime={null} interactive={false} />
          <div class="docked-panel-draft">
            <DraftCard
              view={panel}
              runtime={null}
              interactive={false}
              trust={trustSnapshot(LANDING_FIXTURES.trust.drafts)}
            />
          </div>
        </div>
      </div>
    </aside>
  );
}
