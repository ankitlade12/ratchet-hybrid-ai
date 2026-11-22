// RED stub: the D-19 decisions, not yet built.
import type { FieldKey, FinalizeDecision, Urgency } from '@ratchet/router';
import type { WorkspaceView } from './view-model.ts';

export type Correction = { key: 'category' | 'urgency' | FieldKey; value: string };

export function needsUrgencyChoice(_view: WorkspaceView): boolean {
  return false;
}

export function shownUrgency(_view: WorkspaceView): Urgency | null {
  return null;
}

export function confirmDecision(
  _view: WorkspaceView,
  _chosenUrgency: Urgency | null,
  _at: number,
): FinalizeDecision | null {
  return null;
}

export function correctionDecision(
  _view: WorkspaceView,
  _change: Correction,
  _at: number,
): FinalizeDecision | null {
  return null;
}

export function copyDecision(
  _view: WorkspaceView,
  _at: number,
  _minDwellMs: number,
): FinalizeDecision | null {
  return null;
}
