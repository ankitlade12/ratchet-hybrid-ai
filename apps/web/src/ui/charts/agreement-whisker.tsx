// The agreement whisker (04-UI-SPEC §10.4): the trust whisker's notation on one 0–100% scale that
// every forest row shares, with no gate line, since agreement has none. A 1px axis with 3px ticks at
// 25, 50 and 75%; the Wilson 95% interval as a 2px bar in the row's arm colour (ink for a summary
// row); the marker at a / n, a square (an ink diamond for a summary row) on 03's n ramp. With n = 0
// nothing is drawn. Positions are percentages, so one drawing is 240px in the tab and the row's full
// width in the panel. Hidden from screen readers: the row's text carries it.
import { type Ratio, wilson } from '@ratchet/router';
import { diamondPoints, whiskerMarkerSide } from './chart-marks.ts';
import './charts.css';

export type WhiskerArm = 'summary' | 'device' | 'cloud';

const HEIGHT = 14;
const MID = 7;
const TICKS = [25, 50, 75] as const;

const percent = (share: number) => `${Number((Math.min(1, Math.max(0, share)) * 100).toFixed(3))}%`;

export function AgreementWhisker({ rate, arm }: { rate: Ratio; arm: WhiskerArm }) {
  if (rate.n === 0) return null;
  const [lo, hi] = wilson(rate.a, rate.n);
  const side = whiskerMarkerSide(rate.n);
  return (
    <svg
      class={`agreement-whisker is-${arm}`}
      width="100%"
      height={HEIGHT}
      aria-hidden="true"
      focusable="false"
      overflow="visible"
    >
      <line class="chart-axis" x1="0" x2="100%" y1={MID + 0.5} y2={MID + 0.5} />
      {TICKS.map((tick) => (
        <line
          key={tick}
          class="chart-grid"
          x1={`${tick}%`}
          x2={`${tick}%`}
          y1={MID - 1}
          y2={MID + 2}
        />
      ))}
      <rect
        class="agreement-interval"
        x={percent(lo)}
        y={MID - 0.5}
        width={percent(hi - lo)}
        height="2"
      />
      {/* biome-ignore lint/a11y/noSvgWithoutTitle: an inner viewport that places the marker at a percentage inside the aria-hidden whisker */}
      <svg x={percent(rate.a / rate.n)} y="0" width="1" height={HEIGHT} overflow="visible">
        {arm === 'summary' ? (
          <polygon class="agreement-marker" points={diamondPoints(0, MID + 0.5, side)} />
        ) : (
          <rect
            class="agreement-marker"
            x={-side / 2}
            y={MID + 0.5 - side / 2}
            width={side}
            height={side}
          />
        )}
      </svg>
    </svg>
  );
}
