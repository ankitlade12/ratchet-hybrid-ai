// The one seam between Ratchet and its team data (Phase 4): Firestore in the app and in the rules
// suite (platform/firestore.ts), or the scripted store in test builds (app/scripted-team.ts). Team
// logic, the recorder's flusher and the dashboard speak only this, so they are tested without
// Firebase and the rules suite runs the app's own modules against the emulator.
//
// Values are flat: numbers, strings, booleans and null, plus two transforms a write may carry,
// `{ $increment: n }` and `{ $serverTime: true }`. Server timestamps read back as epoch ms. Every
// failure rejects with a PortError carrying a code only (Firestore's, such as permission-denied or
// unavailable), never a message or a body.

export type PortScalar = number | string | boolean | null;
export type PortIncrement = { $increment: number };
export type PortServerTime = { $serverTime: true };
export type PortValue = PortScalar | PortIncrement | PortServerTime;

// A document as read: scalars only, timestamps as epoch ms.
export type DocData = Readonly<Record<string, PortScalar>>;
export type DocEntry = { id: string; data: DocData };

export type WriteOp =
  | { op: 'set'; path: string; data: Readonly<Record<string, PortValue>>; merge?: boolean }
  | { op: 'delete'; path: string };

// `__name__` filters on the document ID within the collection (Firestore's documentId()).
export type WhereOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in';
export type Where = readonly [
  field: string,
  op: WhereOp,
  value: PortScalar | readonly PortScalar[],
];

export type Unsubscribe = () => void;

export type TeamDataPort = {
  // The document, or null when it doesn't exist.
  get(path: string): Promise<DocData | null>;
  query(collectionPath: string, where: readonly Where[]): Promise<DocEntry[]>;
  // One atomic batch: every write lands, or none does.
  commit(ops: readonly WriteOp[]): Promise<void>;
  listen(
    path: string,
    next: (data: DocData | null) => void,
    error: (e: PortError) => void,
  ): Unsubscribe;
  listenQuery(
    collectionPath: string,
    where: readonly Where[],
    next: (docs: DocEntry[]) => void,
    error: (e: PortError) => void,
  ): Unsubscribe;
  // A new random document ID in the collection, Firestore's 20-character auto ID.
  newId(collectionPath: string): string;
};

// What every port rejects with: the failure's code, nothing else (errors log codes only).
export class PortError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Team data request failed (${code})`);
    this.name = 'PortError';
    this.code = code;
  }
}

// The code of whatever a port call threw: a PortError's, a Firestore error's, or 'unknown'.
export function portCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'string' && code !== '') return code;
  }
  return 'unknown';
}

export function toPortError(error: unknown): PortError {
  return error instanceof PortError ? error : new PortError(portCode(error));
}

export function isIncrement(value: PortValue): value is PortIncrement {
  return typeof value === 'object' && value !== null && '$increment' in value;
}

export function isServerTime(value: PortValue): value is PortServerTime {
  return typeof value === 'object' && value !== null && '$serverTime' in value;
}

export const increment = (n: number): PortIncrement => ({ $increment: n });
export const SERVER_TIME: PortServerTime = { $serverTime: true };
