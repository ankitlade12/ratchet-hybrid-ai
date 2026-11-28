// The learning curve's geometry (05-UI-SPEC §10.2): the frame, the scales and ticks, the shift, the
// station and the band labels, all pure so they are tested in Node. The TSX only draws what these
// return. Ticket numbers count from 1, as a reader counts them; the report's indices count from 0.
export type Layout = 'tab' | 'panel';

// The tab's and the panel's plot sizes (§3, §10.2). A plot is the area inside the y gutter.
const TITLE_ROW = 20;
const BAND = 24;
const PANEL_GAP = 16;
const AXIS_BAND = 36;
const END_GUTTER = 120;
// The tab shows end labels when the plot keeps at least this much beside the end-label gutter.
const END_LABEL_MIN_PLOT = 600;

export type Frame = {
  layout: Layout;
  yGutter: number;
  // Whether the end-label gutter exists: the tab's plot is at least 600px wide beside it.
  endLabels: boolean;
  plotWidth: number;
  heightA: number;
  heightB: number;
  // The label band's top, the top of each panel, and the whole figure's height, from the top of the
  // first title row.
  bandTop: number;
  topA: number;
  topB: number;
  height: number;
};

// The frame for a card whose content is `contentWidth` wide.
export function frameFor(layout: Layout, contentWidth: number): Frame {
  const yGutter = layout === 'tab' ? 40 : 32;
  const room = contentWidth - yGutter;
  const endLabels = layout === 'tab' && room - END_GUTTER >= END_LABEL_MIN_PLOT;
  const [heightA, heightB] = layout === 'tab' ? [152, 104] : [120, 88];
  const topA = TITLE_ROW + BAND;
  const topB = topA + heightA + PANEL_GAP + TITLE_ROW;
  return {
    layout,
    yGutter,
    endLabels,
    plotWidth: endLabels ? room - END_GUTTER : room,
    heightA,
    heightB,
    bandTop: TITLE_ROW,
    topA,
    topB,
    height: topB + heightB + AXIS_BAND,
  };
}

// The run's length: both the arrival order and its repeats are 300 tickets.
export const TICKETS = 300;

// Ticket 1 at the left edge, the last ticket at the right: x(i) = (i − 1) / (count − 1) × width.
export function ticketX(ticket: number, plotWidth: number, count = TICKETS): number {
  return ((ticket - 1) / (count - 1)) * plotWidth;
}

// A share from 0 to 1, up from the baseline: y = 0 at the top of a panel, `height` at 0%.
export function shareY(share: number, height: number): number {
  return (1 - share) * height;
}

// Where the x axis is labeled: every 50 tickets in the tab, every 100 in the panel.
export function xTicks(layout: Layout): number[] {
  return layout === 'tab' ? [1, 50, 100, 150, 200, 250, 300] : [1, 100, 200, 300];
}

// A marker at tickets 50, 100 … once the line has reached them.
export function markerTickets(reached: number): number[] {
  return [50, 100, 150, 200, 250, 300].filter((ticket) => ticket <= reached);
}

// The Volt line arrives from ticket 201, so the shift sits between tickets 200 and 201.
export const SHIFT_TICKET = 200.5;

// The station: the first ticket whose trust bound reaches the level needed, or null when trust
// never does (Ratchet on the arrival order: ticket 128).
export function stationOf(
  points: readonly { triageBound: number | null }[],
  needed: number,
): number | null {
  const index = points.findIndex(
    (point) => point.triageBound !== null && point.triageBound >= needed,
  );
  return index === -1 ? null : index + 1;
}

export type LabelPlacement = { x: number; anchor: 'start' | 'end' };
type Box = { left: number; right: number };

const LABEL_OFFSET = 4;
// A label closer than this to another is skipped (the station's is kept before the shift's).
const LABEL_CLEARANCE = 48;

const boxOf = (placement: LabelPlacement, width: number): Box =>
  placement.anchor === 'start'
    ? { left: placement.x, right: placement.x + width }
    : { left: placement.x - width, right: placement.x };

const inside = (box: Box, plotWidth: number): boolean => box.left >= 0 && box.right <= plotWidth;

