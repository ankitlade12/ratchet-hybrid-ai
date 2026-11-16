// The privacy rule (Pattern 3, ROUTE-05; threat T-02-16). This is the only place in the router that
// mints a CloudPermit, and a local-only ticket never gets one, so no code path can send its text to
// the cloud: the cloud adapter refuses a call without a permit.
import type { CloudPermit, SendKind } from '../ports.ts';

export type PermitTicket = { ticketId: string; localOnly: boolean };

export function permitCloud(ticket: PermitTicket, kind: SendKind): CloudPermit | null {
  if (ticket.localOnly) return null;
  return { ticketId: ticket.ticketId, kind } as CloudPermit;
}
