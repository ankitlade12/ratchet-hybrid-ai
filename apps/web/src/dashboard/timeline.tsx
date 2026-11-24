// D4, the timeline card (04-UI-SPEC §11 D4, §10.1, §10.3; D-36): local share and agreement over the
// range's cumulative reviewed tickets, in inline SVG on the chart tokens (D-37: no chart package).
// Per day, each series' Wilson band and step line; per hour, its marker on the hour ramp; day lines
// with their labels in the band above the plot; the legend above; direct end labels in a wide tab.
// The SVG is hidden from screen readers: the summary sentence and "Show as table" carry its content.
// The pointer's crosshair snaps to the nearest hour and its tooltip is pointer-only. Every position
// comes from timeline-geometry.ts and every word from dashboard-text.ts; this only draws.
import type { Ratio } from '@ratchet/router';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatCount } from '../workspace/format.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import { ChartTooltip } from './chart-tooltip.tsx';
import {
  HIDE_TABLE,
  HOURS_CAPTION,
  HOURS_COLUMNS,
  hourTooltip,
  LEGEND_AGREE,
  LEGEND_BAND,
  LEGEND_LOCAL,
  LEGEND_SIZE,
  rateText,
  SHARES_HELP,
  SHOW_MORE,
  SHOW_TABLE,
  TABLE_PAGE,
  TIMELINE_TITLE,
  X_AXIS_TITLE,
} from './dashboard-text.ts';
import {
  type ChartSurface,
  LABEL_BAND,
  nearestHour,
  type TimelineDay,
  type TimelineHour,
  type TimelineLayout,
  timelineLayout,
  tooltipLeft,
} from './timeline-geometry.ts';

// A 1px rule drawn on the pixel grid.
const crisp = (value: number) => Math.round(value) + 0.5;

