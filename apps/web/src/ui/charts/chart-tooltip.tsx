// ChartTooltip (04-UI-SPEC §10.1): the pointer's readout over a chart. It enhances and never gates:
// pointer-only and hidden from screen readers, since each chart's summary, row text and table carry
// the same values. The surface box with its outline, 2px corners and the overlay shadow, at most
// 240px wide, placed by the caller (flipped at the edges, chart-marks' tooltipLeft). Values
// lead and labels follow; each series is keyed by a short line in its colour.
import './charts.css';

export type TooltipKey = 'local' | 'agree' | 'device' | 'cloud';

export type TooltipLine = {
  text: string;
  // The series key drawn before the line.
  key?: TooltipKey;
  // The head line, in 600.
  head?: boolean;
  // A context line, in secondary ink.
  secondary?: boolean;
};

export type ChartTooltipProps = {
  lines: readonly TooltipLine[];
  left: number;
  top: number;
};

function lineClass(line: TooltipLine): string {
  if (line.head === true) return 'chart-tooltip-line is-head';
  if (line.secondary === true) return 'chart-tooltip-line is-secondary';
  return 'chart-tooltip-line';
}

export function ChartTooltip({ lines, left, top }: ChartTooltipProps) {
  return (
    <div class="chart-tooltip" aria-hidden="true" style={{ left: `${left}px`, top: `${top}px` }}>
      {lines.map((line) => (
        <p key={line.text} class={lineClass(line)}>
          {line.key !== undefined && <span class={`chart-key is-${line.key}`} />}
          {line.text}
        </p>
      ))}
    </div>
  );
}
