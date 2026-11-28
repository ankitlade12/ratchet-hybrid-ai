// The learning curve card (05-UI-SPEC §10.2, §11 L4; D-09, D-12): two small multiples on one ticket
// axis, local share above Nano's agreement, with every shown arm drawn in ink and told apart by dash,
// marker and label, never by the device or cloud hue. The label band above them holds the Volt shift
// and the station where the lead arm's trust reached the level needed; a legend sits above panel A
// and, in a wide tab, each finished line carries its name in the end-label gutter. The SVG is
// `aria-hidden`: the visible summary is the figure's text. Lines grow left to right as their tickets
// settle; the terrain (axes, gridlines, the shift, the station's place) is drawn once beneath every
// arm and stays. Pure geometry lives in curve-geometry.ts and every word in lab-text.ts; this file
// only draws them. No Firebase.
import type { SeriesPoint } from '@ratchet/router';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { tooltipLeft } from '../ui/charts/chart-marks.ts';
import { ChartTooltip } from '../ui/charts/chart-tooltip.tsx';
import { TermHelp } from '../workspace/term-help.tsx';
import {
  estimateWidth,
  type Frame,
  frameFor,
  type Layout,
  type MarkerShape,
  markerPoints,
  markerTickets,
  nearestTicket,
  pathOf,
  placeBandLabels,
  placeEndLabels,
  SHIFT_TICKET,
  segmentsOf,
  shareY,
  stationOf,
  ticketX,
  xTicks,
} from './curve-geometry.ts';
import {
  type ArmStyle,
  AXIS_TITLES,
  CURVE_TITLE,
  curveSubline,
  curveTooltip,
  hasShift,
  type LabView,
  legendStationLabel,
  NO_SCORE_NOTE,
  neededText,
  PANEL_TITLES,
  SHIFT_LABEL,
  stationLabel,
  windowOf,
  windowShare,
} from './lab-text.ts';
import { CurveTables } from './table-view.tsx';

const GRIDS = [0.25, 0.5, 0.75, 1];

// The chart's label font: the band labels are placed by their drawn width, so they are measured
// rather than guessed (the guess, estimateWidth, stands in where there is no canvas).
const LABEL_FONT = '13px "Public Sans Variable", system-ui, sans-serif';
const measuring: { context: CanvasRenderingContext2D | null | undefined } = { context: undefined };

function labelWidth(text: string): number {
  if (measuring.context === undefined)
    measuring.context = document.createElement('canvas').getContext('2d');
  const context = measuring.context;
  if (context === null) return estimateWidth(text);
  context.font = LABEL_FONT;
  return Math.ceil(context.measureText(text).width);
}

// Draws again once the page's fonts have loaded, so the labels are measured in the real face.
function useFontsLoaded(): void {
  const [, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    void document.fonts.ready.then(() => live && setLoaded(true));
    return () => {
      live = false;
    };
  }, []);
}

// The tab layout from 900px, the panel's below it (03 §7): the lab follows the viewport.
export function useLayout(): Layout {
  const query = '(min-width: 900px)';
  const [layout, setLayout] = useState<Layout>(() => (matchMedia(query).matches ? 'tab' : 'panel'));
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setLayout(media.matches ? 'tab' : 'panel');
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return layout;
}

// The width of an element's content, kept current: a plot fills it. The ref is one function for the
// chart's life: a new one on every render would be called with null and then the element again,
// building a new observer and reading the width at every redraw, every animation frame of a replay.
export function useWidth(): [(element: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (element === null) return;
    setWidth(Math.floor(element.clientWidth));
    observer.current = new ResizeObserver(() => setWidth(Math.floor(element.clientWidth)));
    observer.current.observe(element);
  }, []);
  return [ref, width];
}

// One arm as the curve draws it.
export type CurveArm = {
  key: string;
  // What the legend, the end labels and the tooltip call it.
  name: string;
  style: ArmStyle;
  // The points drawn so far.
  series: readonly SeriesPoint[];
  // Whether its replay has finished (its end label waits until it has).
  done: boolean;
  // Whether its replay failed: no line, and its legend row says so (E25).
  failed: boolean;
};

const MARKERS: Readonly<Record<ArmStyle, MarkerShape | null>> = {
  lead: 'square',
  prefer: 'triangle',
  cloud: 'diamond',
  reference: null,
};

// One marker of an arm's shape, centred on its point.
export function Marker({ shape, x, y }: { shape: MarkerShape; x: number; y: number }) {
  return shape === 'square' ? (
    <rect class="curve-marker" x={x - 4} y={y - 4} width={8} height={8} />
  ) : (
    <polygon class="curve-marker" points={markerPoints(shape, x, y)} />
  );
}

