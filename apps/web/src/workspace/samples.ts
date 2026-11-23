// RED stub (plan 03-05 Task 2).
export type SampleId =
  | 'charged-twice'
  | 'missing-order'
  | 'messy-thread'
  | 'every-field'
  | 'product-question';

export type Sample = { id: SampleId; subject: string; caption: string; text: string };

export const SAMPLES: readonly Sample[] = [];

export function sampleById(_id: string): Sample | undefined {
  return undefined;
}
