// The draft receipt and its explainer (UI-SPEC W11; D-09, D-11). Contract stub for plan 03-13's
// Task 2 RED step: the lines, the sentence form and the explainer come in the GREEN step.
import type { TrustNumbers } from './trust-numbers.ts';
import type { WorkspaceView } from './view-model.ts';

export const DRAFT_WATCHDOG_SECONDS = 45;

export type DraftLine = { dot: 'device' | 'cloud' | null; text: string };

export type DraftReceiptInput = {
  view: WorkspaceView;
  scripted: boolean;
  trust: { n: number; agree: number; bound: number } | null;
  policy: { tau: number; window: number };
  nano: boolean;
};

export type DraftReceiptLines = {
  line1: DraftLine | null;
  line2: string | null;
  line3: { whisker: TrustNumbers; text: string } | null;
};

export function draftReceiptLines(_input: DraftReceiptInput): DraftReceiptLines {
  return { line1: null, line2: null, line3: null };
}

export function draftSentence(_lines: DraftReceiptLines): string {
  return '';
}

export function draftExplain(
  _view: WorkspaceView,
  _policy: { draftHeavyEditRatio: number },
): { route: string | null; trust: string } {
  return { route: null, trust: '' };
}
