// TextField (04-UI-SPEC §9): a label, the input, then the lines that describe it: a live readout
// (T5's "Reads as …"), a helper, the counter "{n} of {max}" from 10 characters below the limit, and
// an error, each named in aria-describedby. `maxlength` enforces the limit, which matches the rules'
// (team names 60, member names 40). Values go in as text only.
import type { Ref } from 'preact';
import { useId } from 'preact/hooks';
import { counterLine } from '../team/team-text.ts';
import './controls.css';

export type TextFieldProps = {
  label: string;
  value: string;
  onInput(value: string): void;
  maxLength?: number;
  helper?: string | null;
  // A live line under the field, said politely as it changes.
  readout?: string | null;
  error?: string | null;
  inputRef?: Ref<HTMLInputElement>;
  autoComplete?: string;
  autoCapitalize?: 'off' | 'characters' | 'words' | 'sentences';
  spellcheck?: boolean;
  // Enter in the field.
  onEnter?(): void;
  // Ids of lines outside the field that describe it too (a disabled button's reason).
  describedBy?: string;
};

export function TextField({
  label,
  value,
  onInput,
  maxLength,
  helper = null,
  readout = null,
  error = null,
  inputRef,
  autoComplete,
  autoCapitalize,
  spellcheck,
  onEnter,
  describedBy,
}: TextFieldProps) {
  const id = useId();
  const counter = maxLength === undefined ? null : counterLine(value.length, maxLength);
  const described = [
    readout === null ? null : `${id}-readout`,
    helper === null ? null : `${id}-helper`,
    counter === null ? null : `${id}-counter`,
    error === null ? null : `${id}-error`,
    describedBy ?? null,
  ]
    .filter((part) => part !== null)
    .join(' ');
  return (
    <div class={`text-field${error === null ? '' : ' is-invalid'}`}>
      <label for={id} class="text-field-label">
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        class="text-field-input"
        type="text"
        value={value}
        maxLength={maxLength}
        autocomplete={autoComplete}
        autoCapitalize={autoCapitalize}
        spellcheck={spellcheck}
        aria-invalid={error === null ? undefined : 'true'}
        aria-describedby={described === '' ? undefined : described}
        onInput={(event) => onInput(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || onEnter === undefined) return;
          event.preventDefault();
          onEnter();
        }}
      />
      {readout !== null && (
        <p id={`${id}-readout`} class="text-field-readout" aria-live="polite">
          {readout}
        </p>
      )}
      {helper !== null && (
        <p id={`${id}-helper`} class="text-field-helper">
          {helper}
        </p>
      )}
      {counter !== null && (
        <p id={`${id}-counter`} class="text-field-counter">
          {counter}
        </p>
      )}
      {error !== null && (
        <p id={`${id}-error`} class="text-field-error">
          {error}
        </p>
      )}
    </div>
  );
}
