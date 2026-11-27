// RED stub for plan 05-02 Task 2: deliberately wrong, so the tests below fail on their assertions.
import type { ResetPart } from '../core/version-key.ts';
import type { BankFile, BankFileGroup, BankFileTrust } from './format.ts';

export type CurrentKeys = Readonly<Record<BankFileGroup, string>>;

export type TrustFit =
  | { record: BankFileTrust; applies: true }
  | { record: BankFileTrust; applies: false; differs: ResetPart[] };

export function trustFit(_file: Pick<BankFile, 'trust'>, _current: CurrentKeys): TrustFit[] {
  return [];
}

export type RekeyResult =
  | { ok: true; file: BankFile }
  | { ok: false; reason: 'teacher' | 'prompt' };

export function rekeySeed(file: BankFile, _current: CurrentKeys): RekeyResult {
  return { ok: true, file };
}
