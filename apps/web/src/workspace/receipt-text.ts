// RED stub: the contract only; plan 03-04 Task 1 implements it.
import type { Availability, SendKind } from '@ratchet/router';
import type { TrustNumbers } from './trust-numbers.ts';
import type { WorkspaceView } from './view-model.ts';

export type ReceiptPolicy = {
  tau: number;
  window: number;
  cloudDeadlineMs: number;
  shadowRate: number;
};

export type ReceiptInput = {
  view: WorkspaceView;
  policy: ReceiptPolicy;
  online: boolean;
  adapterKind: 'live' | 'scripted' | null;
  availability: Availability | 'checking' | null;
};

export type Line3 = {
  whisker: TrustNumbers | null;
  text: string;
  tags: string[];
  help: 'trust' | 'unverified' | null;
};

export type ReceiptLines = {
  line1: { dot: 'device' | 'cloud' | null; text: string };
  line2: { text: string; help: 'double-check' | null };
  line3: Line3;
};

export type LedgerKind = SendKind | 'draft';

export function receiptLines(_input: ReceiptInput): ReceiptLines {
  return {
    line1: { dot: null, text: '' },
    line2: { text: '', help: null },
    line3: { whisker: null, text: '', tags: [], help: null },
  };
}

export function line3Text(_line3: Line3): string {
  return '';
}

export function receiptSentence(_lines: ReceiptLines): string {
  return '';
}

export function kindsPhrase(_kinds: readonly LedgerKind[]): string {
  return '';
}
