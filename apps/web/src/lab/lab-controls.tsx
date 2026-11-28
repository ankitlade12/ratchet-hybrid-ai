// The lab's control row (05-UI-SPEC §9, §11 L2): the run selector (a SegmentedControl from 640px, the
// "Run" Select below it), the line that says what the chosen run is, "Show the other 5 policies"
// (disabled on the other runs with its reason) and "Replay again" at the row's end (aria-disabled
// with its reason while a replay runs). The row leaves its first place for the Recorded | Live switch,
// which the live mode would bring (plan 05-06, deferred by the user on 2026-11-28): the slot renders
// nothing until then. Words come from lab-text.ts; the controls are Phase 4's own.
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import { Checkbox } from '../ui/checkbox.tsx';
import { SegmentedControl } from '../ui/segmented-control.tsx';
import { Select } from '../ui/select.tsx';
import {
  type LabView,
  OTHERS_LABEL,
  othersReason,
  REPLAY_AGAIN,
  REPLAY_WAIT,
  RUN_LEGEND,
  RUN_OPTIONS,
  runDescription,
} from './lab-text.ts';

// The SegmentedControl from 640px, the Select below it (§9).
function useWide(): boolean {
  const query = '(min-width: 640px)';
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return wide;
}

export type LabControlsProps = {
  view: LabView;
  all: boolean;
  // Whether a replay is running: "Replay again" waits for it.
  running: boolean;
  onView(view: LabView): void;
  onAll(all: boolean): void;
  onReplay(): void;
  // The Recorded | Live switch's place, first in the row (empty while live mode is deferred).
  mode?: ComponentChildren;
};

export function LabControls({
  view,
  all,
  running,
  onView,
  onAll,
  onReplay,
  mode,
}: LabControlsProps) {
  const wide = useWide();
  const id = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const selectId = `lab-run-${id}`;
  const descriptionId = `lab-run-description-${id}`;
  const waitId = `lab-replay-wait-${id}`;
  const reason = othersReason(view);
  return (
    <div class="lab-controls">
      <div class="lab-control-row">
        {mode}
        {wide ? (
          <SegmentedControl
            legend={RUN_LEGEND}
            name={`lab-run-${id}`}
            options={RUN_OPTIONS}
            value={view}
            onChange={onView}
          />
        ) : (
          <div class="lab-run-select">
            <label class="lab-run-label" for={selectId}>
              {RUN_LEGEND}
            </label>
            <Select
              id={selectId}
              value={view}
              options={RUN_OPTIONS}
              describedBy={descriptionId}
              onChange={(value) => onView(value as LabView)}
            />
          </div>
        )}
        <Checkbox
          label={OTHERS_LABEL}
          checked={view === 'stream' && all}
          disabled={reason !== null}
          helper={reason}
          onChange={onAll}
        />
        <button
          type="button"
          class="text-button lab-replay"
          aria-disabled={running ? 'true' : undefined}
          aria-describedby={running ? waitId : undefined}
          onClick={() => {
            if (!running) onReplay();
          }}
        >
          {REPLAY_AGAIN}
        </button>
      </div>
      <p id={descriptionId} class="lab-run-description">
        {runDescription(view)}
      </p>
      {running && (
        <p id={waitId} class="lab-replay-wait">
          {REPLAY_WAIT}
        </p>
      )}
    </div>
  );
}
