import type { EXTENSION_ORIGIN, HOSTED_ORIGIN } from './origins.ts';

export const PROTOCOL_VERSION = 1;
export const MAX_HANDOFF_TEXT = 20_000;
export const MAX_ID_LENGTH = 64;
export const MAX_OPEN_OUTCOMES = 20;

export type AllowedOrigin = typeof HOSTED_ORIGIN | typeof EXTENSION_ORIGIN;

type SelectionRead = 'executeScript' | 'selectionText';

export type ReadyMessage = {
  v: typeof PROTOCOL_VERSION;
  type: 'ratchet/ready';
  protocols: number[];
};

export type HandoffMessage = {
  v: typeof PROTOCOL_VERSION;
  type: 'ratchet/handoff';
  id: string;
  text: string;
  at: number;
  via: SelectionRead;
};

export type AckMessage = { v: typeof PROTOCOL_VERSION; type: 'ratchet/ack'; id: string };

export type OpenOutcome = {
  trigger: 'menu' | 'command';
  ok: boolean;
  error: string | null;
  at: number;
  hostPermission: boolean;
  via: SelectionRead;
  lines: number;
};

export type ShellFacts = {
  extensionId: string;
  hostPermission: boolean;
  panelLoadedAt: number;
  shortcut: string;
  opens: OpenOutcome[];
  onOpenedCount: number;
  panelLoads: number;
};

export type ShellFactsMessage = {
  v: typeof PROTOCOL_VERSION;
  type: 'ratchet/shell-facts';
  facts: ShellFacts;
};

export type BridgeMessage = ReadyMessage | HandoffMessage | AckMessage | ShellFactsMessage;

export type MessageType = BridgeMessage['type'];

// RED stub: the spike's unchecked behavior (any origin, any shape, any target). GREEN replaces it.
export function parse(
  event: { origin: string; source: unknown; data: unknown },
  _expect: { origin: AllowedOrigin; source: unknown; types: readonly MessageType[] },
): BridgeMessage | null {
  return event.data as BridgeMessage;
}

export function post(
  target: { postMessage(message: unknown, targetOrigin: string): void },
  message: BridgeMessage,
  targetOrigin: AllowedOrigin,
): void {
  target.postMessage(message, targetOrigin);
}

export function isAllowedOrigin(origin: string): origin is AllowedOrigin {
  return origin.length >= 0;
}
