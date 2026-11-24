// The timeline's geometry (04-UI-SPEC §10.3, D-36; 04-DESIGN.md §4), pure: local share and agreement
// over cumulative reviewed tickets. Per local day, each series draws its Wilson 95% band and a step
// line at the day's rate, joined by risers; per hour, a marker at the count of reviewed tickets
// before that hour plus half its own, on the hour ramp (4, 6, 8, 10 px for 1–4, 5–9, 10–19, 20+
// tickets). Day lines and their labels come from the same local days as the day log; labels sit in
// a 24 px band above the plot, so no text ever sits on a band, and a label closer than 48 px to the
// one before it is skipped. timeline.tsx only draws what this returns, and the forest rows'
// whisker shares its marker ramp. Fixture-safe: no Firebase import.
import { type HourPoint, type Ratio, wilson } from '@ratchet/router';
import { formatCount } from '../workspace/format.ts';

export type ChartSurface = 'tab' | 'panel';
export type Series = 'local' | 'agree';

// The hour ramp [UIR]: marker sides by that hour's tickets. It differs from the whisker's n ramp on
// purpose: on the whisker's thresholds almost every hour would draw at 4 px.
export function hourMarkerSide(tickets: number): number {
  if (tickets >= 20) return 10;
  if (tickets >= 10) return 8;
  if (tickets >= 5) return 6;
  return 4;
}

// The whisker's n ramp (03 §10), which the forest rows keep: 4 px below 20, 6 to 99, 8 to 199, 10
// from 200.
export function whiskerMarkerSide(n: number): number {
  if (n >= 200) return 10;
  if (n >= 100) return 8;
  if (n >= 20) return 6;
  return 4;
}

// A diamond whose box is a little wider than the square of the same size, as a forest plot draws its
// pooled estimate: the timeline's agreement markers and the forest's summary rows.
export function diamondPoints(x: number, y: number, side: number): string {
  const half = side * 0.6;
  return `${x},${y - half} ${x + half},${y} ${x},${y + half} ${x - half},${y}`;
}

// Three to six clean ticks from 0 to the total (steps of 1, 2 or 5 × 10^k): the smallest step that
// fits at most six. A total of 1 has the two ticks it can hold.
export function xTicks(total: number): number[] {
  const top = Math.max(1, Math.floor(total));
  let step = 1;
  for (let magnitude = 1; ; magnitude *= 10) {
    const found = [1, 2, 5]
      .map((base) => base * magnitude)
      .find((s) => Math.floor(top / s) + 1 <= 6);
    if (found !== undefined) {
      step = found;
      break;
    }
  }
  const ticks: number[] = [];
  for (let tick = 0; tick <= top; tick += step) ticks.push(tick);
  return ticks;
}

// A local day on the timeline: its ID, its label ("Nov 21"), and its counts.
export type TimelineDay = {
  id: string;
  label: string;
  reviewed: number;
  localShare: Ratio;
  agreement: Ratio;
};

// An hour with reviewed tickets, and the local day it belongs to.
export type TimelineHour = HourPoint & { day: string };

export type TimelineInput = {
  hours: readonly TimelineHour[];
  days: readonly TimelineDay[];
  // The card's content width, px.
  contentWidth: number;
  surface: ChartSurface;
};

export type Box = { left: number; top: number; width: number; height: number };

export type TimelineLayout = {
  width: number;
  height: number;
  plot: Box;
  yTicks: { y: number; label: string | null; baseline: boolean }[];
  xTicks: { x: number; label: string }[];
  dayLines: { x: number }[];
  dayLabels: { x: number; text: string }[];
  bands: { series: Series; x: number; width: number; y: number; height: number }[];
  steps: { series: Series; x1: number; x2: number; y: number }[];
  risers: { series: Series; x: number; y1: number; y2: number }[];
  // Agreement's diamonds first, then local share's squares, so the squares sit on top.
  markers: { series: Series; x: number; y: number; side: number; hour: number }[];
  // The tab's direct labels at each series' last step, with a leader when they had to move apart.
  endLabels: { series: Series; text: string; y: number; labelY: number }[];
  // Each hour's x, for the crosshair's snap.
  hourXs: number[];
};

// §10.3's sizes.
export const LABEL_BAND = 24;
const AXIS_BELOW = 44;
const Y_LABELS = { tab: 40, panel: 32 } as const;
const PLOT_HEIGHT = { tab: 200, panel: 164 } as const;
const END_LABELS = 96;
const END_LABELS_FROM = 600;
const DAY_LABEL_GAP = 48;
const DAY_LABEL_INSET = 4;
const END_LABEL_GAP = 16;
// A 13 px label's width, estimated per character, to keep a day label inside the drawing.
const LABEL_CHAR = 7;
const SERIES_NAMES: Readonly<Record<Series, string>> = { local: 'Local share', agree: 'Agreement' };

const share = (rate: Ratio) => (rate.n === 0 ? 0 : rate.a / rate.n);

