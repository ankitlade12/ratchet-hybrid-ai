// The trust whisker, the Workspace's signature mark (03-DESIGN.md §3, UI-SPEC §10): one row of a
// forest plot. A 0.5 to 1.0 axis with ticks at 0.6 to 0.9; the trust-needed line at τ, dashed while
// trust is below it and solid once it reaches it; the 80% interval from the low end (the bound the
// first test compares with τ) to the high end; and the point estimate as a square whose side grows
// with n. Values below 0.5 clip to the left edge behind a small arrow. It is aria-hidden: the text
// beside it carries the meaning. Positions are percentages, so one drawing fits the 96 px receipt,
// the card-wide meter and Settings; the point may sit half outside an end, so the drawing does not
// clip it. Fixture-safe: no imports beyond types.
import type { TrustNumbers } from './trust-numbers.ts';

export type WhiskerSize = 'receipt' | 'meter' | 'settings';

export type TrustWhiskerProps = {
  numbers: TrustNumbers;
  // The trust needed (τ), from the policy.
  tau: number;
  size: WhiskerSize;
  // The answer's category is in the cloud for now: the point is an amber outline.
  demoted?: boolean;
};

const AXIS_MIN = 0.5;
const TICKS = [0.6, 0.7, 0.8, 0.9] as const;
const SIZES: Readonly<Record<WhiskerSize, { width: string; height: number; tick: number }>> = {
  receipt: { width: '96', height: 14, tick: 3 },
  meter: { width: '100%', height: 20, tick: 5 },
  settings: { width: '160', height: 14, tick: 3 },
};

// The point's side follows n (the magnitude ramp).
function pointSide(n: number): number {
  if (n < 20) return 4;
  if (n < 100) return 6;
  if (n < 200) return 8;
  return 10;
}

// A share's position on the 0.5 to 1.0 axis, as a percentage of the width.
function at(share: number): number {
  return Math.min(1, Math.max(0, (share - AXIS_MIN) / (1 - AXIS_MIN))) * 100;
}

function percent(value: number): string {
  return `${Number(value.toFixed(3))}%`;
}

export function TrustWhisker({ numbers, tau, size, demoted = false }: TrustWhiskerProps) {
  const { width, height, tick } = SIZES[size];
  // Crisp 1 px rules sit on a half pixel.
  const mid = height / 2;
  const rule = Math.floor(mid) + 0.5;
  const low = at(numbers.bound);
  const high = at(numbers.upper);
  const side = pointSide(numbers.n);
  const state = numbers.trusted ? 'is-trusted' : 'is-practicing';
  return (
    <svg
      class={`whisker whisker-${size} ${state}`}
      width={width}
      height={height}
      aria-hidden="true"
      focusable="false"
      overflow="visible"
    >
      <line class="whisker-axis" x1="0" x2="100%" y1={rule} y2={rule} />
      {TICKS.map((value) => (
        <line
          key={value}
          class="whisker-tick"
          x1={percent(at(value))}
          x2={percent(at(value))}
          y1={rule - tick / 2}
          y2={rule + tick / 2}
        />
      ))}
      <line
        class="whisker-gate"
        x1={percent(at(tau))}
        x2={percent(at(tau))}
        y1="0"
        y2={height}
        stroke-dasharray={numbers.trusted ? undefined : '2 2'}
      />
      <rect
        class="whisker-interval"
        x={percent(low)}
        y={mid - 1}
        width={percent(Math.max(0, high - low))}
        height="2"
      />
      {numbers.bound < AXIS_MIN && (
        <polygon class="whisker-clip" points={`0,${mid} 4,${mid - 3} 4,${mid + 3}`} />
      )}
      {/* biome-ignore lint/a11y/noSvgWithoutTitle: an inner viewport that places the point at a percentage inside the aria-hidden whisker */}
      <svg x={percent(at(numbers.point))} y="0" width="1" height={height} overflow="visible">
        <rect
          class={demoted ? 'whisker-point is-demoted' : 'whisker-point'}
          x={-side / 2}
          y={mid - side / 2}
          width={side}
          height={side}
        />
      </svg>
    </svg>
  );
}
