import type { Messiness } from './specs.ts';

// The signature lines a `signature` ticket carries after its `-- ` line: a club and a tagline,
// naming no person and no phone number.
export const SIGNATURE_LINES = [
  'Pine Hollow Paddling Club',
  'Out on the water most weekends',
] as const;

export type AssembleInput = {
  body: string;
  earlier: string;
  kind: Messiness | null;
  customerName: string;
  long?: { subject: string; targetChars: number; seed: number };
};

// RED stubs (plan 02-01 Task 2): the deterministic assembler replaces them in the GREEN commit.
export function assembleRaw(input: AssembleInput): string {
  return input.body;
}

export function longFiller(_seed: number, _minChars: number): string {
  return '';
}
