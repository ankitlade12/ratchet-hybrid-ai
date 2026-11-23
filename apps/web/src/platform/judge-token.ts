// RED contract stub for plan 03-07 Task 2: the shape the tests pin, with no behavior yet.
export const JUDGE_TOKEN_KEY = 'ratchet:judge-token';

export type KeyNames = Pick<Storage, 'length' | 'key'>;

export function hasJudgeToken(_storage?: KeyNames | null): boolean {
  return false;
}
