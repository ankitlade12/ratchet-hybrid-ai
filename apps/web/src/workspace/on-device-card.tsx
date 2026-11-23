// The OnDeviceCard (UI-SPEC §12, §9.11; ONB-01 to ONB-03, D-26, D-27): on-device AI's honest
// state, and the one click that downloads Gemini Nano. In the Workspace it is its own card above
// the paste well or the ticket, in the states §12 shows there, its title followed by the
// "On-device AI" term help, and the offer can be set aside with "Keep using the cloud". In Settings
// it fills the On-device AI section, whose title carries the term help, so it adds no card of its
// own, shows every state, and never offers "Keep using the cloud". Every word is §12's. Fixture-
// safe: no data access; the page passes the state and the actions, and "Enable on-device AI" and
// "Show progress" must start the download synchronously in their click (D-27).
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { isMac } from '../platform/keyboard.ts';
import { formatCount, formatLatency } from './format.ts';
import { announce } from './live-regions.tsx';
import { downloadPercent, type OnDeviceId } from './on-device-state.ts';
import { TermHelp } from './term-help.tsx';
import './on-device-card.css';

// Web pages can't link to it, so the card offers to copy it (O8).
export const ON_DEVICE_INTERNALS = 'chrome://on-device-internals';

// The last warm-up (plan 03-10's warmup:last): the cold start and the next answer's first text.
export type WarmUp = { coldMs: number; warmMs: number };

// The live time to category (meta latency:category): the median of the last on-device answers'
// times to a complete category, and how many there are.
export type CategoryTime = { medianMs: number; n: number };

// A measured line in a build whose answers come from the scripted adapter: its numbers are the
// script's timing, never Nano's, so it says so as the answer lines do (UI-SPEC W19, amendment A6).
function asScripted(line: string): string {
  return `Scripted: ${line.charAt(0).toLowerCase()}${line.slice(1)}`;
}

// "Time to category: 6.9 s median over the last 12 on-device answers.", or for one answer, "… on
// the last on-device answer."; the same one-decimal seconds as the warm-up line. A scripted build
// prefixes it with "Scripted: ".
export function categoryTimeLine({ medianMs, n }: CategoryTime, scripted = false): string {
  const time = formatLatency(medianMs);
  const line =
    n === 1
      ? `Time to category: ${time} on the last on-device answer.`
      : `Time to category: ${time} median over the last ${formatCount(n)} on-device answers.`;
  return scripted ? asScripted(line) : line;
}

// "Last warm-up: 15.2 s cold, 0.9 s warm.", prefixed in a scripted build like the time to category.
export function warmUpLine({ coldMs, warmMs }: WarmUp, scripted = false): string {
  const line = `Last warm-up: ${formatLatency(coldMs)} cold, ${formatLatency(warmMs)} warm.`;
  return scripted ? asScripted(line) : line;
}

export type OnDeviceCardProps = {
  id: OnDeviceId;
  // The monitor's 0 to 1 value while this page follows the download.
  progress: number | null;
  where: 'workspace' | 'settings';
  warmUp?: WarmUp | null;
  categoryTime?: CategoryTime | null;
  // The build's answers come from the scripted adapter: the measured lines say "Scripted: ".
  scripted?: boolean;
  // "Enable on-device AI" and "Show progress".
  onEnable(): void;
  // "Keep using the cloud", in the Workspace only.
  onKeepCloud?(): void;
};

type Action = 'enable' | 'show-progress' | 'copy-address';
type Copy = { title: string; body: readonly string[]; action: Action | null };

const MEANWHILE = 'The cloud answers every ticket meanwhile.';
const ENABLE = 'Enable on-device AI';
const COPIED_MS = 2_000;

const COPY: Readonly<Record<Exclude<OnDeviceId, 'O1' | 'O5'>, Copy>> = {
  O2: { title: 'On-device AI ready', body: ['Gemini Nano runs on this device.'], action: null },
  O3: {
    title: 'Warming up on-device AI',
    body: ['The first answer after opening takes longer while Chrome loads the model.'],
    action: null,
  },
  O4: {
    title: 'Run tickets on this device',
    body: [
      `Ratchet can download Gemini Nano so tickets get answered on this device, even offline. The download is about 4 GB. Chrome needs 22 GB of free disk space and an unmetered connection, not a phone hotspot or metered Wi-Fi. ${MEANWHILE}`,
    ],
    action: 'enable',
  },
  O6: {
    title: 'Unpacking on-device AI',
    body: ['Almost done. Chrome is unpacking the model.'],
    action: null,
  },
  O7: {
    title: 'On-device AI is downloading',
    body: ['The download started in another Ratchet tab or panel.'],
    action: 'show-progress',
  },
  // The requirements in their fixed order; Requirements adds where to see why.
  O8: {
    title: 'On-device AI isn’t available in this browser',
    body: [
      'Ratchet needs desktop Chrome 148 or later with 22 GB of free disk space, and 16 GB of RAM with 4 or more CPU cores or a GPU with more than 4 GB of memory.',
      MEANWHILE,
    ],
    action: 'copy-address',
  },
  O9: {
    title: 'On-device AI was removed',
    body: [
      'The model isn’t on this device anymore. Chrome can remove it when disk space runs low. Download it again to keep answering on this device.',
    ],
    action: 'enable',
  },
  O10: {
    title: 'The download stopped',
    body: [
      'Check your connection and free disk space, then try again. The cloud answers meanwhile.',
    ],
    action: 'enable',
  },
  O11: {
    title: 'On-device AI ready',
    body: ['Nano starts practicing on your next ticket.'],
    action: null,
  },
};

