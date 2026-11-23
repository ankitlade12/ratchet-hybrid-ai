import type { TicketSnapshot } from '../ports.ts';

// What a ticket store keeps when an instance saves a ticket's snapshot (D-13, D-23; code review
// CR-01). Several instances save one ticket's snapshot (the tab, the side panel, a page that ran a
// job for the ticket), and one may still hold the ticket as it was before another's save. So a save
// never moves the ticket back a revision, and never turns Local only off: Local only is sticky per
// ticket, across revisions. `localOnly` is what the store knows of it besides the snapshots (the
// row's Local only time). Otherwise the save is kept as it is.
export function mergeSnapshot(
  stored: TicketSnapshot | null | undefined,
  saved: TicketSnapshot,
  localOnly = false,
): TicketSnapshot {
  const kept = stored != null && stored.revision > saved.revision ? stored : saved;
  const sticky = localOnly || saved.input.localOnly || stored?.input.localOnly === true;
  return sticky && !kept.input.localOnly
    ? { ...kept, input: { ...kept.input, localOnly: true } }
    : kept;
}
