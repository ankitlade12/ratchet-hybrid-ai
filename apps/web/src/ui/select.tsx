// Select (04-UI-SPEC §9): a native <select> drawn as the trial record's well, the sunken fill inside
// an outline-grey edge with 2px corners and a 12px chevron 16px from the end, at the control height
// and full width up to 320px. The browser keeps its own list, keys and accessible name (the caller's
// <label for>). Disabled, its edge turns dashed; the caller prints the reason beside it and names it
// in describedBy. Options go in as text only.
import type { Ref } from 'preact';
import './select.css';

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
  return (
    <div class="select">
      <select
        ref={selectRef}
        id={id}
        class="select-input"
        value={value}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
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
