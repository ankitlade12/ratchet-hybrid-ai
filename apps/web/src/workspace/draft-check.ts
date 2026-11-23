// The draft check before Copy (D-12, Pitfall 10; UI-SPEC W11). Contract stub for plan 03-13's RED
// step: the flags, their words and the Copy anyway question come in the GREEN step.

export type DraftFlagKind = 'placeholder' | 'url' | 'email' | 'phone';
export type DraftFlag = { kind: DraftFlagKind; text: string; start: number; end: number };

export const PLACEHOLDER_PATTERN = /\[[^[\]\n]{1,60}\]/g;

export function draftFlags(_draftText: string, _ticketText: string): DraftFlag[] {
  return [];
}

export function flagLabel(_flag: DraftFlag): string {
  return '';
}

export function copyQuestion(_flags: readonly DraftFlag[]): string {
  return '';
}

export function flagsKey(_flags: readonly DraftFlag[]): string {
  return '';
}
