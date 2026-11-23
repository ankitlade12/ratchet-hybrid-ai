// RED contract stub for plan 03-07 Task 2: the shape the tests pin, with no behavior yet.
import type { ShellView } from '../app/shell-state.ts';

export type NoticeTone = 'critical' | 'caution' | 'neutral';
export type NoticeId =
  | 'app-check'
  | 'app-check-stuck'
  | 'storage-blocked'
  | 'storage-blocking'
  | 'storage-unavailable'
  | 'workspace-failed'
  | 'cloud-busy'
  | 'cloud-paused'
  | 'update'
  | 'unknown-sample'
  | 'empty-handoff'
  | 'handoff';
export type NoticeAction = 'reload' | 'update' | 'dismiss';
export type Notice = {
  id: NoticeId;
  tone: NoticeTone;
  first: string;
  rest: string | null;
  note: string | null;
  action: NoticeAction | null;
  announce: 'assertive' | 'polite' | null;
};
export type StartNotice = 'unknown-sample' | 'empty-handoff' | 'handoff';
export type NoticeState = ShellView & {
  judgeToken: boolean;
  updateOpened: boolean;
  updateFailed: boolean;
  workspaceFailed: boolean;
  start: readonly StartNotice[];
};

export function shellNotices(_state: NoticeState, _ticketReviewed: boolean | null): Notice[] {
  return [];
}
