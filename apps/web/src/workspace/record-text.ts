// RED stub: the record card's words, not yet written.
import type { FieldKey } from '@ratchet/router';
import type { WorkspaceView } from './view-model.ts';

export type UrgencyTone = 'plain' | 'high' | 'flagged';
export type UrgencyChipText = {
  label: string;
  spoken: string;
  caption: string | null;
  tone: UrgencyTone;
  sortsHigh: boolean;
};
export type NoAnswerAction = {
  label: string;
  does: 'retriage' | 'reload';
  style: 'text' | 'button';
};
export type NoAnswerBlock = {
  kind: 'waiting' | 'no-answer' | 'local-only' | 'nano-failed' | 'interrupted';
  title: string;
  body: string;
  action: NoAnswerAction | null;
  tone: 'neutral' | 'caution' | 'critical';
};
export type MetaText = { review: string; copied: string | null };

export function urgencyChip(_view: WorkspaceView): UrgencyChipText | null {
  return null;
}

export function noAnswerBlock(_view: WorkspaceView): NoAnswerBlock | null {
  return null;
}

export function metaText(_view: WorkspaceView, _now: number): MetaText {
  return { review: '', copied: null };
}

export function bankNote(_view: WorkspaceView): string | null {
  return null;
}

export function fieldName(_key: FieldKey, _value: string): string {
  return '';
}