// The chart's layout follows the viewport, as the page's does (§7.3): the tab's from 900px, the
// panel's below it, whichever surface the page was opened in.
const WIDE = '(min-width: 900px)';
export function useChartSurface(): ChartSurface {
  const [wide, setWide] = useState(
    () => typeof matchMedia === 'function' && matchMedia(WIDE).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const query = matchMedia(WIDE);
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return wide ? 'tab' : 'panel';
}

// A rate as whole units ("63%", "(10 of 16)"), so a narrow cell breaks only between them.
export function Units({ text, cut }: { text: string; cut: string }) {
  const at = text.indexOf(cut);
  if (at <= 0) return <>{text}</>;
  return (
    <>
      <span class="keep-whole">{text.slice(0, at)}</span>
      {cut.startsWith(' ') ? ' ' : ''}
      <span class="keep-whole">{text.slice(at + (cut.startsWith(' ') ? 1 : 0))}</span>
    </>
  );
}
const PLOT_HEIGHTS: Readonly<Record<ChartSurface, number>> = { tab: 200, panel: 164 };
const BELOW = 44;

function Chevron() {
  return (
    <svg class="chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.75 4.5 6 7.75 9.25 4.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    </svg>
  );
}

// "Show as table" (§10.1): a text button with its chevron that opens a real table below the chart.
export function TableToggle({
  open,
  controls,
  onToggle,
}: {
  open: boolean;
  controls: string;
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      class="text-button chart-table-toggle"
      aria-expanded={open ? 'true' : 'false'}
      aria-controls={controls}
      onClick={onToggle}
    >
      {open ? HIDE_TABLE : SHOW_TABLE}
      <Chevron />
    </button>
  );
}

// The legend's marker keys, drawn as the plot draws them.
function SquareKey() {
  return (
    <svg class="legend-key" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <rect class="timeline-marker is-local" x="2" y="2" width="6" height="6" />
    </svg>
  );
}

function DiamondKey() {
  return (
    <svg class="legend-key" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <polygon class="timeline-marker is-agree" points="5,1 9,5 5,9 1,5" />
    </svg>
  );
}

function BandKey() {
  return <span class="legend-band" aria-hidden="true" />;
}

function Legend() {
  return (
    <ul class="chart-legend">
      <li>
        <SquareKey />
        {LEGEND_LOCAL}
      </li>
      <li>
        <DiamondKey />
        {LEGEND_AGREE}
      </li>
      <li>
        <BandKey />
        {LEGEND_BAND}
      </li>
      <li class="chart-legend-size">{LEGEND_SIZE}</li>
    </ul>
  );
}

// A diamond whose box is a little wider than the square of the same n, as a forest plot's pooled
// estimate is drawn.
function diamond(x: number, y: number, side: number): string {
  const half = side * 0.6;
  return `${x},${y - half} ${x + half},${y} ${x},${y + half} ${x - half},${y}`;
}

function Plot({
  layout,
  hover,
  onHover,
}: {
  layout: TimelineLayout;
  hover: number | null;
  onHover(index: number | null): void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const { plot } = layout;
  const right = plot.left + plot.width;
  const bottom = plot.top + plot.height;
  const hoverX = hover === null ? null : layout.hourXs[hover];
  return (
    <svg
      ref={svg}
      class="timeline-svg"
      width={layout.width}
      height={layout.height}
      aria-hidden="true"
      focusable="false"
      overflow="visible"
    >
      {layout.yTicks.map((tick) => (
        <line
          key={`grid-${tick.y}`}
          class={tick.baseline ? 'chart-axis' : 'chart-grid'}
          x1={plot.left}
          x2={right}
          y1={crisp(tick.y)}
          y2={crisp(tick.y)}
        />
      ))}
      {layout.yTicks.map(
        (tick) =>
          tick.label !== null && (
            <text
              key={`y-${tick.y}`}
              class="chart-label"
              x={plot.left - 8}
              y={tick.y + 4}
              text-anchor="end"
            >
              {tick.label}
            </text>
          ),
      )}
      {layout.bands.map((band) => (
        <rect
          key={`band-${band.series}-${band.x}`}
          class={`timeline-band is-${band.series}`}
          x={band.x}
          y={band.y}
          width={Math.max(0, band.width)}
          height={Math.max(0, band.height)}
        />
      ))}
      {layout.dayLines.map((line) => (
        <line
          key={`day-${line.x}`}
          class="chart-grid"
          x1={crisp(line.x)}
          x2={crisp(line.x)}
          y1={0}
          y2={bottom}
        />
      ))}
      {layout.risers.map((riser) => (
        <line
          key={`riser-${riser.series}-${riser.x}`}
          class={`timeline-riser is-${riser.series}`}
          x1={crisp(riser.x)}
          x2={crisp(riser.x)}
          y1={riser.y1}
          y2={riser.y2}
        />
      ))}
      {layout.steps.map((step) => (
        <line
          key={`step-${step.series}-${step.x1}`}
          class={`timeline-step is-${step.series}`}
          x1={step.x1}
          x2={step.x2}
          y1={Math.round(step.y)}
          y2={Math.round(step.y)}
        />
      ))}
      {layout.markers.map((marker) =>
        marker.series === 'agree' ? (
          <polygon
            key={`m-agree-${marker.hour}`}
            class="timeline-marker is-agree"
            points={diamond(marker.x, marker.y, marker.side)}
          />
        ) : (
          <rect
            key={`m-local-${marker.hour}`}
            class="timeline-marker is-local"
            x={marker.x - marker.side / 2}
            y={marker.y - marker.side / 2}
            width={marker.side}
            height={marker.side}
          />
        ),
      )}
      {layout.dayLabels.map((label) => (
        <text key={`label-${label.text}`} class="chart-label" x={label.x} y={LABEL_BAND - 8}>
          {label.text}
        </text>
      ))}
      {layout.xTicks.map((tick) => (
        <text
          key={`x-${tick.label}`}
          class="chart-label"
          x={tick.x}
          y={bottom + 16}
          text-anchor="middle"
        >
          {tick.label}
        </text>
      ))}
      <text class="chart-label" x={plot.left + plot.width / 2} y={bottom + 36} text-anchor="middle">
        {X_AXIS_TITLE}
      </text>
      {layout.endLabels.map((label) => (
        <g key={`end-${label.series}`}>
          {Math.abs(label.labelY - label.y) > 0.5 && (
            <line
              class="chart-leader"
              x1={right + 2}
              y1={label.y}
              x2={right + 8}
              y2={label.labelY}
            />
          )}
          <text class="chart-end-label" x={right + 10} y={label.labelY + 4}>
            {label.text}
          </text>
        </g>
      ))}
      {hoverX !== null && hoverX !== undefined && (
        <line
          class="chart-crosshair"
          x1={crisp(hoverX)}
          x2={crisp(hoverX)}
          y1={plot.top}
          y2={bottom}
        />
      )}
      {/* The whole plot is the pointer's target; it snaps to the nearest hour by x. */}
      <rect
        class="timeline-hit"
        x={plot.left}
        y={plot.top}
        width={plot.width}
        height={plot.height}
        onPointerMove={(event) => {
          const box = svg.current?.getBoundingClientRect();
          if (box === undefined) return;
          const index = nearestHour(layout.hourXs, event.clientX - box.left);
          onHover(index === -1 ? null : index);
        }}
        onPointerLeave={() => onHover(null)}
      />
    </svg>
  );
}

export type TimelineProps = {
  // The range's days with reviewed tickets, oldest first.
  days: readonly TimelineDay[];
  hours: readonly TimelineHour[];
  // D4's summary sentence, the chart's text alternative.
  summary: string;
  // "Sat, Nov 21 · 2–3 PM".
  hourName(key: string): string;
};

export function Timeline({ days, hours, summary, hourName }: TimelineProps) {
  const surface = useChartSurface();
  const titleId = useId();
  const tableId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const [shown, setShown] = useState(TABLE_PAGE);

  // The plot follows its card's width.
  useLayoutEffect(() => {
    const element = frame.current;
    if (element === null) return;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A live update can take the hovered hour away.
  useEffect(() => {
    if (hover !== null && hover >= hours.length) setHover(null);
  }, [hover, hours.length]);

  const layout = width > 0 ? timelineLayout({ hours, days, contentWidth: width, surface }) : null;
  const ordered = [...hours].sort((a, b) => a.start - b.start);
  const hovered = hover === null ? undefined : ordered[hover];
  const dayOfHovered =
    hovered === undefined ? undefined : days.find((day) => day.id === hovered.day);
  const tip =
    hovered === undefined || dayOfHovered === undefined
      ? null
      : hourTooltip(hourName(hovered.key), hovered, dayOfHovered);
  const newestFirst = [...ordered].reverse();
  const height = LABEL_BAND + PLOT_HEIGHTS[surface] + BELOW;

  return (
    <section class="card timeline" aria-labelledby={titleId}>
      <div class="card-title-row">
        <h2 id={titleId} class="card-title">
          {TIMELINE_TITLE}
        </h2>
        <TermHelp entry={SHARES_HELP} />
      </div>
      <p class="timeline-summary">{summary}</p>
      <Legend />
      <div class="timeline-frame" ref={frame} style={{ height: `${height}px` }}>
        {layout !== null && <Plot layout={layout} hover={hover} onHover={setHover} />}
        {layout !== null && tip !== null && hover !== null && (
          <ChartTooltip
            left={tooltipLeft(layout.hourXs[hover] ?? 0, layout.width)}
            top={layout.plot.top + 8}
            lines={[
              { text: tip.head, head: true },
              { text: tip.local, key: 'local' },
              { text: tip.agreement, key: 'agree' },
              { text: tip.day, secondary: true },
            ]}
          />
        )}
      </div>
      <TableToggle
        open={tableOpen}
        controls={tableId}
        onToggle={() => setTableOpen((open) => !open)}
      />
      {tableOpen && (
        <div id={tableId} class="chart-table-wrap">
          <table class="chart-table">
            <caption>{HOURS_CAPTION}</caption>
            <thead>
              <tr>
                {HOURS_COLUMNS.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {newestFirst.slice(0, shown).map((hour) => (
                <tr key={hour.key}>
                  <th scope="row">
                    <Units text={hourName(hour.key)} cut=" · " />
                  </th>
                  <td>{formatCount(hour.reviewed)}</td>
                  <td>
                    <Units text={cell(hour.localShare)} cut=" (" />
                  </td>
                  <td>
                    <Units text={cell(hour.agreement)} cut=" (" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {newestFirst.length > shown && (
            <button
              type="button"
              class="text-button"
              onClick={() => setShown((count) => count + TABLE_PAGE)}
            >
              {SHOW_MORE}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function cell(rate: Ratio): string {
  return rateText(rate.a, rate.n);
}

// D9's loading timeline: the card's title, a 13px line where the summary goes, and a still block of
// the chart's height, with no animated lines.
export function TimelineSkeleton() {
  const surface = useChartSurface();
  return (
    <section class="card timeline" aria-label={TIMELINE_TITLE} aria-busy="true">
      <h2 class="card-title">{TIMELINE_TITLE}</h2>
      <span class="skeleton-line" aria-hidden="true" />
      <div
        class="timeline-skeleton"
        aria-hidden="true"
        style={{ height: `${LABEL_BAND + PLOT_HEIGHTS[surface] + BELOW}px` }}
      />
    </section>
  );
}
