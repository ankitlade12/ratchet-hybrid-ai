// Select (04-UI-SPEC §9): a native <select> drawn as the trial record's well, the sunken fill inside
// an outline-grey edge with 2px corners and a 12px chevron 16px from the end, at the control height
// and full width up to 320px. The browser keeps its own list, keys and accessible name (the caller's
// <label for>). Disabled, its edge turns dashed; the caller prints the reason beside it and names it
// in describedBy. Options go in as text only.
//
// A long label is never cut where the browser can wrap it: Chrome's customizable select
// (`appearance: base-select`) draws the closed select from its first <button> and a
// <selectedcontent>, so "the last 200 reviewed tickets (Ratchet's default)" wraps onto a second
// line inside the 320px well and the default's tag stays whole. A browser without it ignores both
// and cuts the label with an ellipsis; its title then carries the whole label.
import { h, type Ref } from 'preact';
import './select.css';

const wraps =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('appearance', 'base-select');

export type SelectOption = { value: string; label: string };

export type SelectProps = {
  id: string;
  value: string;
  options: readonly SelectOption[];
  onChange(value: string): void;
  disabled?: boolean;
  // Ids of the lines that describe the choice: its live sentence, a reason.
  describedBy?: string;
  selectRef?: Ref<HTMLSelectElement>;
};

export function Select({
  id,
  value,
  options,
  onChange,
  disabled = false,
  describedBy,
  selectRef,
}: SelectProps) {
  const chosen = options.find((option) => option.value === value);
  return (
    <div class="select">
      <select
        ref={selectRef}
        id={id}
        class="select-input"
        value={value}
        disabled={disabled}
        title={wraps ? undefined : chosen?.label}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        <button type="button">{h('selectedcontent', null)}</button>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <svg class="select-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M2.75 4.5 6 7.75 9.25 4.5" fill="none" stroke="currentColor" stroke-width="1.5" />
      </svg>
    </div>
  );
}
