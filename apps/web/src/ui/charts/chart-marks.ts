// The marks the chart primitives share (plan 05-05, D-12; 04-UI-SPEC §10.1, §10.4), pure: the
// whisker's n ramp, the diamond a forest plot draws for a pooled estimate, and where a tooltip
// starts. The dashboard and the replay lab draw with them. Fixture-safe: no Firebase import.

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

// Where a tooltip of this width starts: 12 px right of the pointer, flipped to its left when it
// would run past the container's end (§10.1).
export const TOOLTIP_MAX = 240;
export function tooltipLeft(x: number, containerWidth: number, tip = TOOLTIP_MAX): number {
  const right = x + 12;
  if (right + tip <= containerWidth) return right;
  return Math.max(0, x - 12 - tip);
}
