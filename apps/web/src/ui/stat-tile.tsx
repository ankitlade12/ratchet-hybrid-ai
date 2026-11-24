// StatTile (04-UI-SPEC §9): a record card with its title (13/600, with an optional "?" beside it),
// its value (18/600, tabular), then one or two lines (13px), or a figure of its own. No deltas and no
// sparklines [UIR]: a tile states a number and what it is. Text goes in as text only.
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import type { GlossaryEntry } from '../workspace/glossary.ts';
import { TermHelp } from '../workspace/term-help.tsx';

export type StatTileProps = {
  title: string;
  help?: GlossaryEntry;
  value?: string;
  lines?: readonly string[];
  children?: ComponentChildren;
};

export function StatTile({ title, help, value, lines = [], children }: StatTileProps) {
  const titleId = useId();
  return (
    <section class="card stat-tile" aria-labelledby={titleId}>
      <div class="stat-tile-head">
        <h2 id={titleId} class="stat-tile-title">
          {title}
        </h2>
        {help !== undefined && <TermHelp entry={help} />}
      </div>
      {value !== undefined && <p class="stat-tile-value">{value}</p>}
      {lines.map((line) => (
        <p key={line} class="stat-tile-line">
          {line}
        </p>
      ))}
      {children}
    </section>
  );
}
