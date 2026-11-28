// The latency histogram (04-UI-SPEC §10.5, D-26): one tier's time to category in the nine fixed
// buckets, as nine 24px slots of 12px bars with 2px top corners in the tier's colour on a 1px axis.
// A bar's height is its share of that tier's answers (at most 32px, the whole), so the two tiers read
// on one scale; a bucket with any answer keeps at least a hairline. The edges "1 s", "6 s" and "12 s"
// sit under it. Hidden from screen readers: the tier's line and the tile's table carry its numbers;
// a pointer-only tooltip names a bucket's count.
import { useState } from 'preact/hooks';
import { ChartTooltip } from '../ui/charts/chart-tooltip.tsx';
import { bucketTip, EDGE_LABELS } from './dashboard-text.ts';

const SLOT = 24;
const BAR = 12;
const TALL = 32;
const WIDTH = SLOT * 9;
const AXIS = TALL + 0.5;
const HEIGHT = TALL + 1 + 16;

// A bar with 2px top corners, from the axis up.
function bar(x: number, height: number): string {
  const top = TALL - height;
  const r = Math.min(2, height);
  return `M${x} ${TALL}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + BAR - r}Q${x + BAR} ${top} ${x + BAR} ${top + r}V${TALL}Z`;
}

export function LatencyHistogram({
  counts,
  tier,
}: {
  counts: readonly number[];
  tier: 'device' | 'cloud';
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = counts.reduce((sum, count) => sum + count, 0);
  return (
    <div class="latency-histogram">
      <svg
        class={`latency-svg is-${tier}`}
        width={WIDTH}
        height={HEIGHT}
        aria-hidden="true"
        focusable="false"
        overflow="visible"
      >
        {counts.map((count, bucket) => {
          if (count === 0 || n === 0) return null;
          const height = Math.max(1, Math.round((count / n) * TALL));
          return (
            <path
              key={bucket}
              class="latency-bar"
              d={bar(bucket * SLOT + (SLOT - BAR) / 2, height)}
            />
          );
        })}
        <line class="chart-axis" x1="0" x2={WIDTH} y1={AXIS} y2={AXIS} />
        {EDGE_LABELS.map((edge) => (
          <text
            key={edge.text}
            class="chart-label"
            x={(edge.after + 1) * SLOT}
            y={HEIGHT - 3}
            text-anchor="middle"
          >
            {edge.text}
          </text>
        ))}
        {counts.map((_, bucket) => (
          <rect
            key={`hit-${bucket}`}
            class="latency-hit"
            x={bucket * SLOT}
            y="0"
            width={SLOT}
            height={TALL}
            onPointerEnter={() => setHover(bucket)}
            onPointerLeave={() => setHover((now) => (now === bucket ? null : now))}
          />
        ))}
      </svg>
      {hover !== null && n > 0 && (
        <ChartTooltip
          lines={[{ text: bucketTip(hover, counts[hover] ?? 0, n), key: tier }]}
          left={Math.min(hover * SLOT + SLOT, WIDTH)}
          top={0}
        />
      )}
    </div>
  );
}
