// D7, by day (04-UI-SPEC §11 D7, §18.4): the dated log, newest first, in this computer's time zone.
// Today is the one open day ("so far") and the only row a live update changes; empty days fold.
// Where its column is at least 360px wide it is a table (Day, Reviewed, On device, Never left,
// Agreement); narrower, list rows with the day on line 1 and its facts on line 2. Both forms are in
// the page and a container query shows one, so each keeps its own semantics. The rows and their
// words come from days.ts and dashboard-text.ts.
import { useId } from 'preact/hooks';
import { ListRow } from '../ui/list-row.tsx';
import { formatCount } from '../workspace/format.ts';
import {
  countCell,
  DAY_COLUMNS,
  DAY_LOG_NOTE,
  DAY_LOG_TITLE,
  dayAgreementCell,
  dayFacts,
  SO_FAR,
} from './dashboard-text.ts';
import type { DayLogRow } from './days.ts';

export function DayLog({ rows }: { rows: readonly DayLogRow[] }) {
  const titleId = useId();
  return (
    <section class="card day-log" aria-labelledby={titleId}>
      <div class="day-log-head">
        <h2 id={titleId} class="card-title">
          {DAY_LOG_TITLE}
        </h2>
        <p class="day-log-note">{DAY_LOG_NOTE}</p>
      </div>
      <table class="day-log-table">
        <thead>
          <tr>
            {DAY_COLUMNS.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) =>
            row.kind === 'day' ? (
              <tr key={row.key} class={row.soFar ? 'is-today' : undefined}>
                <th scope="row">
                  <span class="day-log-day">
                    {row.label}
                    {row.soFar && <span class="tag">{SO_FAR}</span>}
                  </span>
                </th>
                <td>{formatCount(row.aggregate.reviewed)}</td>
                <td>{countCell(row.aggregate.answered.onDevice, row.aggregate.reviewed)}</td>
                <td>{countCell(row.aggregate.text.neverLeft, row.aggregate.reviewed)}</td>
                <td>{dayAgreementCell(row.aggregate.triage.all.a, row.aggregate.reviewed)}</td>
              </tr>
            ) : (
              <tr key={row.key} class="is-empty">
                <td colSpan={DAY_COLUMNS.length}>{row.text}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      <ul class="list-rows day-log-list">
        {rows.map((row) =>
          row.kind === 'day' ? (
            <ListRow
              key={row.key}
              name={row.label}
              tags={row.soFar ? [SO_FAR] : []}
              facts={dayFacts({
                reviewed: row.aggregate.reviewed,
                onDevice: row.aggregate.answered.onDevice,
                neverLeft: row.aggregate.text.neverLeft,
                agreement: row.aggregate.triage.all.a,
              })}
            />
          ) : (
            <li key={row.key} class="list-row day-log-empty">
              {row.text}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

// D9's loading log: its title and seven still rows.
export function DayLogSkeleton() {
  return (
    <section class="card day-log" aria-label={DAY_LOG_TITLE} aria-busy="true">
      <h2 class="card-title">{DAY_LOG_TITLE}</h2>
      <div class="skeleton-rows" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5, 6].map((line) => (
          <span key={line} class="skeleton-line" />
        ))}
      </div>
    </section>
  );
}