// The LineKey (§9): a 24 × 12 box with a 24px line in the arm's ink and dash, its marker centred.
export function LineKey({ style }: { style: ArmStyle }) {
  const shape = MARKERS[style];
  return (
    <svg
      class={`curve-key curve-arm is-${style}`}
      width="24"
      height="12"
      aria-hidden="true"
      focusable="false"
    >
      <line class="curve-line" x1="0" x2="24" y1="6" y2="6" />
      {shape !== null && <Marker shape={shape} x={12} y={6} />}
    </svg>
  );
}

// One panel's gridlines and baseline at its own height, with its y labels in the gutter.
function Panel({ frame, top, height }: { frame: Frame; top: number; height: number }) {
  const tab = frame.layout === 'tab';
  const labeled = tab ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1];
  return (
    <g transform={`translate(0 ${top})`}>
      {GRIDS.map((share) => (
        <line
          key={share}
          class="curve-grid"
          x1={0}
          x2={frame.plotWidth}
          y1={shareY(share, height)}
          y2={shareY(share, height)}
        />
      ))}
      <line class="curve-axis" x1={0} x2={frame.plotWidth} y1={height} y2={height} />
      {labeled.map((share) => (
        <text key={share} class="curve-ylabel" x={-4} y={shareY(share, height)} dy="0.32em">
          {Math.round(share * 100)}%
        </text>
      ))}
    </g>
  );
}

// An arm's line in one panel and its markers at tickets 50, 100 … once reached. A value missing from
// a window (nothing scored in it) breaks the line; nothing is interpolated.
function Line({
  values,
  frame,
  top,
  height,
  name,
  shape,
  total,
}: {
  values: readonly (number | null)[];
  frame: Frame;
  top: number;
  height: number;
  name: string;
  shape: MarkerShape | null;
  total: number;
}) {
  const path = pathOf(segmentsOf(values, frame.plotWidth, height, total));
  const last = values.findLastIndex((value) => value !== null);
  return (
    <g transform={`translate(0 ${top})`} data-series={name}>
      <path
        class="curve-line"
        d={path}
        data-points={values.filter((value) => value !== null).length}
        data-last={last === -1 ? undefined : values[last]}
      />
      {shape !== null &&
        markerTickets(values.length).map((ticket) => {
          const value = values[ticket - 1];
          return value === null || value === undefined ? null : (
            <Marker
              key={ticket}
              shape={shape}
              x={ticketX(ticket, frame.plotWidth, total)}
              y={shareY(value, height)}
            />
          );
        })}
    </g>
  );
}

const localValues = (series: readonly SeriesPoint[]) => series.map((point) => point.localShare50);
const agreeValues = (series: readonly SeriesPoint[]) =>
  series.map((point) => point.triageAgree50.rate);

