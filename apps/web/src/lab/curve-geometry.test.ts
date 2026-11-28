/// <reference types="node" />
// The learning curve's geometry (05-UI-SPEC §10.2): scales, ticks, the shift, the station and the
// band labels, all pure. The committed Ratchet report pins the real run's station.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  estimateWidth,
  frameFor,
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

const REPORT = new URL('../../../../packages/router/reports/ratchet-stream.json', import.meta.url);
type Point = { triageBound: number | null };
const committed = JSON.parse(readFileSync(REPORT, 'utf8')) as { series: Point[] };

describe('the frame', () => {
  it('gives the tab the end-label gutter when the plot keeps 600px beside it', () => {
    const wide = frameFor('tab', 1100);
    expect(wide).toMatchObject({ yGutter: 40, endLabels: true, plotWidth: 1100 - 40 - 120 });
    expect(wide).toMatchObject({ heightA: 152, heightB: 104 });
    const narrow = frameFor('tab', 700);
    expect(narrow).toMatchObject({ yGutter: 40, endLabels: false, plotWidth: 700 - 40 });
  });

  it('gives the panel a 32px gutter, shorter panels and no end labels', () => {
    expect(frameFor('panel', 328)).toMatchObject({
      yGutter: 32,
      endLabels: false,
      plotWidth: 328 - 32,
      heightA: 120,
      heightB: 88,
    });
  });
});

describe('the scales', () => {
  it.each([
    ['tab', 940],
    ['panel', 296],
  ] as const)(
    'puts ticket 1 at the left edge and ticket 300 at the right in the %s',
    (_layout, width) => {
      expect(ticketX(1, width)).toBe(0);
      expect(ticketX(300, width)).toBe(width);
      expect(ticketX(150.5, width)).toBeCloseTo(width / 2, 9);
    },
  );

  it('sets the shift between tickets 200 and 201, at x(200.5)', () => {
    expect(SHIFT_TICKET).toBe(200.5);
    expect(ticketX(SHIFT_TICKET, 299)).toBeCloseTo(199.5, 9);
    expect(ticketX(201, 299) - ticketX(SHIFT_TICKET, 299)).toBeCloseTo(0.5, 9);
  });

  it('measures a share up from the baseline', () => {
    expect(shareY(0, 152)).toBe(152);
    expect(shareY(1, 152)).toBe(0);
    expect(shareY(0.25, 100)).toBe(75);
  });

  it('labels the x axis at 1, 50 … 300 in the tab and 1, 100, 200, 300 in the panel', () => {
    expect(xTicks('tab')).toEqual([1, 50, 100, 150, 200, 250, 300]);
    expect(xTicks('panel')).toEqual([1, 100, 200, 300]);
  });

  it('marks tickets 50, 100 … once they are reached', () => {
    expect(markerTickets(0)).toEqual([]);
    expect(markerTickets(49)).toEqual([]);
    expect(markerTickets(50)).toEqual([50]);
    expect(markerTickets(173)).toEqual([50, 100, 150]);
    expect(markerTickets(300)).toEqual([50, 100, 150, 200, 250, 300]);
  });
});

describe('the station', () => {
  const rising = (at: number, bound: number): Point[] =>
    Array.from({ length: 300 }, (_, index) => ({ triageBound: index < at ? null : bound }));

  it('is the first ticket whose trust bound reaches the level needed, counted from 1', () => {
    expect(stationOf(rising(127, 0.9158), 0.9)).toBe(128);
    expect(
      stationOf([{ triageBound: 0.5 }, { triageBound: 0.9 }, { triageBound: 0.95 }], 0.9),
    ).toBe(2);
  });

  it('is none when trust never reaches it', () => {
    expect(stationOf(rising(10, 0.8), 0.9)).toBeNull();
    expect(stationOf([], 0.9)).toBeNull();
  });

  it('is ticket 128 on Ratchet’s committed run, where trust reaches 90%', () => {
    expect(stationOf(committed.series, 0.9)).toBe(128);
  });
});

