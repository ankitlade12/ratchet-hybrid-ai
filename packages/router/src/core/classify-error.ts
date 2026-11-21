import type { ReasonCode } from '../events.ts';
import type { CapturedError } from '../ports.ts';

export type CallOutcome = 'agree' | 'disagree' | 'unavailable' | 'bug';
export type ErrorContext = { superseded: boolean; forCheck: boolean };
export type ErrorClassification = {
  outcome: 'unavailable' | 'bug'; reason: ReasonCode; row: number; late: boolean;
  backoff: 'none' | 'short' | 'long'; retry: boolean; shedShadow: boolean; checkFailed: boolean;
};
export const ERROR_ROWS = [];
export function classifyError(_err: CapturedError, _ctx: ErrorContext): ErrorClassification {
  return { outcome: 'unavailable', reason: 'cloud_unavailable', row: 11, late: false,
    backoff: 'none', retry: false, shedShadow: false, checkFailed: false };
}
