// An arm sheet (05-UI-SPEC §9, §11 L5; D-10): one policy's measures set upright on rows R0 to R9, a
// card beside the other arms' with every row on one shared line across them ("One armature"). Every
// row renders from the first frame, holding a skeleton where its value will be, and values replace
// skeletons in place, so nothing reflows as replays run or runs switch ("Columns never move"). Every
// figure comes from the shared outcome row and every word from lab-text.ts; the thin bar and the
// agreement whisker are Phase 4's own. A failed replay keeps its head and shows its caution notice in
// place of the rows (E25): never a substitute. No Firebase.

import type { PolicyName } from '@ratchet/router';
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import { AgreementWhisker } from '../ui/charts/agreement-whisker.tsx';
import { SegmentedBar } from '../ui/charts/segmented-bar.tsx';
import type { GlossaryValues } from '../workspace/glossary.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import {
  type ArmProgress,
  type ArmStyle,
  armState,
  type RowId,
  RULES,
  type SheetItem,
  type SheetRow,
} from './lab-text.ts';
import { LineKey } from './learning-curve.tsx';

// How many 13px skeleton lines a row holds before its value arrives: about the lines it will print.
const SKELETON_LINES: Readonly<Record<RowId, number>> = {
  R1: 3,
  R2: 2,
  R3: 4,
  R4: 2,
  R5: 2,
  R6: 2,
  R7: 3,
  R8: 6,
  R9: 3,
};

export type SheetHead = { id: RowId; label: string; term: SheetRow['term'] };

export type ArmSheetProps = {
  policy: PolicyName;
  run: string;
  // The pair's key, which the curve's line and the emphasis share.
  pairKey: string;
  name: string;
  style: ArmStyle;
  compact?: boolean;
  // The heading level: the default sheets are h2, the other five's (under their own h2) h3.
  level?: 2 | 3;
  // Where the replay stands, for the state line under the rule.
  progress: ArmProgress;
  // The rows' labels and helps, shown from the first frame.
  heads: readonly SheetHead[];
  // The finished rows, by id; a row missing here holds its skeleton.
  rows: Partial<Record<RowId, SheetItem[]>>;
  // The replay's failure (E25), shown in place of the rows.
  failure?: ComponentChildren;
  // The compact form's small multiple (R0b), under the head.
  multiple?: ComponentChildren;
  // The event digest of the finished replay, for parity checks.
  digest?: string;
  // The values the rows' helps fill in (the cloud calls' bases).
  values?: GlossaryValues;
  onEmphasis?(key: string | null): void;
};

function Item({ item }: { item: SheetItem }) {
  switch (item.kind) {
    case 'bar':
      return <SegmentedBar parts={item.parts} />;
    case 'whisker':
      return (
        <span class="sheet-whisker">
          <AgreementWhisker rate={{ a: item.a, n: item.n }} arm="device" />
        </span>
      );
    case 'head':
      return (
        <span class="sheet-block-head">
          {item.text}
          <TermHelp term={item.term} />
        </span>
      );
    case 'line':
      return (
        <span
          class={`sheet-line is-${item.size}${item.secondary ? ' is-secondary' : ''}${item.dot === null ? '' : ` has-dot is-${item.dot}`}`}
        >
          {item.dot !== null && <span class={`sheet-dot is-${item.dot}`} aria-hidden="true" />}
          <span>
            {item.pre}
            {item.strong !== '' && <strong>{item.strong}</strong>}
            {item.post}
          </span>
        </span>
      );
  }
}

function Skeleton({ lines }: { lines: number }) {
  return (
    <span class="sheet-skeleton" aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <span key={index} class="skeleton-line" />
      ))}
    </span>
  );
}

export function ArmSheet({
  policy,
  run,
  pairKey,
  name,
  style,
  compact = false,
  level = 2,
  progress,
  heads,
  rows,
  failure,
  multiple,
  digest,
  values,
  onEmphasis,
}: ArmSheetProps) {
  const id = `lab-sheet-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const Heading = level === 2 ? 'h2' : 'h3';
  const busy = progress.state !== 'done' && failure === undefined;
  return (
    <section
      class={`card arm-sheet${compact ? ' is-compact' : ''}${failure === undefined ? '' : ' is-failed'}`}
      aria-labelledby={id}
      aria-busy={busy}
      data-arm={policy}
      data-run={run}
      data-pair={pairKey}
      data-digest={digest}
      // Focus on any of the sheet's "?" raises its arm on the curve; leaving the sheet restores it.
      onFocusCapture={() => onEmphasis?.(pairKey)}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) onEmphasis?.(null);
      }}
    >
      <header
        class="arm-head"
        onPointerEnter={() => onEmphasis?.(pairKey)}
        onPointerLeave={() => onEmphasis?.(null)}
      >
        {/* The name's "?" sits 4px after it, outside the heading, so the sheet is named by its name. */}
        <div class="arm-title">
          <Heading id={id} class="arm-name">
            <LineKey style={style} />
            <span>{name}</span>
          </Heading>
          {policy === 'firebase-default' && <TermHelp term="Prefer on device" />}
        </div>
        <p class="arm-rule">{RULES[policy]}</p>
        <p class="arm-state">{armState(progress)}</p>
      </header>
      {compact && <div class="arm-multiple">{multiple}</div>}
      {failure !== undefined ? (
        <div class="arm-failed">{failure}</div>
      ) : (
        <dl class="arm-rows">
          {heads.map((head) => {
            const items = rows[head.id];
            return (
              <div key={head.id} class="arm-row" data-row={head.id}>
                <dt>
                  {head.label}
                  {head.term !== null && <TermHelp term={head.term} values={values} />}
                </dt>
                <dd>
                  {items === undefined || items.length === 0 ? (
                    <Skeleton lines={SKELETON_LINES[head.id]} />
                  ) : (
                    items.map((item, index) => <Item key={index} item={item} />)
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}
