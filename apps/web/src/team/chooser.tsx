// T3, the chooser (04-UI-SPEC §12 T3; the team brief's "the next task leads"): "Create a team" or
// "Join a team" as two ChoiceCards, with the chosen task's steps under the chosen card. Nothing is
// chosen on arrival unless the URL picked a task (?join= or ?task=create).
import type { ComponentChildren, Ref } from 'preact';
import { ChoiceCards } from '../ui/choice-cards.tsx';
import { CHOOSER_LEGEND, CREATE_CARD, JOIN_CARD } from './team-text.ts';

export type TeamTask = 'create' | 'join';

const OPTIONS = [
  { value: 'create', ...CREATE_CARD },
  { value: 'join', ...JOIN_CARD },
] as const;

export type ChooserProps = {
  task: TeamTask | null;
  onTask(task: TeamTask): void;
  // The chosen task's steps.
  children?: ComponentChildren;
  legendRef?: Ref<HTMLLegendElement>;
};

export function Chooser({ task, onTask, children, legendRef }: ChooserProps) {
  return (
    <ChoiceCards
      legend={CHOOSER_LEGEND}
      options={OPTIONS}
      value={task}
      onChange={onTask}
      detail={children}
      legendRef={legendRef}
    />
  );
}