describe('the band labels', () => {
  const station = (x: number) => ({ x, width: 190 });
  const shift = (x: number) => ({ x, width: 170 });

  it('ends the station’s label 4px left of its tick when the shift is to its right, and starts the shift’s 4px right of its line', () => {
    const plot = 940;
    const placed = placeBandLabels({
      plotWidth: plot,
      station: station(ticketX(128, plot)),
      shift: shift(ticketX(SHIFT_TICKET, plot)),
    });
    expect(placed.station).toEqual({ x: ticketX(128, plot) - 4, anchor: 'end' });
    expect(placed.shift).toEqual({ x: ticketX(SHIFT_TICKET, plot) + 4, anchor: 'start' });
  });

  it('flips the shift’s label to the left when it would cross the plot’s right edge', () => {
    const plot = 700;
    const x = 600;
    const placed = placeBandLabels({ plotWidth: plot, station: null, shift: shift(x) });
    expect(placed.shift).toEqual({ x: x - 4, anchor: 'end' });
  });

  it('skips the station’s label in the panel, where it would cross the left edge, and keeps the shift’s', () => {
    const plot = 296;
    const placed = placeBandLabels({
      plotWidth: plot,
      station: station(ticketX(128, plot)),
      shift: shift(ticketX(SHIFT_TICKET, plot)),
    });
    expect(placed.station).toBeNull();
    expect(placed.shift).toEqual({ x: ticketX(SHIFT_TICKET, plot) - 4, anchor: 'end' });
  });

  it('starts the station’s label 4px right of its tick when there is no shift to its right', () => {
    const placed = placeBandLabels({ plotWidth: 940, station: station(300), shift: null });
    expect(placed.station).toEqual({ x: 304, anchor: 'start' });
  });

  it('skips a label closer than 48px to another, the station’s kept before the shift’s', () => {
    const placed = placeBandLabels({
      plotWidth: 940,
      station: station(400),
      shift: { x: 430, width: 170 },
    });
    expect(placed.station).not.toBeNull();
    expect(placed.shift).toBeNull();
  });
});

describe('the lines', () => {
  it('breaks a line where there is no value, never interpolating', () => {
    const segments = segmentsOf([0.1, 0.2, null, null, 0.5], 4, 100, 5);
    expect(segments).toEqual([
      [
        { x: 0, y: 90 },
        { x: 1, y: 80 },
      ],
      [{ x: 4, y: 50 }],
    ]);
  });

  it('draws a path of round joins from each segment, and a lone point as a point', () => {
    expect(
      pathOf([
        [
          { x: 0, y: 90 },
          { x: 1, y: 80 },
        ],
        [{ x: 4, y: 50 }],
      ]),
    ).toBe('M0 90L1 80M4 50h0');
  });

  it('draws nothing for no segments', () => {
    expect(pathOf([])).toBe('');
  });
});

describe('estimateWidth', () => {
  it('grows with the text and is never zero for a label', () => {
    expect(estimateWidth('Volt line from ticket 201')).toBeGreaterThan(estimateWidth('Volt'));
    expect(estimateWidth('')).toBe(0);
  });
});

describe('several arms on one plot', () => {
  it('draws a triangle point up and a diamond in an 8px box', () => {
    expect(markerPoints('triangle', 10, 20)).toBe('10,16 14,24 6,24');
    expect(markerPoints('diamond', 10, 20)).toBe('10,16 14,20 10,24 6,20');
  });

  it('leaves end labels far apart where their lines end, with no leader', () => {
    expect(
      placeEndLabels(
        [
          { key: 'a', y: 10 },
          { key: 'b', y: 100 },
        ],
        152,
      ),
    ).toEqual([
      { key: 'a', y: 10, leader: false },
      { key: 'b', y: 100, leader: false },
    ]);
  });

  it('pushes a close label down by a label’s height and joins it to its line with a leader', () => {
    const places = placeEndLabels(
      [
        { key: 'ratchet', y: 3 },
        { key: 'prefer', y: 23 },
      ],
      104,
    );
    expect(places).toEqual([
      { key: 'ratchet', y: 3, leader: false },
      { key: 'prefer', y: 35, leader: true },
    ]);
  });

  it('gives both lines leaders when they end within 16px of each other', () => {
    const places = placeEndLabels(
      [
        { key: 'a', y: 40 },
        { key: 'b', y: 50 },
      ],
      104,
    );
    expect(places).toEqual([
      { key: 'a', y: 40, leader: true },
      { key: 'b', y: 72, leader: true },
    ]);
  });

  it('keeps the labels inside the panel, moving them up from its bottom', () => {
    const places = placeEndLabels(
      [
        { key: 'a', y: 150 },
        { key: 'b', y: 151 },
        { key: 'c', y: 152 },
      ],
      152,
    );
    expect(places.map((place) => place.y)).toEqual([88, 120, 152]);
    expect(places.every((place) => place.leader)).toBe(true);
  });

  it('snaps a pointer to the nearest ticket, ticket 1 at the left and the last at the right', () => {
    expect(nearestTicket(0, 598)).toBe(1);
    expect(nearestTicket(598, 598)).toBe(300);
    expect(nearestTicket(299, 598)).toBe(151);
    expect(nearestTicket(-20, 598)).toBe(1);
    expect(nearestTicket(900, 598)).toBe(300);
  });
});
