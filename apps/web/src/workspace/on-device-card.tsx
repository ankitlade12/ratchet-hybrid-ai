// The OnDeviceCard (UI-SPEC §12, §9.11; ONB-01, ONB-02, D-26, D-27): on-device AI's honest state,
// and the one click that downloads Gemini Nano. In the Workspace it is its own card above the paste
// well or the ticket, in the states §12 shows there, its title followed by the "On-device AI" term
// help. In Settings it fills the On-device AI section, whose title carries that help, so it adds no
// card of its own. Every word is §12's. Fixture-safe: no data access; the page passes the state and
// the click, and the click must start the download synchronously (D-27).
import { useId, useRef } from 'preact/hooks';
import { downloadPercent, type OnDeviceId } from './on-device-state.ts';
import { TermHelp } from './term-help.tsx';
import './on-device-card.css';

export type OnDeviceCardProps = {
  id: OnDeviceId;
  // The monitor's 0 to 1 value while this page follows the download.
  progress: number | null;
  where: 'workspace' | 'settings';
  // "Enable on-device AI".
  onEnable(): void;
};

type Copy = { title: string; body: string | null };

const COPY: Partial<Record<OnDeviceId, Copy>> = {
  O4: {
    title: 'Run tickets on this device',
    body: 'Ratchet can download Gemini Nano so tickets get answered on this device, even offline. The download is about 4 GB. Chrome needs 22 GB of free disk space and an unmetered connection, not a phone hotspot or metered Wi-Fi. The cloud answers every ticket meanwhile.',
  },
  O5: { title: 'Downloading on-device AI', body: null },
  O6: { title: 'Unpacking on-device AI', body: 'Almost done. Chrome is unpacking the model.' },
  O11: { title: 'On-device AI ready', body: 'Nano starts practicing on your next ticket.' },
};

// §9.11: a 4 px track; determinate while downloading, a sweeping segment while Chrome unpacks.
function ProgressBar({ percent, labelledBy }: { percent: number | null; labelledBy: string }) {
  if (percent === null) {
    return (
      <div
        class="progress is-indeterminate"
        role="progressbar"
        aria-labelledby={labelledBy}
        aria-valuetext="Unpacking"
      >
        <span class="progress-fill" />
      </div>
    );
  }
  return (
    <div
      class="progress"
      role="progressbar"
      aria-labelledby={labelledBy}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${percent}%`}
    >
      <span class="progress-fill" style={{ width: `${percent}%` }} />
    </div>
  );
}

export function OnDeviceCard({ id, progress, where, onEnable }: OnDeviceCardProps) {
  const titleId = useId();
  const root = useRef<HTMLElement | null>(null);
  const keep = (element: HTMLElement | null) => {
    root.current = element;
  };
  const copy = COPY[id];
  if (copy === undefined) return null;
  const percent = downloadPercent(progress);
  const inWorkspace = where === 'workspace';
  const Title = inWorkspace ? 'h2' : 'h3';

  const content = (
    <>
      <Title class="on-device-title">
        <span id={titleId}>{copy.title}</span>
        {inWorkspace && <TermHelp term="On-device AI" />}
      </Title>
      {id === 'O5' && (
        <>
          <ProgressBar percent={percent} labelledBy={titleId} />
          <p class="on-device-body num">
            {percent}% · You can keep working; the cloud answers meanwhile.
          </p>
        </>
      )}
      {id === 'O6' && <ProgressBar percent={null} labelledBy={titleId} />}
      {copy.body !== null && <p class="on-device-body">{copy.body}</p>}
      {id === 'O4' && (
        <div class="on-device-actions">
          <button
            type="button"
            class="button button-secondary"
            onClick={() => {
              onEnable();
              // The button goes with this state; the keyboard keeps its place on the card.
              root.current?.focus();
            }}
          >
            Enable on-device AI
          </button>
        </div>
      )}
    </>
  );

  return inWorkspace ? (
    <section
      ref={keep}
      class="card on-device-card"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-state={id}
    >
      {content}
    </section>
  ) : (
    <div ref={keep} class="on-device-state" tabIndex={-1} data-state={id}>
      {content}
    </div>
  );
}
