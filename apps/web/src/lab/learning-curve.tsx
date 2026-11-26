// The learning curve card for the lead arm (05-UI-SPEC §10.2, §11 L4): two small multiples on one
// ticket axis, the label band above them holding the Volt shift and the station where trust reached
// the level needed, a legend and the sentence that is the figure's text. The SVG is `aria-hidden`:
// the visible summary is what a screen reader gets. Lines grow left to right as the arm's tickets
// settle; the terrain (axes, gridlines, the shift, the station's place) is drawn once and stays.
// Pure geometry lives in curve-geometry.ts; this file only draws it. No Firebase.
import type { SeriesPoint } from '@ratchet/router';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  estimateWidth,
  type Frame,
  frameFor,
  type Layout,
  markerTickets,
  pathOf,
  placeBandLabels,
  SHIFT_TICKET,
  segmentsOf,
  shareY,
  stationOf,
  ticketX,
  xTicks,
} from './curve-geometry.ts';
import {
  AXIS_TITLE,
  CURVE_TITLE,
  curveSubline,
  LEAD_ARM,
  legendStationLabel,
  neededText,
  PANEL_TITLES,
  SHIFT_LABEL,
  stationLabel,
  summarySentence,
} from './lab-text.ts';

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
function useLayout(): Layout {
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

// The width of the card's content, kept current: the plot fills it.
function useWidth(): [(element: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = (element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (element === null) return;
    setWidth(Math.floor(element.clientWidth));
    observer.current = new ResizeObserver(() => setWidth(Math.floor(element.clientWidth)));
    observer.current.observe(element);
  };
  return [ref, width];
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

// A line, its markers at tickets 50, 100 … and, on request, the station's square on it.
function Line({
  values,
  frame,
  top,
  height,
  name,
}: {
  values: readonly (number | null)[];
  frame: Frame;
  top: number;
  height: number;
  name: string;
}) {
  const path = pathOf(segmentsOf(values, frame.plotWidth, height));
  const last = values.findLastIndex((value) => value !== null);
  return (
    <g transform={`translate(0 ${top})`} data-series={name}>
      <path
        class="curve-line"
        d={path}
        data-points={values.filter((value) => value !== null).length}
        data-last={last === -1 ? undefined : values[last]}
      />
      {markerTickets(values.length).map((ticket) => {
        const value = values[ticket - 1];
        return value === null || value === undefined ? null : (
          <rect
            key={ticket}
            class="curve-marker"
            x={ticketX(ticket, frame.plotWidth) - 4}
            y={shareY(value, height) - 4}
            width={8}
            height={8}
          />
        );
      })}
    </g>
  );
}

export type LearningCurveProps = {
  // The points drawn so far, and whether the arm has finished.
  series: readonly SeriesPoint[];
  done: boolean;
  // The run's length, so the x axis always spans the whole run.
  total: number;
  // The trust level needed, as a share: the station is where trust first reaches it.
  needed: number;
  // The tickets the arm answered locally, for the sentence.
  local: number;
};

export function LearningCurve({ series, done, total, needed, local }: LearningCurveProps) {
  const layout = useLayout();
  useFontsLoaded();
  const [measure, width] = useWidth();
  const frame = frameFor(layout, width);
  const station = stationOf(series, needed);
  const neededLabel = neededText(needed);
  const stationX = station === null ? null : ticketX(station, frame.plotWidth, total);
  const shiftX = ticketX(SHIFT_TICKET, frame.plotWidth, total);
  const bandLabels = placeBandLabels({
    plotWidth: frame.plotWidth,
    station:
      stationX === null
        ? null
        : { x: stationX, width: labelWidth(stationLabel(neededLabel, station ?? 0)) },
    shift: { x: shiftX, width: labelWidth(SHIFT_LABEL) },
  });
  const last = series.at(-1);
  const summary =
    done && last !== undefined
      ? summarySentence({
          name: LEAD_ARM.name,
          local,
          total,
          needed: neededLabel,
          station,
          last: {
            local: Math.round(last.localShare50 * Math.min(last.index + 1, 50)),
            window: Math.min(last.index + 1, 50),
            agree: last.triageAgree50.agree,
            scored: last.triageAgree50.n,
          },
        })
      : null;
  const bandBottom = frame.topA;
  return (
    <section class="card lab-curve" aria-labelledby="lab-curve-title">
      <h2 id="lab-curve-title" class="card-title">
        {CURVE_TITLE}
      </h2>
      <p class="lab-curve-sub">{curveSubline(LEAD_ARM.run)}</p>
      {summary === null ? (
        <span class="skeleton-line" aria-hidden="true" />
      ) : (
        <p class="lab-curve-summary">{summary}</p>
      )}
      <ul class="lab-curve-legend">
        <li>
          <svg class="curve-key" width="24" height="12" aria-hidden="true" focusable="false">
            <line class="curve-line" x1="0" x2="24" y1="6" y2="6" />
            <rect class="curve-marker" x="8" y="2" width="8" height="8" />
          </svg>
          {LEAD_ARM.name}
        </li>
        <li>
          <svg class="curve-key" width="12" height="12" aria-hidden="true" focusable="false">
            <line class="curve-axis" x1="6" x2="6" y1="0" y2="12" />
          </svg>
          {SHIFT_LABEL}
        </li>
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
            class="curve-svg"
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
              <line
                class="curve-axis"
                data-shift={SHIFT_TICKET}
                x1={shiftX}
                x2={shiftX}
                y1={frame.bandTop}
                y2={frame.topB + frame.heightB}
              />
              {bandLabels.shift !== null && (
                <text
                  class="curve-label"
                  x={bandLabels.shift.x}
                  y={bandBottom - 8}
                  text-anchor={bandLabels.shift.anchor}
                >
                  {SHIFT_LABEL}
                </text>
              )}
              <Line
                values={series.map((point) => point.localShare50)}
                frame={frame}
                top={frame.topA}
                height={frame.heightA}
                name="local-share"
              />
              <Line
                values={series.map((point) => point.triageAgree50.rate)}
                frame={frame}
                top={frame.topB}
                height={frame.heightB}
                name="matched"
              />
              {station !== null && stationX !== null && last !== undefined && (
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
                      frame.topA + shareY(series[station - 1]?.localShare50 ?? 0, frame.heightA) - 4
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
                {AXIS_TITLE}
              </text>
            </g>
          </svg>
        )}
      </div>
    </section>
  );
}
