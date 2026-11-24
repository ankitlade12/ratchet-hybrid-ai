// ChoiceCards (04-UI-SPEC §9): a fieldset of square cards, each a label around a visually hidden
// radio, so the arrows move between them and Tab reaches the checked one. None is checked on arrival
// unless the URL picks one; the unchosen card stays full size. The chosen card's detail (the task's
// next step) follows it in the DOM, so it sits under the chosen card in the panel and below both
// cards in a wide column, and Tab goes from the chosen card into its task.
import type { ComponentChildren, Ref } from 'preact';
import { Fragment } from 'preact';
import { useId } from 'preact/hooks';
import './controls.css';

export type ChoiceOption<T extends string> = { value: T; title: string; description: string };

export type ChoiceCardsProps<T extends string> = {
  legend: string;
  options: readonly ChoiceOption<T>[];
  value: T | null;
  onChange(value: T): void;
  // What follows the checked card.
  detail?: ComponentChildren;
  // The legend takes focus after leaving a team (§16).
  legendRef?: Ref<HTMLLegendElement>;
};

function CheckGlyph() {
  return (
    <svg class="choice-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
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

export function ChoiceCards<T extends string>({
  legend,
  options,
  value,
  onChange,
  detail,
  legendRef,
}: ChoiceCardsProps<T>) {
  const name = useId();
  return (
    <fieldset class="choice-cards">
      <legend ref={legendRef} class="choice-legend" tabIndex={-1}>
        {legend}
      </legend>
      <div class={`choice-grid${value === null ? '' : ` is-${value}`}`}>
        {options.map((option, index) => {
          const checked = option.value === value;
          return (
            <Fragment key={option.value}>
              <label class={`choice-card is-option-${index + 1}${checked ? ' is-checked' : ''}`}>
                <input
                  type="radio"
                  class="visually-hidden"
                  name={name}
                  value={option.value}
                  checked={checked}
                  onChange={() => onChange(option.value)}
                />
                <span class="choice-title">
                  {option.title}
                  {checked && <CheckGlyph />}
                </span>
                <span class="choice-description">{option.description}</span>
              </label>
              {checked && detail !== undefined && <div class="choice-detail">{detail}</div>}
            </Fragment>
          );
        })}
      </div>
    </fieldset>
  );
}
