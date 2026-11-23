// "How it works" (UI-SPEC §24.2; 03-DESIGN.md §9): three numbered record entries below the fold,
// each a claim, a paragraph and one real Workspace component in fixture mode showing the same
// example ticket in a different state, labeled "Example":
// 1. where the text goes: receipt R3, the cloud's answer while Nano practices;
// 2. how Nano earns its place: the trust whisker practicing (13 of 13), then trusted (177 of 180);
// 3. offline is normal: the strip's "Offline" and its waiting checks, and receipt R7.
// Each entry's number is a link to its own anchor. Every word an example prints comes from the
// Workspace's own builders, and every trust number from trust.ts. The scroll-linked docked panel
// is Phase 6's (D-40). Fixture-safe: no Firebase or router runtime.
import type { ComponentChildren } from 'preact';
import { recordPolicy } from '../workspace/explain-text.ts';
import { meterLines } from '../workspace/meter-text.ts';
import { Receipt } from '../workspace/receipt.tsx';
import { trustText } from '../workspace/receipt-text.ts';
import { StatusStrip } from '../workspace/status-strip.tsx';
import { stripItems } from '../workspace/strip-items.ts';
import { trustNumbers } from '../workspace/trust-numbers.ts';
import { TrustWhisker } from '../workspace/trust-whisker.tsx';
import type { WorkspaceView } from '../workspace/view-model.ts';
import { LANDING_FIXTURES, type TrustCount, trustSnapshot } from './fixtures.ts';

const POLICY = recordPolicy(null);
const { views, shells, trust } = LANDING_FIXTURES;

function FixtureReceipt({ view, meter }: { view: WorkspaceView; meter?: boolean }) {
  return (
    <Receipt
      view={view}
      runtime={null}
      explainerOpen={false}
      onToggleExplainer={() => {}}
      interactive={false}
      meter={meter}
    />
  );
}

// One whisker row: its label, the whisker and its words, all from the same count.
function WhiskerRow({ label, count }: { label: string; count: TrustCount }) {
  const numbers = trustNumbers(trustSnapshot(count), POLICY.tau, POLICY.window);
  const words = numbers.trusted
    ? trustText(numbers, POLICY.tau)
    : (meterLines({
        view: views.cloud,
        snapshot: trustSnapshot(count),
        policy: POLICY,
        availability: null,
      }).lines[0] ?? '');
  return (
    <div class="whisker-row">
      <span class="whisker-row-label">{label}</span>
      <TrustWhisker numbers={numbers} tau={POLICY.tau} size="settings" />
      <span class="whisker-row-words">{words}</span>
    </div>
  );
}

// One record entry: its number linking to its own anchor in the margin, then its claim, its
// paragraph and its example.
function Entry(props: {
  id: string;
  number: number;
  claim: string;
  paragraph: string;
  children: ComponentChildren;
}) {
  return (
    <li id={props.id} class="entry">
      {/* Named with its claim, so each number reads apart from the others in a links list (code
          review B IN-08). */}
      <a
        class="entry-number"
        href={`#${props.id}`}
        aria-label={`Link to this section: ${props.claim}`}
      >
        {props.number}
      </a>
      <div class="entry-body">
        <h3 class="entry-claim">{props.claim}</h3>
        <p class="entry-text">{props.paragraph}</p>
        <figure class="entry-example">
          <figcaption class="example-band">
            <span class="tag">Example</span>
          </figcaption>
          {props.children}
        </figure>
      </div>
    </li>
  );
}

export function RecordEntries() {
  return (
    <section id="how-it-works" class="how-it-works" aria-labelledby="how-it-works-title">
      <h2 id="how-it-works-title" class="how-title">
        How it works
      </h2>
      <ol class="entries">
        <Entry
          id="where-text-goes"
          number={1}
          claim="Your ticket text stays put unless the answer says otherwise."
          paragraph="Ratchet keeps its examples and its trust record in this browser. When a ticket is answered, double-checked or drafted in the cloud, the answer says so. Turn on Local only and the text never leaves this device."
        >
          <FixtureReceipt view={views.cloud} meter={false} />
        </Entry>
        <Entry
          id="nano-earns-it"
          number={2}
          claim="Nano earns its place on your tickets."
          paragraph="Gemini Nano practices on every ticket in your browser. It answers on its own only after it has agreed with your final answers often enough. The answer shows how often, and how many tickets that’s based on."
        >
          <div class="whisker-rows">
            <WhiskerRow label="Practicing" count={trust.practicing} />
            <WhiskerRow label="Trusted" count={trust.trusted} />
          </div>
        </Entry>
        <Entry
          id="offline"
          number={3}
          claim="Offline and cloud-only are normal."
          paragraph="With Wi-Fi off, Nano still triages, marked ‘local, unverified’, and checks wait for your connection. Without Nano, every feature runs in the cloud."
        >
          <StatusStrip
            items={stripItems(shells.offline, 'panel')}
            surface="panel"
            interactive={false}
          />
          <FixtureReceipt view={views.offline} />
        </Entry>
      </ol>
    </section>
  );
}