// Where the label band's two labels go, or null for one that is skipped. The station's label ends 4px
// left of its tick when the shift is to its right and starts 4px right of it otherwise; the shift's
// starts 4px right of its line, or ends 4px left of it when it would cross the plot's right edge. A
// label that would cross an edge, or sits closer than 48px to another, is skipped, the station's
// before the shift's (in the panel the station's is usually skipped: the summary, the tooltip and the
// table carry it, and its square always draws).
export function placeBandLabels(input: {
  plotWidth: number;
  station: { x: number; width: number } | null;
  shift: { x: number; width: number } | null;
}): { station: LabelPlacement | null; shift: LabelPlacement | null } {
  const { plotWidth, station, shift } = input;
  let stationAt: LabelPlacement | null = null;
  if (station !== null) {
    const toTheLeft = shift !== null && shift.x > station.x;
    const placement: LabelPlacement = toTheLeft
      ? { x: station.x - LABEL_OFFSET, anchor: 'end' }
      : { x: station.x + LABEL_OFFSET, anchor: 'start' };
    if (inside(boxOf(placement, station.width), plotWidth)) stationAt = placement;
  }
  let shiftAt: LabelPlacement | null = null;
  if (shift !== null) {
    let placement: LabelPlacement = { x: shift.x + LABEL_OFFSET, anchor: 'start' };
    if (boxOf(placement, shift.width).right > plotWidth)
      placement = { x: shift.x - LABEL_OFFSET, anchor: 'end' };
    const box = boxOf(placement, shift.width);
    const other = stationAt === null || station === null ? null : boxOf(stationAt, station.width);
    const gap =
      other === null
        ? Number.POSITIVE_INFINITY
        : Math.max(box.left - other.right, other.left - box.right);
    if (inside(box, plotWidth) && gap >= LABEL_CLEARANCE) shiftAt = placement;
  }
  return { station: stationAt, shift: shiftAt };
}

export type Pt = { x: number; y: number };

const round2 = (value: number): number => Math.round(value * 100) / 100;

// A line's points as runs of consecutive values: a missing value (no outcome scored in its 50
// tickets) breaks the line, and nothing is interpolated. The value at index i belongs to ticket
// i + 1 of `count`.
export function segmentsOf(
  values: readonly (number | null)[],
  plotWidth: number,
  height: number,
  count = TICKETS,
): Pt[][] {
  const segments: Pt[][] = [];
  let run: Pt[] | null = null;
  values.forEach((value, index) => {
    if (value === null) {
      run = null;
      return;
    }
    const point = {
      x: round2(ticketX(index + 1, plotWidth, count)),
      y: round2(shareY(value, height)),
    };
    if (run === null) {
      run = [point];
      segments.push(run);
    } else run.push(point);
  });
  return segments;
}

// An SVG path of those runs. A lone point is a zero-length stroke, which a round cap draws as a dot.
export function pathOf(segments: readonly Pt[][]): string {
  return segments
    .map((run) =>
      run.length === 1
        ? `M${run[0]?.x} ${run[0]?.y}h0`
        : run.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x} ${point.y}`).join(''),
    )
    .join('');
}

// What a label's text takes, for placement only (the text itself is drawn by the browser).
export function estimateWidth(text: string): number {
  return Math.round(text.length * 7);
}

// ---- Several arms on one plot (§10.2's series encoding) ----

// A marker's shape: Ratchet's square, Prefer on device's triangle (point up) and Always cloud's
// diamond, each in an 8px box centred on its point. The reference line has none.
export type MarkerShape = 'square' | 'triangle' | 'diamond';

const HALF = 4;

// A triangle's or a diamond's points in its 8px box (a square is drawn as a rect).
export function markerPoints(shape: Exclude<MarkerShape, 'square'>, x: number, y: number): string {
  const p = (dx: number, dy: number) => `${round2(x + dx)},${round2(y + dy)}`;
  return shape === 'triangle'
    ? [p(0, -HALF), p(HALF, HALF), p(-HALF, HALF)].join(' ')
    : [p(0, -HALF), p(HALF, 0), p(0, HALF), p(-HALF, 0)].join(' ');
}

// An end label's two lines (the name, then the value) take this much height in the gutter.
export const END_LABEL_BLOCK = 32;
// Labels whose lines end closer than this get leaders to their lines (04 §10.3).
const LEADER_WITHIN = 16;

export type EndLabelPlace = { key: string; y: number; leader: boolean };

// Where each end label goes in the gutter: centred on its line's last point, then pushed apart until
// no two overlap and kept inside the panel's height. A label that had to move off its line's end, or
// whose line ends within 16px of another's, is joined to its line by a 1px leader.
export function placeEndLabels(
  items: readonly { key: string; y: number }[],
  height: number,
  block = END_LABEL_BLOCK,
): EndLabelPlace[] {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  const places = sorted.map((item) => Math.min(Math.max(item.y, 0), height));
  for (let i = 1; i < places.length; i += 1)
    places[i] = Math.max(places[i] ?? 0, (places[i - 1] ?? 0) + block);
  const last = places.length - 1;
  if (last >= 0 && (places[last] ?? 0) > height) {
    places[last] = height;
    for (let i = last - 1; i >= 0; i -= 1)
      places[i] = Math.min(places[i] ?? 0, (places[i + 1] ?? 0) - block);
  }
  return sorted.map((item, index) => {
    const y = places[index] ?? item.y;
    const crowded = sorted.some(
      (other) => other !== item && Math.abs(other.y - item.y) < LEADER_WITHIN,
    );
    return { key: item.key, y: round2(y), leader: crowded || Math.abs(y - item.y) > 1 };
  });
}

// The ticket nearest a pointer at x across the plot, from 1 to `count` (the crosshair's snap).
export function nearestTicket(x: number, plotWidth: number, count = TICKETS): number {
  if (plotWidth <= 0) return 1;
  const ticket = Math.round((x / plotWidth) * (count - 1)) + 1;
  return Math.min(Math.max(ticket, 1), count);
}