// The end labels of one panel (tab only, at least 600px of plot): each finished arm's name and its
// last value in the gutter beside its line's end, pushed apart, with a leader when moved.
function EndLabels({
  arms,
  frame,
  top,
  height,
  values,
  onEmphasis,
}: {
  arms: readonly CurveArm[];
  frame: Frame;
  top: number;
  height: number;
  values: (arm: CurveArm) => { value: number; text: string } | null;
  onEmphasis(key: string | null): void;
}) {
  const shown = arms.flatMap((arm) => {
    if (!arm.done || arm.failed) return [];
    const last = values(arm);
    return last === null ? [] : [{ arm, y: shareY(last.value, height), text: last.text }];
  });
  const places = placeEndLabels(
    shown.map((item) => ({ key: item.arm.key, y: item.y })),
    height,
  );
  const x = frame.plotWidth + 8;
  return (
    <g transform={`translate(0 ${top})`}>
      {places.map((place) => {
        const item = shown.find((entry) => entry.arm.key === place.key);
        if (item === undefined) return null;
        return (
          <g
            key={place.key}
            class="curve-end-label"
            data-end-label={place.key}
            onPointerEnter={() => onEmphasis(place.key)}
            onPointerLeave={() => onEmphasis(null)}
          >
            {place.leader && (
              <polyline
                class="curve-leader"
                points={`${frame.plotWidth + 2},${item.y} ${x - 3},${place.y}`}
              />
            )}
            <text class="curve-end-name" x={x} y={place.y - 2}>
              {item.arm.name}
            </text>
            <text class="curve-end-value" x={x} y={place.y + 13}>
              {item.text}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export type LearningCurveProps = {
  // The arms shown, in the legend's order; the lead first.
  arms: readonly CurveArm[];
  view: LabView;
  // The run's order, for the sub-line.
  runLabel: string;
  // The run's length, so the x axis always spans the whole run.
  total: number;
  // The trust level needed, as a share: the station is where the lead's trust first reaches it.
  needed: number;
  // The figure's text, or null while the lead arm replays.
  summary: string | null;
  // The arm raised by pointing or focus, if any (§10.1).
  emphasis: string | null;
  onEmphasis(key: string | null): void;
};

export function LearningCurve({
  arms,
  view,
  runLabel,
  total,
  needed,
  summary,
  emphasis,
  onEmphasis,
}: LearningCurveProps) {
  const layout = useLayout();
  useFontsLoaded();
  const [measure, width] = useWidth();
  // The ticket under the pointer, for the crosshair and its tooltip (pointer only, §10.2).
  const [hover, setHover] = useState<number | null>(null);
  const frame = frameFor(layout, width);
  const lead = arms[0];
  const shift = hasShift(view);
  const station = lead === undefined || lead.failed ? null : stationOf(lead.series, needed);
  const neededLabel = neededText(needed);
  const stationX = station === null ? null : ticketX(station, frame.plotWidth, total);
  const shiftX = ticketX(SHIFT_TICKET, frame.plotWidth, total);
  const bandLabels = placeBandLabels({
    plotWidth: frame.plotWidth,
    station:
      stationX === null
        ? null
        : { x: stationX, width: labelWidth(stationLabel(neededLabel, station ?? 0)) },
    shift: shift ? { x: shiftX, width: labelWidth(SHIFT_LABEL) } : null,
  });
  const bandBottom = frame.topA;
  // Drawn beneath the lead: the baselines first, then the lead on top.
  const drawn = [...arms].filter((arm) => !arm.failed).reverse();
  const cloudShown = arms.some((arm) => arm.style === 'cloud');
  const classOf = (arm: CurveArm) =>
    `curve-arm is-${arm.style}${emphasis === arm.key ? ' is-raised' : ''}`;
  const hoverX = hover === null ? null : ticketX(hover, frame.plotWidth, total);
  const plotBottom = frame.topB + frame.heightB;
  return (
    <section class="card lab-curve" aria-labelledby="lab-curve-title">
      <div class="lab-card-head">
        <h2 id="lab-curve-title" class="card-title">
          {CURVE_TITLE}
        </h2>
        <TermHelp term="Learning curve" values={{ needed: neededLabel }} />
      </div>
      <p class="lab-curve-sub">{curveSubline(runLabel)}</p>
      {summary === null ? (
        <span class="skeleton-line lab-curve-summary-skeleton" aria-hidden="true" />
      ) : (
        <p class="lab-curve-summary">{summary}</p>
      )}
      <ul class="lab-curve-legend">
        {arms.map((arm) => (
          <li
            key={arm.key}
            data-legend={arm.key}
            onPointerEnter={() => onEmphasis(arm.key)}
            onPointerLeave={() => onEmphasis(null)}
          >
            <LineKey style={arm.style} />
            {arm.failed ? `${arm.name} · not replayed` : arm.name}
          </li>
        ))}
        {shift && (
          <li>
            <svg class="curve-key" width="12" height="12" aria-hidden="true" focusable="false">
              <line class="curve-axis" x1="6" x2="6" y1="0" y2="12" />
            </svg>
            {SHIFT_LABEL}
            <TermHelp term="From ticket 201" />
          </li>
        )}
        <li>
          <svg class="curve-key" width="12" height="12" aria-hidden="true" focusable="false">
            <rect class="curve-station" x="2.5" y="2.5" width="8" height="8" />
          </svg>
          {legendStationLabel(neededLabel)}
        </li>
      </ul>
      <div class="lab-curve-plot" ref={measure} style={{ minHeight: `${frame.height}px` }}>
        {width > 0 && (
          <svg
            class={`curve-svg${emphasis === null ? '' : ' has-emphasis'}`}
            width={width}
            height={frame.height}
            viewBox={`0 0 ${width} ${frame.height}`}
            aria-hidden="true"
            focusable="false"
          >
            <text class="curve-title" x={0} y={14}>
              {PANEL_TITLES.local}
            </text>
            <text class="curve-title" x={0} y={frame.topB - 12}>
              {PANEL_TITLES.agree}
            </text>
            <g transform={`translate(${frame.yGutter} 0)`}>
              <Panel frame={frame} top={frame.topA} height={frame.heightA} />
              <Panel frame={frame} top={frame.topB} height={frame.heightB} />
              {shift && (
                <line
                  class="curve-axis"
                  data-shift={SHIFT_TICKET}
                  x1={shiftX}
                  x2={shiftX}
                  y1={frame.bandTop}
                  y2={frame.topB + frame.heightB}
                />
              )}
              {shift && bandLabels.shift !== null && (
                <text
                  class="curve-label"
                  x={bandLabels.shift.x}
                  y={bandBottom - 8}
                  text-anchor={bandLabels.shift.anchor}
                >
                  {SHIFT_LABEL}
                </text>
              )}
              {drawn.map((arm) => (
                <g key={arm.key} class={classOf(arm)} data-curve-arm={arm.key}>
                  <Line
                    values={localValues(arm.series)}
                    frame={frame}
                    top={frame.topA}
                    height={frame.heightA}
                    name="local-share"
                    shape={MARKERS[arm.style]}
                    total={total}
                  />
                  <Line
                    values={agreeValues(arm.series)}
                    frame={frame}
                    top={frame.topB}
                    height={frame.heightB}
                    name="matched"
                    shape={MARKERS[arm.style]}
                    total={total}
                  />
                </g>
              ))}
              {station !== null && stationX !== null && lead !== undefined && (
                <>
                  <line
                    class="curve-station-tick"
                    x1={stationX}
                    x2={stationX}
                    y1={bandBottom - 8}
                    y2={bandBottom}
                  />
                  <rect
                    class="curve-station"
                    data-station={station}
                    x={stationX - 4}
                    y={
                      frame.topA +
                      shareY(lead.series[station - 1]?.localShare50 ?? 0, frame.heightA) -
                      4
                    }
                    width={8}
                    height={8}
                  />
                  {bandLabels.station !== null && (
                    <text
                      class="curve-label"
                      x={bandLabels.station.x}
                      y={bandBottom - 8}
                      text-anchor={bandLabels.station.anchor}
                    >
                      {stationLabel(neededLabel, station)}
                    </text>
                  )}
                </>
              )}
              {frame.endLabels && (
                <>
                  <EndLabels
                    arms={arms}
                    frame={frame}
                    top={frame.topA}
                    height={frame.heightA}
                    onEmphasis={onEmphasis}
                    values={(arm) => {
                      const last = arm.series.at(-1);
                      if (last === undefined) return null;
                      const window = windowOf(last);
                      return { value: last.localShare50, text: windowShare(window.k, window.n) };
                    }}
                  />
                  <EndLabels
                    arms={arms}
                    frame={frame}
                    top={frame.topB}
                    height={frame.heightB}
                    onEmphasis={onEmphasis}
                    values={(arm) => {
                      const last = arm.series.at(-1);
                      if (last === undefined || last.triageAgree50.rate === null) return null;
                      const { agree, n } = last.triageAgree50;
                      return { value: last.triageAgree50.rate, text: windowShare(agree, n) };
                    }}
                  />
                </>
              )}
              {xTicks(layout).map((ticket) => (
                <text
                  key={ticket}
                  class="curve-xlabel"
                  x={ticketX(ticket, frame.plotWidth, total)}
                  y={frame.topB + frame.heightB + 16}
                  text-anchor={ticket === 1 ? 'start' : ticket === total ? 'end' : 'middle'}
                >
                  {ticket}
                </text>
              ))}
              <text class="curve-xtitle" x={0} y={frame.topB + frame.heightB + 32}>
                {AXIS_TITLES[view]}
              </text>
              {hoverX !== null && (
                <line
                  class="curve-crosshair"
                  x1={hoverX}
                  x2={hoverX}
                  y1={frame.topA}
                  y2={plotBottom}
                />
              )}
              {/* Both panels are the pointer's target; it snaps to the nearest ticket by x. */}
              <rect
                class="curve-hit"
                x={0}
                y={frame.topA}
                width={Math.max(0, frame.plotWidth)}
                height={plotBottom - frame.topA}
                onPointerMove={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  setHover(nearestTicket(event.clientX - box.left, frame.plotWidth, total));
                }}
                onPointerLeave={() => setHover(null)}
              />
            </g>
          </svg>
        )}
        {hover !== null && hoverX !== null && (
          <ChartTooltip
            lines={curveTooltip({
              ticket: hover,
              arms: arms
                .filter((arm) => !arm.failed)
                .map((arm) => ({ name: arm.name, point: arm.series[hover - 1] })),
              station,
              needed: neededLabel,
              shift,
            })}
            left={tooltipLeft(frame.yGutter + hoverX, width)}
            top={frame.topA}
          />
        )}
      </div>
      {cloudShown && <p class="lab-curve-note">{NO_SCORE_NOTE}</p>}
      <CurveTables
        arms={arms
          .filter((arm) => !arm.failed)
          .map((arm) => ({
            key: arm.key,
            name: arm.name,
            series: arm.series,
            asksNano: arm.style !== 'cloud',
          }))}
        total={total}
      />
    </section>
  );
}
