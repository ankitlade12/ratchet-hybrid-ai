// D5, by task (04-UI-SPEC §11 D5, §10.4; DASH-01): forest rows for Triage, Urgency and Drafts, always
// the three groups, each a rowgroup with its note. Every row reads its agreement with its n (or its
// group's n = 0 wording) and draws the agreement whisker on one shared 0–100% scale; summary rows
// carry the local share. In the tab the whisker sits in the Agreement column under an axis row; in
// the panel each row reflows to two lines, its label and values, then a full-width whisker row
// hidden from screen readers, so the table keeps its rows and columns either way. Pointer-only
// tooltips repeat a row's numbers with its likely range. Words come from dashboard-text.ts.
import type { RangeAggregate } from '@ratchet/router';
import { Fragment } from 'preact';
import { useId, useRef, useState } from 'preact/hooks';
import { AgreementWhisker } from '../ui/charts/agreement-whisker.tsx';
import { ChartTooltip } from '../ui/charts/chart-tooltip.tsx';
import { TermHelp } from '../workspace/term-help.tsx';
import {
  AGREEMENT_RANGE_HELP,
  FOREST_COLUMNS,
  FOREST_TITLE,
  type ForestRow,
  forestGroups,
  lightEditsHelp,
  whiskerTip,
} from './dashboard-text.ts';
import { useChartSurface } from './timeline.tsx';
import { tooltipLeft } from './timeline-geometry.ts';
import { WholeFractions } from './whole-fractions.tsx';

export type ForestTableProps = {
  range: RangeAggregate;
  // The policy's draft edit threshold, for the light-edits explainer.
  lightEditRatio: number;
};

type Tip = { text: string; left: number; top: number };

export function ForestTable({ range, lightEditRatio }: ForestTableProps) {
  const surface = useChartSurface();
  const titleId = useId();
  const card = useRef<HTMLElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const groups = forestGroups(range);
  const tab = surface === 'tab';

  // A row's whisker under the pointer: its tooltip beside it, flipped at the card's edge.
  const pointAt = (row: ForestRow) => (event: PointerEvent) => {
    const box = card.current?.getBoundingClientRect();
    const whisker = (event.currentTarget as Element).getBoundingClientRect();
    if (box === undefined || row.rate.n === 0) return;
    setTip({
      text: whiskerTip(row.rate.a, row.rate.n),
      left: tooltipLeft(whisker.right - box.left - 12, box.width),
      top: whisker.bottom - box.top + 4,
    });
  };

  const whisker = (row: ForestRow) => (
    <span class="forest-whisker" onPointerEnter={pointAt(row)} onPointerLeave={() => setTip(null)}>
      <AgreementWhisker rate={row.rate} arm={row.arm} />
    </span>
  );

  return (
    <section ref={card} class="card forest" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        {FOREST_TITLE}
      </h2>
      <table class={tab ? 'forest-table is-tab' : 'forest-table is-panel'}>
        <thead>
          <tr>
            <th scope="col">{FOREST_COLUMNS[0]}</th>
            <th scope="col">
              <span class="forest-heading">
                {FOREST_COLUMNS[1]}
                <TermHelp entry={AGREEMENT_RANGE_HELP} />
              </span>
            </th>
            <th scope="col">{FOREST_COLUMNS[2]}</th>
          </tr>
          {tab && (
            // biome-ignore lint/a11y/noAriaHiddenOnFocusable: a table row isn't focusable; this one holds only the axis drawing
            <tr class="forest-axis" aria-hidden="true">
              <td />
              <td>
                <span class="forest-axis-labels">
                  <span>0%</span>
                  <span>50%</span>
                  <span>100%</span>
                </span>
              </td>
              <td />
            </tr>
          )}
        </thead>
        {groups.map((group) => (
          <tbody key={group.group}>
            <tr class="forest-group">
              <th scope="rowgroup" colSpan={3}>
                <span class="forest-group-name">{group.name}</span>{' '}
                <span class="forest-group-note">
                  {group.note}
                  {group.group === 'drafts' && <TermHelp entry={lightEditsHelp(lightEditRatio)} />}
                </span>
              </th>
            </tr>
            {group.rows.map((row) =>
              tab ? (
                <tr key={row.label} class={`forest-row is-${row.arm}`}>
                  <th scope="row">{row.label}</th>
                  <td>
                    <span class="forest-agreement">
                      {whisker(row)}
                      <span class="forest-value">
                        <WholeFractions text={row.agreement} />
                      </span>
                    </span>
                  </td>
                  <td class="forest-value">
                    <WholeFractions text={row.localShare ?? ''} />
                  </td>
                </tr>
              ) : (
                <Fragment key={row.label}>
                  <tr class={`forest-row is-${row.arm}${row.rate.n === 0 ? ' is-bare' : ''}`}>
                    <th scope="row">{row.label}</th>
                    <td class="forest-value">
                      <WholeFractions text={row.agreement} />
                    </td>
                    <td class="forest-value">
                      <WholeFractions text={row.localShare ?? ''} />
                    </td>
                  </tr>
                  {row.rate.n > 0 && (
                    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: a table row isn't focusable; this one holds only the whisker drawing
                    <tr class="forest-whisker-row" aria-hidden="true">
                      <td colSpan={3}>{whisker(row)}</td>
                    </tr>
                  )}
                </Fragment>
              ),
            )}
            {group.after !== null && (
              <tr class="forest-after">
                <td colSpan={3}>{group.after}</td>
              </tr>
            )}
          </tbody>
        ))}
      </table>
      {tip !== null && <ChartTooltip lines={[{ text: tip.text }]} left={tip.left} top={tip.top} />}
    </section>
  );
}

// D9's loading by-task card: its title and three still skeleton rows.
export function ForestSkeleton() {
  return (
    <section class="card forest" aria-label={FOREST_TITLE} aria-busy="true">
      <h2 class="card-title">{FOREST_TITLE}</h2>
      <div class="skeleton-rows" aria-hidden="true">
        <span class="skeleton-line" />
        <span class="skeleton-line" />
        <span class="skeleton-line" />
      </div>
    </section>
  );
}
