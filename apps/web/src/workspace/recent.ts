// RED stub (plan 03-05 Task 3).
import type { WorkspaceView } from './view-model.ts';

export const RECENT_LIMIT = 10;

export type RecentRow = {
  id: string;
  title: string;
  urgency: string | null;
  urgencyHigh: boolean;
  state: string;
  line2: string;
  removed: boolean;
  at: number;
};

export type RecentTicket = { view: WorkspaceView; purged: boolean };

export function recentRow(ticket: RecentTicket): RecentRow {
  return {
    id: '',
    title: '',
    urgency: null,
    urgencyHigh: false,
    state: '',
    line2: '',
    removed: false,
    at: ticket.view.createdAt - ticket.view.createdAt,
  };
}

export function recentRows(
  _tickets: readonly RecentTicket[],
  _currentId: string | null,
  _limit = RECENT_LIMIT,
): RecentRow[] {
  return [];
}
