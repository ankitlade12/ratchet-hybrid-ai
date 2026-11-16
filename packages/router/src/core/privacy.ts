// RED stub: the contract's name only.
import type { CloudPermit, SendKind } from '../ports.ts';

export type PermitTicket = { ticketId: string; localOnly: boolean };

export function permitCloud(_ticket: PermitTicket, _kind: SendKind): CloudPermit | null {
  return null;
}