export function timelineLayout(input: TimelineInput): TimelineLayout {
  const { surface } = input;
  const yLabels = Y_LABELS[surface];
  const roomForEnd = surface === 'tab' && input.contentWidth - yLabels >= END_LABELS_FROM;
  const plot: Box = {
    left: yLabels,
    top: LABEL_BAND,
    width: Math.max(1, input.contentWidth - yLabels - (roomForEnd ? END_LABELS : 0)),
    height: PLOT_HEIGHT[surface],
  };
  const width = Math.max(1, input.contentWidth);
  const height = LABEL_BAND + plot.height + AXIS_BELOW;
  const days = input.days.filter((day) => day.reviewed > 0);
  const total = Math.max(
    1,
    days.reduce((sum, day) => sum + day.reviewed, 0),
  );
  const sx = (count: number) => plot.left + (count / total) * plot.width;
  const sy = (value: number) => plot.top + (1 - Math.min(1, Math.max(0, value))) * plot.height;

  const yTicks = [0, 25, 50, 75, 100].map((value) => ({
    y: sy(value / 100),
    label: surface === 'tab' || value % 50 === 0 ? `${value}%` : null,
    baseline: value === 0,
  }));
  const xs = xTicks(total).map((value) => ({ x: sx(value), label: formatCount(value) }));

  const bands: TimelineLayout['bands'] = [];
  const steps: TimelineLayout['steps'] = [];
  const risers: TimelineLayout['risers'] = [];
  const dayLines: TimelineLayout['dayLines'] = [];
  const dayLabels: TimelineLayout['dayLabels'] = [];
  let before = 0;
  let lastLabel = Number.NEGATIVE_INFINITY;
  let previous: { local: number; agree: number } | null = null;
  for (const day of days) {
    const x1 = sx(before);
    const x2 = sx(before + day.reviewed);
    const rates = { local: share(day.localShare), agree: share(day.agreement) };
    for (const series of ['agree', 'local'] as const) {
      const rate = series === 'local' ? day.localShare : day.agreement;
      const [lo, hi] = wilson(rate.a, rate.n);
      bands.push({ series, x: x1, width: x2 - x1, y: sy(hi), height: sy(lo) - sy(hi) });
      steps.push({ series, x1, x2, y: sy(rates[series]) });
      if (previous !== null && previous[series] !== rates[series]) {
        risers.push({ series, x: x1, y1: sy(previous[series]), y2: sy(rates[series]) });
      }
    }
    if (previous !== null) dayLines.push({ x: x1 });
    // The label starts 4 px after its line (or the plot's edge), stays inside the drawing, and is
    // skipped when it would sit closer than 48 px to the one before it.
    const estimate = day.label.length * LABEL_CHAR;
    const x = Math.min(x1 + DAY_LABEL_INSET, width - estimate);
    if (x - lastLabel >= DAY_LABEL_GAP) {
      dayLabels.push({ x, text: day.label });
      lastLabel = x;
    }
    previous = rates;
    before += day.reviewed;
  }

  const ordered = [...input.hours].sort((a, b) => a.start - b.start);
  const hourXs = ordered.map((hour) => sx(hour.before + hour.reviewed / 2));
  const markers: TimelineLayout['markers'] = [];
  for (const series of ['agree', 'local'] as const) {
    ordered.forEach((hour, index) => {
      const rate = series === 'local' ? hour.localShare : hour.agreement;
      markers.push({
        series,
        x: hourXs[index] ?? plot.left,
        y: sy(share(rate)),
        side: hourMarkerSide(hour.reviewed),
        hour: index,
      });
    });
  }

  const endLabels: TimelineLayout['endLabels'] = [];
  const last = previous;
  if (roomForEnd && last !== null) {
    const placed = (['local', 'agree'] as const)
      .map((series) => ({ series, y: sy(last[series]) }))
      .sort((a, b) => a.y - b.y);
    const [upper, lower] = placed;
    if (upper !== undefined && lower !== undefined) {
      let upperY = upper.y;
      let lowerY = lower.y;
      const gap = lowerY - upperY;
      if (gap < END_LABEL_GAP) {
        const middle = (upperY + lowerY) / 2;
        upperY = middle - END_LABEL_GAP / 2;
        lowerY = middle + END_LABEL_GAP / 2;
      }
      endLabels.push(
        { series: upper.series, text: SERIES_NAMES[upper.series], y: upper.y, labelY: upperY },
        { series: lower.series, text: SERIES_NAMES[lower.series], y: lower.y, labelY: lowerY },
      );
    }
  }

  return {
    width,
    height,
    plot,
    yTicks,
    xTicks: xs,
    dayLines,
    dayLabels,
    bands,
    steps,
    risers,
    markers,
    endLabels,
    hourXs,
  };
}

// The crosshair's hour: the one whose marker is nearest the pointer by x; -1 with none.
export function nearestHour(hourXs: readonly number[], x: number): number {
  let best = -1;
  let distance = Number.POSITIVE_INFINITY;
  hourXs.forEach((hourX, index) => {
    const away = Math.abs(hourX - x);
    if (away < distance) {
      distance = away;
      best = index;
    }
  });
  return best;
}

// Where a tooltip of this width starts: 12 px right of the pointer, flipped to its left when it
// would run past the container's end (§10.1).
export const TOOLTIP_MAX = 240;
export function tooltipLeft(x: number, containerWidth: number, tip = TOOLTIP_MAX): number {
  const right = x + 12;
  if (right + tip <= containerWidth) return right;
  return Math.max(0, x - 12 - tip);
}
