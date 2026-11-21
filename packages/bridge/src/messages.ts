import { EXTENSION_ORIGIN, HOSTED_ORIGIN } from './origins.ts';

export const PROTOCOL_VERSION = 1;
export const MAX_HANDOFF_TEXT = 20_000;
export const MAX_ID_LENGTH = 64;
export const MAX_OPEN_OUTCOMES = 20;
const MAX_SHORTCUT_LENGTH = 32;
const MAX_ERROR_LENGTH = 64;
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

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

type Fields = Record<string, unknown>;

export function isAllowedOrigin(origin: string): origin is AllowedOrigin {
  return origin === HOSTED_ORIGIN || origin === EXTENSION_ORIGIN;
}

// Returns a fresh message holding only the contract's fields, and only when it comes from the
// expected peer (an allowed origin and the exact source window) with an expected type and valid,
// bounded fields. Any mismatch returns null; parse never throws.
export function parse(
  event: { origin: string; source: unknown; data: unknown },
  expect: { origin: AllowedOrigin; source: unknown; types: readonly MessageType[] },
): BridgeMessage | null {
  if (!isAllowedOrigin(expect.origin) || event.origin !== expect.origin) return null;
  if (event.source !== expect.source) return null;
  const message = read(event.data);
  return message !== null && expect.types.includes(message.type) ? message : null;
}

// Checked at run time too, so untyped callers can never post to '*' or any other origin.
export function post(
  target: { postMessage(message: unknown, targetOrigin: string): void },
  message: BridgeMessage,
  targetOrigin: AllowedOrigin,
): void {
  if (!isAllowedOrigin(targetOrigin)) throw new Error('bridge: targetOrigin not allowed');
  target.postMessage(message, targetOrigin);
}

function read(data: unknown): BridgeMessage | null {
  if (!isFields(data) || data.v !== PROTOCOL_VERSION) return null;
  switch (data.type) {
    case 'ratchet/ready':
      return readReady(data);
    case 'ratchet/handoff':
      return readHandoff(data);
    case 'ratchet/ack':
      return readAck(data);
    case 'ratchet/shell-facts':
      return readShellFacts(data);
    default:
      return null;
  }
}

function readReady({ protocols }: Fields): ReadyMessage | null {
  if (!Array.isArray(protocols) || !protocols.every((p) => Number.isInteger(p))) return null;
  return { v: PROTOCOL_VERSION, type: 'ratchet/ready', protocols: [...protocols] };
}

function readHandoff({ id, text, at, via }: Fields): HandoffMessage | null {
  if (!isId(id) || !isHandoffText(text) || !isFiniteNumber(at) || !isSelectionRead(via)) {
    return null;
  }
  return { v: PROTOCOL_VERSION, type: 'ratchet/handoff', id, text, at, via };
}

function readAck({ id }: Fields): AckMessage | null {
  return isId(id) ? { v: PROTOCOL_VERSION, type: 'ratchet/ack', id } : null;
}

function readShellFacts({ facts }: Fields): ShellFactsMessage | null {
  if (!isFields(facts)) return null;
  const { extensionId, hostPermission, panelLoadedAt, shortcut, opens, onOpenedCount, panelLoads } =
    facts;
  if (typeof extensionId !== 'string' || !EXTENSION_ID_PATTERN.test(extensionId)) return null;
  if (typeof hostPermission !== 'boolean' || !isFiniteNumber(panelLoadedAt)) return null;
  if (typeof shortcut !== 'string' || shortcut.length > MAX_SHORTCUT_LENGTH) return null;
  if (!isCount(onOpenedCount) || !isCount(panelLoads)) return null;
  if (!Array.isArray(opens) || opens.length > MAX_OPEN_OUTCOMES) return null;
  const outcomes: OpenOutcome[] = [];
  for (const open of opens) {
    const outcome = readOpen(open);
    if (outcome === null) return null;
    outcomes.push(outcome);
  }
  return {
    v: PROTOCOL_VERSION,
    type: 'ratchet/shell-facts',
    facts: {
      extensionId,
      hostPermission,
      panelLoadedAt,
      shortcut,
      opens: outcomes,
      onOpenedCount,
      panelLoads,
    },
  };
}

function readOpen(value: unknown): OpenOutcome | null {
  if (!isFields(value)) return null;
  const { trigger, ok, error, at, hostPermission, via, lines } = value;
  if (trigger !== 'menu' && trigger !== 'command') return null;
  if (typeof ok !== 'boolean' || typeof hostPermission !== 'boolean') return null;
  if (!isErrorCode(error) || !isFiniteNumber(at) || !isSelectionRead(via)) return null;
  if (!isCount(lines) || lines > MAX_HANDOFF_TEXT + 1) return null;
  return { trigger, ok, error, at, hostPermission, via, lines };
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

function isHandoffText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_HANDOFF_TEXT;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isSelectionRead(value: unknown): value is SelectionRead {
  return value === 'executeScript' || value === 'selectionText';
}

function isErrorCode(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= MAX_ERROR_LENGTH);
}
