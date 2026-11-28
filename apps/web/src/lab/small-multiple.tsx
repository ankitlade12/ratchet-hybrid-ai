// A small multiple (05-UI-SPEC §10.3): one of the other five policies' local share over the run, in
// its compact sheet's R0b row, against Ratchet in arrival order as a thin reference line, so eight
// policies never draw as eight lines on one plot. The policy's line is graphite with a square at its
// last point; the baseline, one 50% gridline and the Volt shift are the terrain. The SVG is
// `aria-hidden`: the caption under it, the sheet's rows and "Show the other 5 as a table" carry the
// same figures. A pointer-only crosshair reads one ticket. No Firebase.
import type { SeriesPoint } from '@ratchet/router';
import { useState } from 'preact/hooks';
import { ChartTooltip } from '../dashboard/chart-tooltip.tsx';
import { tooltipLeft } from '../dashboard/timeline-geometry.ts';
import {
  nearestTicket,
  pathOf,
  SHIFT_TICKET,
  segmentsOf,
  shareY,
  ticketX,
} from './curve-geometry.ts';
import { multipleCaption, multipleTip, windowOf } from './lab-text.ts';
import { useLayout, useWidth } from './learning-curve.tsx';

const GUTTER = 32;
const AXIS = 18;

export type SmallMultipleProps = {
  name: string;
  // The policy's points drawn so far, and Ratchet's in arrival order, for reference.
  series: readonly SeriesPoint[];
  reference: readonly SeriesPoint[];
  shift: boolean;
  total: number;
  // Whether both replays have finished: the caption waits for them.
  done: boolean;
};

export function SmallMultiple({ name, series, reference, shift, total, done }: SmallMultipleProps) {
  const layout = useLayout();
  const [measure, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const height = layout === 'tab' ? 72 : 80;
  const plotWidth = Math.max(0, width - GUTTER);
  const line = (points: readonly SeriesPoint[]) =>
    pathOf(
      segmentsOf(
        points.map((point) => point.localShare50),
        plotWidth,
        height,
        total,
      ),
    );
  const last = series.at(-1);
  const referenceLast = reference.at(-1);
  const hoverX = hover === null ? null : ticketX(hover, plotWidth, total);
  return (
    <div class="small-multiple">
      <div class="small-multiple-plot" ref={measure} style={{ minHeight: `${height + AXIS}px` }}>
        {width > 0 && (
          <svg
            class="small-multiple-svg"
            width={width}
            height={height + AXIS}
            aria-hidden="true"
            focusable="false"
          >
            <text class="curve-ylabel" x={GUTTER - 4} y={0} dy="0.71em">
              100%
            </text>
            <text class="curve-ylabel" x={GUTTER - 4} y={height}>
              0%
            </text>
            <g transform={`translate(${GUTTER} 0)`}>
              <line
                class="curve-grid"
                x1={0}
                x2={plotWidth}
                y1={shareY(0.5, height)}
                y2={shareY(0.5, height)}
              />
              <line class="curve-axis" x1={0} x2={plotWidth} y1={height} y2={height} />
              {shift && (
                <line
                  class="curve-axis"
                  x1={ticketX(SHIFT_TICKET, plotWidth, total)}
                  x2={ticketX(SHIFT_TICKET, plotWidth, total)}
                  y1={0}
                  y2={height}
                />
              )}
              <g class="curve-arm is-reference" data-series="reference">
                <path class="curve-line" d={line(reference)} />
              </g>
              <g class="curve-arm is-lead" data-series="local-share">
                <path class="curve-line" d={line(series)} data-points={series.length} />
                {last !== undefined && (
                  <rect
                    class="curve-marker"
                    x={ticketX(last.index + 1, plotWidth, total) - 4}
                    y={shareY(last.localShare50, height) - 4}
                    width={8}
                    height={8}
                  />
                )}
              </g>
              {hoverX !== null && (
                <line class="curve-crosshair" x1={hoverX} x2={hoverX} y1={0} y2={height} />
              )}
              <text class="curve-xlabel" x={0} y={height + 14} text-anchor="start">
                1
              </text>
              <text class="curve-xlabel" x={plotWidth} y={height + 14} text-anchor="end">
                {total}
              </text>
              <rect
                class="curve-hit"
                x={0}
                y={0}
                width={plotWidth}
                height={height}
                onPointerMove={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  setHover(nearestTicket(event.clientX - box.left, plotWidth, total));
                }}
                onPointerLeave={() => setHover(null)}
              />
            </g>
          </svg>
        )}
        {hover !== null && hoverX !== null && (
          <ChartTooltip
            lines={[{ text: multipleTip(hover, name, series[hover - 1], reference[hover - 1]) }]}
            left={tooltipLeft(GUTTER + hoverX, width)}
            top={height + AXIS}
          />
        )}
      </div>
      {done && last !== undefined && referenceLast !== undefined ? (
        <p class="small-multiple-caption">
          {multipleCaption(name, windowOf(last), windowOf(referenceLast))}
        </p>
      ) : (
        <span class="skeleton-line" aria-hidden="true" />
      )}
    </div>
  );
}
