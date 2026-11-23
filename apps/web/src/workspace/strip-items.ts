// RED contract stub for plan 03-07 Task 1: the shape the tests pin, with no behavior yet.
import type { ShellView } from '../app/shell-state.ts';

export type StripTone = 'secondary' | 'ink' | 'caution' | 'critical';
export type StripAction = { kind: 'link'; href: string; label: string };
export type StripItem = {
  id: 'on-device' | 'connectivity' | 'pending';
  text: string;
  tone: StripTone;
  bar: boolean;
  dot: boolean;
  action: StripAction | null;
};
export type StripSurface = 'panel' | 'tab';

export function stripItems(_state: ShellView, _surface: StripSurface): StripItem[] {
  return [];
}
