// The Local only switch (UI-SPEC §9.10, W14; WORK-07, D-23): beside "Triage ticket", the
// Workspace's default for new tickets. A real checkbox with the switch role, labelled "Local only",
// its term help outside the label so opening it never toggles the switch, and a helper tied with
// aria-describedby that says what it does or why it can't be turned on. Its state reads from the
// thumb, the fill and the helper, never from colour alone. It can't be turned on without usable
// on-device AI, but it can always be turned off: a stored "on" never traps the agent once Nano has
// gone. While a ticket is current (plan 03-13) it also sits in the ticket view: on, it makes that
// ticket Local only from then on; off, a ticket already Local only stays so, and the helper says
// it. Fixture-safe: no data access of its own; the Workspace reads and writes the preference.
import type { Availability } from '@ratchet/router';
import { useId } from 'preact/hooks';
import { TermHelp } from './term-help.tsx';
import './local-only-switch.css';

export type LocalOnlySwitchProps = {
  on: boolean;
  availability: Availability | 'checking';
  // The current ticket is Local only (W14): turning the switch off leaves it so.
  ticketLocalOnly?: boolean;
  onChange(on: boolean): void;
};

// W14's helper for the switch, from its state, why it can't be turned on, and the current ticket.
export function localOnlyHelper(
  on: boolean,
  availability: Availability | 'checking',
  ticketLocalOnly = false,
): string {
  const blocked = on ? null : localOnlyBlocked(availability);
  if (blocked !== null) return blocked;
  if (on) return 'On: new tickets stay on this device. No cloud answers, checks or drafts.';
  return ticketLocalOnly
    ? 'This ticket stays Local only. New tickets can use the cloud.'
    : 'Off: tickets can use the cloud.';
}

// W14: why Local only can't be turned on in this browser now, or null when it can.
export function localOnlyBlocked(availability: Availability | 'checking'): string | null {
  switch (availability) {
    case 'unavailable':
      return 'Local only needs on-device AI, which this browser can’t run.';
    case 'downloadable':
      return 'Local only needs on-device AI. Set it up in Settings.';
    case 'downloading':
      return 'Local only needs on-device AI, which is still downloading.';
    default:
      return null;
  }
}

export function LocalOnlySwitch({
  on,
  availability,
  ticketLocalOnly = false,
  onChange,
}: LocalOnlySwitchProps) {
  const id = useId();
  const helperId = `${id}-helper`;
  const blocked = on ? null : localOnlyBlocked(availability);
  const helper = localOnlyHelper(on, availability, ticketLocalOnly);
  return (
    <div class="local-only">
      <div class="local-only-control">
        <input
          id={id}
          type="checkbox"
          // biome-ignore lint/a11y/useAriaPropsForRole: a native checkbox exposes its checked state itself; ARIA in HTML says not to repeat it with aria-checked
          role="switch"
          class="switch"
          checked={on}
          aria-disabled={blocked === null ? undefined : 'true'}
          aria-describedby={helperId}
          onClick={(event) => {
            // Disabled, it stays focusable so its reason can be read, but it never turns on.
            if (blocked !== null) event.preventDefault();
          }}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <span class="local-only-term">
          <label for={id} class="local-only-label">
            Local only
          </label>
          <TermHelp term="Local only" />
        </span>
      </div>
      <p id={helperId} class="local-only-helper">
        {helper}
      </p>
    </div>
  );
}