// §9.11: a 4px track; determinate while downloading, a sweeping segment while Chrome unpacks.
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

// §9.12's check, as on "Copied".
function CheckGlyph() {
  return (
    <svg class="on-device-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M2 6.5 4.75 9.25 10 3.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="square"
      />
    </svg>
  );
}

// O8's requirements, in their fixed order, then where to see why, the address selectable whole
// (edge ONB-01 ordering).
function Requirements({ address }: { address: (element: HTMLElement | null) => void }) {
  return (
    <p class="on-device-body">
      {COPY.O8.body[0]} To see why, open{' '}
      <span ref={address} class="on-device-address">
        {ON_DEVICE_INTERNALS}
      </span>{' '}
      in a new tab.
    </p>
  );
}

export function OnDeviceCard({
  id,
  progress,
  where,
  warmUp = null,
  categoryTime = null,
  scripted = false,
  onEnable,
  onKeepCloud,
}: OnDeviceCardProps) {
  const titleId = useId();
  const root = useRef<HTMLElement | null>(null);
  const address = useRef<HTMLElement | null>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const keep = (element: HTMLElement | null) => {
    root.current = element;
  };
  useEffect(() => {
    if (copy !== 'copied') return;
    const timer = setTimeout(() => setCopy('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  const inWorkspace = where === 'workspace';
  const Title = inWorkspace ? 'h2' : 'h3';
  if (id === 'O1') {
    // Settings only: its rows until the first probe answers (§13 loading).
    return inWorkspace ? null : (
      <div class="on-device-state" aria-busy="true" data-state={id}>
        <span class="skeleton-line" />
        <span class="skeleton-line" />
      </div>
    );
  }
  const percent = downloadPercent(progress);
  const text = id === 'O5' ? null : COPY[id];
  const title = text?.title ?? 'Downloading on-device AI';
  const action = text?.action ?? null;

  // The click that starts or follows the download; the button goes with this state, so the
  // keyboard keeps its place on the card.
  function enable(): void {
    onEnable();
    root.current?.focus();
  }

  async function copyAddress(): Promise<void> {
    try {
      await navigator.clipboard.writeText(ON_DEVICE_INTERNALS);
      setCopy('copied');
      announce('Address copied.');
    } catch {
      // The address is selected instead, for the agent's own copy.
      const element = address.current;
      const selection = globalThis.getSelection?.();
      if (element !== null && selection) selection.selectAllChildren(element);
      setCopy('failed');
    }
  }

  const content = (
    <>
      <Title class="on-device-title">
        <span id={titleId}>{title}</span>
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
      {id === 'O8' ? (
        <>
          <Requirements
            address={(element) => {
              address.current = element;
            }}
          />
          <p class="on-device-body">{COPY.O8.body[1]}</p>
        </>
      ) : (
        text?.body.map((line) => (
          <p key={line} class="on-device-body">
            {line}
          </p>
        ))
      )}
      {id === 'O2' && warmUp !== null && (
        <p class="on-device-body num">{warmUpLine(warmUp, scripted)}</p>
      )}
      {id === 'O2' && categoryTime !== null && categoryTime.n > 0 && (
        <p class="on-device-body num">{categoryTimeLine(categoryTime, scripted)}</p>
      )}
      {copy === 'failed' && id === 'O8' && (
        <div class="notice notice-caution on-device-note" role="status">
          <p>
            <strong>Couldn’t copy automatically.</strong> The address is selected: press{' '}
            {isMac() ? '⌘C' : 'Ctrl+C'} to copy it.
          </p>
        </div>
      )}
      {(action !== null || (id === 'O4' && inWorkspace)) && (
        <div class="on-device-actions">
          {(action === 'enable' || action === 'show-progress') && (
            <button type="button" class="button button-secondary" onClick={enable}>
              {action === 'enable' ? ENABLE : 'Show progress'}
            </button>
          )}
          {action === 'copy-address' && (
            <button
              type="button"
              class="button button-secondary"
              onClick={() => void copyAddress()}
            >
              {copy === 'copied' ? (
                <>
                  <CheckGlyph />
                  Copied
                </>
              ) : (
                'Copy address'
              )}
            </button>
          )}
          {id === 'O4' && inWorkspace && onKeepCloud !== undefined && (
            <button type="button" class="text-button" onClick={onKeepCloud}>
              Keep using the cloud
            </button>
          )}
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
