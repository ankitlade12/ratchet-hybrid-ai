// D6, the tiles (04-UI-SPEC §11 D6; DASH-02, D-25, D-26): cloud calls avoided with its estimated
// savings (or "Extra cloud calls" with its own sentence), the spend estimate at list price, and time
// to category by tier, device first, as two histograms at the buckets' resolution with one "Show as
// table" for both. Dollars are integer micro-USD until dashboard-text.ts rounds them to cents; no
// figure is ever a bill. The two money tiles share a row and wrap into one column below 640px; time to
// category spans the row under them, since a 232px tile can't hold its 216px histogram inside the
// card's padding, and sets its two tiers side by side where they fit.
import type { RangeAggregate } from '@ratchet/router';
import { useId, useState } from 'preact/hooks';
import { StatTile } from '../ui/stat-tile.tsx';
import {
  BUCKET_LABELS,
  bucketCell,
  callsTile,
  LATENCY_CAPTION,
  LATENCY_COLUMNS,
  LATENCY_TITLE,
  LIST_PRICE_HELP,
  latencyLine,
  spendTile,
  TIER_NAMES,
  TIME_TO_CATEGORY_HELP,
} from './dashboard-text.ts';
import { LatencyHistogram } from './latency-histogram.tsx';
import { TableToggle } from './timeline.tsx';

export function Tiles({ range }: { range: RangeAggregate }) {
  const tableId = useId();
  const [tableOpen, setTableOpen] = useState(false);
  const calls = callsTile(range.calls.avoided, range.cost.savedMicro);
  const spend = spendTile(range.cost.micro, range.calls.made, range.reviewed);
  const { device, cloud } = range.latency;
  const total = (counts: readonly number[]) => counts.reduce((sum, count) => sum + count, 0);
  return (
    <div class="tiles">
      <div class="tiles-pair">
        <StatTile
          title={calls.title}
          help={LIST_PRICE_HELP}
          value={calls.value}
          lines={[calls.line]}
        />
        <StatTile title={spend.title} value={spend.value} lines={[spend.line]} />
      </div>
      <StatTile title={LATENCY_TITLE} help={TIME_TO_CATEGORY_HELP}>
        <div class="latency-rows">
          {(['device', 'cloud'] as const).map((tier) => (
            <div key={tier} class={`latency-row is-${tier}`}>
              <p class="latency-tier">
                <span class="arm-dot" aria-hidden="true" />
                {TIER_NAMES[tier]}
              </p>
              <LatencyHistogram counts={tier === 'device' ? device : cloud} tier={tier} />
              <p class="stat-tile-line">
                {latencyLine(tier === 'device' ? device : cloud, tier, range.reviewed)}
              </p>
            </div>
          ))}
        </div>
        <TableToggle
          open={tableOpen}
          controls={tableId}
          onToggle={() => setTableOpen((open) => !open)}
        />
        {tableOpen && (
          <div id={tableId} class="chart-table-wrap">
            <table class="chart-table">
              <caption>{LATENCY_CAPTION}</caption>
              <thead>
                <tr>
                  {LATENCY_COLUMNS.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {BUCKET_LABELS.map((label, bucket) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td>{bucketCell(device[bucket] ?? 0, total(device))}</td>
                    <td>{bucketCell(cloud[bucket] ?? 0, total(cloud))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </StatTile>
    </div>
  );
}

// D9's loading tiles: three tiles of two still lines each, laid out as the tiles are.
export function TilesSkeleton() {
  const tile = (key: number) => (
    <div key={key} class="card stat-tile">
      <span class="skeleton-line" />
      <span class="skeleton-line" />
    </div>
  );
  return (
    <div class="tiles" aria-hidden="true">
      <div class="tiles-pair">{[0, 1].map(tile)}</div>
      {tile(2)}
    </div>
  );
}
