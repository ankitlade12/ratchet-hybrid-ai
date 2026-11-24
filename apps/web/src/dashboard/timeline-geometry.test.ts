import { describe, expect, test } from 'vitest';
import {
  diamondPoints,
  hourMarkerSide,
  LABEL_BAND,
  nearestHour,
  type TimelineDay,
  type TimelineHour,
  timelineLayout,
  tooltipLeft,
  whiskerMarkerSide,
  xTicks,
} from './timeline-geometry.ts';

// The timeline's geometry (04-UI-SPEC §10.3): markers at the cumulative count before the hour plus
// half its tickets, on the hour ramp; per-day bands and steps; day labels above the plot, a label
// closer than 48 px to the one before it skipped.

function hour(
  key: string,
  day: string,
  before: number,
  reviewed: number,
  local: number,
  agree: number,
) {
  return {
    key,
    start: Date.UTC(
      Number(key.slice(0, 4)),
      Number(key.slice(4, 6)) - 1,
      Number(key.slice(6, 8)),
      Number(key.slice(8, 10)),
    ),
    reviewed,
    localShare: { a: local, n: reviewed },
    agreement: { a: agree, n: reviewed },
    before,
    day,
  } satisfies TimelineHour;
}

function day(
  id: string,
  label: string,
  reviewed: number,
  local: number,
  agree: number,
): TimelineDay {
  return {
    id,
    label,
    reviewed,
    localShare: { a: local, n: reviewed },
    agreement: { a: agree, n: reviewed },
  };
}

describe('the ramps', () => {
  test('the hour ramp: 4, 6, 8, 10 px for 1–4, 5–9, 10–19 and 20 or more tickets', () => {
    expect([1, 4, 5, 9, 10, 19, 20, 250].map(hourMarkerSide)).toEqual([4, 4, 6, 6, 8, 8, 10, 10]);
  });

  test('the whisker keeps 03’s n ramp: below 20, 20–99, 100–199, 200 or more', () => {
    expect([1, 19, 20, 99, 100, 199, 200].map(whiskerMarkerSide)).toEqual([4, 4, 6, 6, 8, 8, 10]);
  });
});

describe('the diamond (the pooled estimate on the timeline and in the forest rows)', () => {
  test('is centred on its point, with a box 1.2 times the square of the same size', () => {
    expect(diamondPoints(10, 20, 10)).toBe('10,14 16,20 10,26 4,20');
    expect(diamondPoints(0, 7.5, 4)).toBe('0,5.1 2.4,7.5 0,9.9 -2.4,7.5');
  });
});

describe('x ticks: three to six clean steps of 1, 2 or 5 × 10^k', () => {
  test.each([
    [1, [0, 1]],
    [2, [0, 1, 2]],
    [5, [0, 1, 2, 3, 4, 5]],
    [7, [0, 2, 4, 6]],
    [13, [0, 5, 10]],
    [58, [0, 10, 20, 30, 40, 50]],
    [412, [0, 100, 200, 300, 400]],
    [1204, [0, 500, 1000]],
  ])('%i reviewed tickets', (total, ticks) => {
    expect(xTicks(total)).toEqual(ticks);
    expect(ticks.length).toBeLessThanOrEqual(6);
  });
});

