// Tap-to-explain (UI-SPEC W8; DF-03, AF-03): an inline disclosure inside the record card, below the
// receipt, never a modal. Its blocks come from explainBlocks, fixed templates over the router's
// record; when it opens it reads each similar past ticket from the example bank, so a ticket
// excluded or cleared since says so. Example snippets render as text nodes only (T-03-12).
// Fixture-safe: types from the router and the runtime, values only from dependency-free modules.
import type { BankEntry } from '@ratchet/router';
import { useEffect, useState } from 'preact/hooks';
import type { WorkspaceRuntime } from '../app/runtime.ts';
import { reportFailure } from '../platform/errors.ts';
import {
  type ExplainBlock,
  type ExplainInput,
  type ExplainLine,
  explainBlocks,
  type RecordPolicy,
} from './explain-text.ts';
import type { WorkspaceView } from './view-model.ts';

export type ExplainerProps = {
  id: string;
  view: WorkspaceView;
  runtime: Pick<WorkspaceRuntime, 'stores' | 'clock'> | null;
  policy: RecordPolicy;
  online: boolean;
  // Fixture mode (no runtime): the example bank entries a live explainer would read.
  examples?: ReadonlyMap<string, BankEntry | undefined>;
  // The sample inbox's share of the triage trust (D-26), as the receipt read it; absent or null when
  // no sample inbox was loaded, and in fixture mode.
  seeded?: ExplainInput['seeded'];
};

function Line({ line }: { line: ExplainLine }) {
  return (
    <p class="explainer-line">
      {line.lead !== undefined && <strong class="explainer-lead">{line.lead} </strong>}
      {line.text}
      {line.quote !== undefined && (
        <>
          {' · '}
          <span class="explainer-quote">{line.quote}</span>
        </>
      )}
      {line.note !== undefined && <span class="explainer-note"> {line.note}</span>}
    </p>
  );
}

function Block({ block }: { block: ExplainBlock }) {
  const keyed = block.lines.map((line, position) => ({ line, key: `${block.id}-${position}` }));
  const [first, ...rest] = keyed;
  return (
    <section class={`explainer-block is-${block.id}`}>
      {block.heading !== null && <h3 class="explainer-heading">{block.heading}</h3>}
      {first !== undefined && <Line key={first.key} line={first.line} />}
      {block.loading === true && (
        <span class="explainer-skeleton" aria-hidden="true">
          <span class="skeleton-line" />
          <span class="skeleton-line" />
          <span class="skeleton-line" />
        </span>
      )}
      {rest.map((item) => (
        <Line key={item.key} line={item.line} />
      ))}
      {block.footnote !== undefined && <p class="explainer-footnote">{block.footnote}</p>}
    </section>
  );
}

export function Explainer({
  id,
  view,
  runtime,
  policy,
  online,
  examples,
  seeded = null,
}: ExplainerProps) {
  const ids = view.retrieved?.exampleIds ?? [];
  const wanted = ids.join('\n');
  const [read, setRead] = useState<ExplainInput['examples']>(
    runtime === null ? (examples ?? 'loading') : 'loading',
  );

  useEffect(() => {
    if (runtime === null) return;
    let current = true;
    setRead('loading');
    const list = wanted === '' ? [] : wanted.split('\n');
    Promise.all(list.map((exampleId) => runtime.stores.examples.byTicketId(exampleId))).then(
      (entries) => {
        if (current) setRead(new Map(list.map((exampleId, at) => [exampleId, entries[at]])));
      },
      (error: unknown) => {
        reportFailure('example bank read', error);
        if (current) setRead('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [runtime, wanted]);

  const blocks = explainBlocks({
    view,
    policy,
    online,
    examples: read,
    now: runtime?.clock.now() ?? view.createdAt,
    seeded,
  });
  return (
    <div id={id} class="explainer">
      {blocks.map((block) => (
        <Block key={block.id} block={block} />
      ))}
    </div>
  );
}
