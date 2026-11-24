// SegmentedControl (04-UI-SPEC §9, the dashboard's range): a <fieldset> whose legend names the
// choice (visually hidden) around native radios, drawn as one outlined strip of segments. The chosen
// segment is filled with ink, as a final chip is (solid means chosen); arrows move between the
// radios, as the browser's own radio group does. Labels go in as text only.
import './segmented-control.css';

export type SegmentedOption<T extends string | number> = { value: T; label: string };

export type SegmentedControlProps<T extends string | number> = {
  legend: string;
  // The radio group's name, unique on the page.
  name: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange(value: T): void;
};

export function SegmentedControl<T extends string | number>({
  legend,
  name,
  options,
  value,
  onChange,
}: SegmentedControlProps<T>) {
  return (
    <fieldset class="segmented">
      <legend class="visually-hidden">{legend}</legend>
      {options.map((option) => (
        <label
          key={String(option.value)}
          class={option.value === value ? 'segmented-option is-checked' : 'segmented-option'}
        >
          <input
            type="radio"
            class="segmented-input"
            name={name}
            value={String(option.value)}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
