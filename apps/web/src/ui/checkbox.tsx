// Checkbox (04-UI-SPEC §9): a native 16 × 16 checkbox in ink, its label, and a helper below it,
// which the box names in aria-describedby.
import { useId } from 'preact/hooks';
import './controls.css';

export type CheckboxProps = {
  label: string;
  checked: boolean;
  onChange(checked: boolean): void;
  helper?: string | null;
  disabled?: boolean;
  // Inside an inline confirm, Esc on the box picks the safe choice, as on its buttons.
  onEscape?(): void;
};

export function Checkbox({
  label,
  checked,
  onChange,
  helper = null,
  disabled,
  onEscape,
}: CheckboxProps) {
  const id = useId();
  return (
    <div class="checkbox">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-describedby={helper === null ? undefined : `${id}-helper`}
        onChange={(event) => onChange(event.currentTarget.checked)}
        onKeyDown={(event) => {
          if (onEscape === undefined) return;
          event.stopPropagation();
          if (event.key !== 'Escape') return;
          event.preventDefault();
          onEscape();
        }}
      />
      <label for={id}>{label}</label>
      {helper !== null && (
        <p id={`${id}-helper`} class="checkbox-helper">
          {helper}
        </p>
      )}
    </div>
  );
}
