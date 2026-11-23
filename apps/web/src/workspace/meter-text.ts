// RED stub: the contract only; plan 03-04 Task 1 implements it.
import type { Availability, TrustSnapshot } from '@ratchet/router';
import type { TrustNumbers } from './trust-numbers.ts';
import type { WorkspaceView } from './view-model.ts';

export type MeterInput = {
  view: WorkspaceView;
  snapshot: Pick<TrustSnapshot, 'bound' | 'n' | 'agree' | 'demoted'> | null;
  policy: { tau: number; window: number };
  availability: Availability | 'checking' | null;
  download?: number | null;
  resetCause?: string | null;
};

export type MeterLines = {
  title: string;
  whisker: TrustNumbers | null;
  demoted: boolean;
  lines: string[];
  action: { label: string; href: string } | null;
  outcome: string | null;
};

export function meterLines(_input: MeterInput): MeterLines {
  return { title: '', whisker: null, demoted: false, lines: [], action: null, outcome: null };
}
