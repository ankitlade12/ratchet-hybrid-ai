// The thin segmented bar (04-UI-SPEC §10.2): one whole split into its parts, device first, then the
// cloud, then what had no answer, each strictly proportional with no minimum width and a 2px surface
// gap between parts. A zero part draws nothing. It carries no text and is hidden from screen readers:
// the lines under it state every figure. Its columns are fractions of the space left after the gaps,
// so the gaps never take a part's share.
import './charts.css';

export type BarPart = { arm: 'device' | 'cloud' | 'rest'; value: number };

export function SegmentedBar({ parts }: { parts: readonly BarPart[] }) {
  const shown = parts.filter((part) => part.value > 0);
  return (
    <div
      class="segmented-bar"
      aria-hidden="true"
      style={{ gridTemplateColumns: shown.map((part) => `${part.value}fr`).join(' ') }}
    >
      {shown.map((part) => (
        <span key={part.arm} class={`segmented-bar-part is-${part.arm}`} />
      ))}
    </div>
  );
}
