import { allLocalTokens } from './lib/appcheck-tokens.ts';

export type TextRule = { name: 'literal-assignment' | 'literal-key'; pattern: RegExp };
export type Finding = { file: string; rule: TextRule['name'] | 'known-token' | 'unscanned' };
export type ScanResult = { findings: Finding[]; files: number };

// RED stub: no rules, a scan that reads nothing, and a CLI that passes vacuously (Pitfall 15).
export const GATE_RULES: readonly TextRule[] = [];

export function scan(_dirs: readonly string[], _knownTokens: Iterable<string>): ScanResult {
  return { findings: [], files: 0 };
}

if (import.meta.main) {
  allLocalTokens();
}
