// RED stub (plan 02-03 Task 1): the contract only. GREEN replaces every body.

export type InjectionPattern = { id: string; re: RegExp };
export type InjectionResult = { flagged: boolean; patterns: string[] };

export const INJECTION_PATTERNS: readonly InjectionPattern[] = [];

export function detectInjection(_rawText: string): InjectionResult {
  return { flagged: false, patterns: [] };
}