describe('timelineLayout', () => {
  const days = [
    day('2026-11-20', 'Nov 20', 10, 4, 9),
    day('2026-11-21', 'Nov 21', 20, 10, 19),
    day('2026-11-22', 'Nov 22', 10, 8, 10),
  ];
  const hours = [
    hour('2026112014', '2026-11-20', 0, 10, 4, 9),
    hour('2026112110', '2026-11-21', 10, 4, 2, 4),
    hour('2026112115', '2026-11-21', 14, 16, 8, 15),
    hour('2026112209', '2026-11-22', 30, 10, 8, 10),
  ];
  const tab = timelineLayout({ hours, days, contentWidth: 718, surface: 'tab' });

  test('the tab’s plot: 40 px of y labels, 96 px of end labels from a 600 px plot, 200 px tall, under the label band', () => {
    expect(tab.plot).toEqual({ left: 40, top: LABEL_BAND, width: 718 - 40 - 96, height: 200 });
    const narrow = timelineLayout({ hours, days, contentWidth: 600, surface: 'tab' });
    expect(narrow.plot.width).toBe(560);
    expect(narrow.endLabels).toEqual([]);
    const panel = timelineLayout({ hours, days, contentWidth: 326, surface: 'panel' });
    expect(panel.plot).toEqual({ left: 32, top: LABEL_BAND, width: 294, height: 164 });
  });

  test('a marker sits at the count before its hour plus half its tickets', () => {
    const { plot } = tab;
    const at = (count: number) => plot.left + (count / 40) * plot.width;
    expect(tab.hourXs).toEqual([at(5), at(12), at(22), at(35)]);
    const local = tab.markers.filter((marker) => marker.series === 'local');
    expect(local.map((marker) => marker.side)).toEqual([8, 4, 8, 8]);
    // 8 of 10 on Nov 22's hour: 80% of the way up the plot.
    expect(local[3]?.y).toBeCloseTo(plot.top + 0.2 * plot.height, 6);
  });

  test('agreement’s diamonds are drawn first, so local share’s squares sit on top', () => {
    const order = tab.markers.map((marker) => marker.series);
    expect(order.slice(0, 4)).toEqual(['agree', 'agree', 'agree', 'agree']);
    expect(order.slice(4)).toEqual(['local', 'local', 'local', 'local']);
  });

  test('each day has a Wilson band and a step at its rate over its own tickets, with risers between days', () => {
    const { plot } = tab;
    const at = (count: number) => plot.left + (count / 40) * plot.width;
    const steps = tab.steps.filter((step) => step.series === 'local');
    expect(steps.map((step) => [step.x1, step.x2])).toEqual([
      [at(0), at(10)],
      [at(10), at(30)],
      [at(30), at(40)],
    ]);
    const bands = tab.bands.filter((band) => band.series === 'local');
    expect(bands).toHaveLength(3);
    // 4 of 10: the band brackets the step.
    const first = bands[0];
    const step = steps[0];
    expect(
      first !== undefined &&
        step !== undefined &&
        first.y < step.y &&
        first.y + first.height > step.y,
    ).toBe(true);
    // Local share moves 40% → 50% → 80%: two risers; agreement 90% → 95% → 100%: two more.
    expect(tab.risers).toHaveLength(4);
    expect(tab.dayLines.map((line) => line.x)).toEqual([at(10), at(30)]);
  });

  test('day labels start 4 px after their line, in the band above the plot', () => {
    const { plot } = tab;
    expect(tab.dayLabels.map((label) => label.text)).toEqual(['Nov 20', 'Nov 21', 'Nov 22']);
    expect(tab.dayLabels[0]?.x).toBe(plot.left + 4);
    expect(tab.dayLabels[1]?.x).toBeCloseTo(plot.left + (10 / 40) * plot.width + 4, 6);
  });

  test('a label closer than 48 px to the one before it is skipped', () => {
    const crowded = timelineLayout({
      hours: [],
      days: [
        day('2026-11-20', 'Nov 20', 100, 50, 90),
        day('2026-11-21', 'Nov 21', 2, 1, 2),
        day('2026-11-22', 'Nov 22', 100, 60, 95),
      ],
      contentWidth: 718,
      surface: 'tab',
    });
    // Nov 21's label is far from Nov 20's and stays; Nov 22's line is about 6 px after Nov 21's, so
    // its label is skipped.
    expect(crowded.dayLabels.map((label) => label.text)).toEqual(['Nov 20', 'Nov 21']);
  });

  test('a day with no reviewed tickets takes no width and draws nothing', () => {
    const layout = timelineLayout({
      hours: [],
      days: [
        day('2026-11-20', 'Nov 20', 10, 4, 9),
        day('2026-11-21', 'Nov 21', 0, 0, 0),
        day('2026-11-22', 'Nov 22', 10, 8, 10),
      ],
      contentWidth: 718,
      surface: 'tab',
    });
    expect(layout.steps.filter((step) => step.series === 'local')).toHaveLength(2);
    expect(layout.dayLines).toHaveLength(1);
    expect(layout.dayLabels.map((label) => label.text)).toEqual(['Nov 20', 'Nov 22']);
  });

  test('the tab’s direct labels sit at each series’ last step, moved apart when within 16 px', () => {
    expect(tab.endLabels.map((label) => label.text).sort()).toEqual(['Agreement', 'Local share']);
    // Nov 22: local share 80%, agreement 100%, 40 px apart on a 200 px plot: no move.
    for (const label of tab.endLabels) expect(label.labelY).toBe(label.y);
    const close = timelineLayout({
      hours: [],
      days: [day('2026-11-22', 'Nov 22', 100, 95, 97)],
      contentWidth: 718,
      surface: 'tab',
    });
    const [upper, lower] = close.endLabels;
    expect(upper !== undefined && lower !== undefined && lower.labelY - upper.labelY).toBe(16);
  });

  test('the y axis: gridlines at 25 to 100% and the 0% baseline; the panel labels 0, 50 and 100% only', () => {
    expect(tab.yTicks.map((tick) => tick.label)).toEqual(['0%', '25%', '50%', '75%', '100%']);
    expect(tab.yTicks.filter((tick) => tick.baseline)).toHaveLength(1);
    const panel = timelineLayout({ hours, days, contentWidth: 326, surface: 'panel' });
    expect(panel.yTicks.map((tick) => tick.label)).toEqual(['0%', null, '50%', null, '100%']);
  });
});

describe('the crosshair and the tooltip', () => {
  test('the pointer snaps to the nearest hour by x', () => {
    expect(nearestHour([10, 50, 90], 64)).toBe(1);
    expect(nearestHour([10, 50, 90], 89)).toBe(2);
    expect(nearestHour([], 5)).toBe(-1);
  });

  test('the tooltip flips to the pointer’s left near the right edge', () => {
    expect(tooltipLeft(100, 700)).toBe(112);
    expect(tooltipLeft(600, 700)).toBe(600 - 12 - 240);
    expect(tooltipLeft(200, 300)).toBe(0);
  });
});
