import type { Urgency } from '../../packages/router/src/prompts/taxonomy.ts';
import type { BatchRecord } from './relabel-check.ts';
import type { ChangeCounts, DatasetTicket, RelabelLog } from './validate.ts';

// Merges the two blind relabel batches (D-33) into the released dataset (D-34). RED stub: the
// contract only.
//
//   node scripts/dataset/apply-relabel.ts [--work .work/dataset] [--out apps/web/public/datasets]

export const LABELER = 'Claude (blind: ticket ID and cleaned text only, V2 rubric)';

export type PreTicket = DatasetTicket & {
  cleanedHash: string;
  adjusted: string[];
  attempts: number;
};
export type PreFile = {
  generatedAt: string;
  generator: string;
  thinking: string;
  seed: number;
  tickets: PreTicket[];
};
export type Label = { id: string; urgency: Urgency; reason: string };
export type ReleaseFile = {
  name: string;
  version: 1;
  license: 'Apache-2.0';
  generatedAt: string;
  generator: string;
  thinking: string;
  seed: number;
  relabeled: true;
  labeler: string;
  tickets: PreTicket[];
};
export type Release = { stream: ReleaseFile; frozen: ReleaseFile; log: RelabelLog };

const NONE: ChangeCounts = { total: 0, changed: 0, rate: 0 };

export function applyRelabel(
  pre: { stream: PreFile; frozen: PreFile },
  _labels: readonly Label[],
  _batches: readonly BatchRecord[],
): Release {
  const empty = (name: string, file: PreFile): ReleaseFile => ({
    name,
    version: 1,
    license: 'Apache-2.0',
    generatedAt: file.generatedAt,
    generator: file.generator,
    thinking: file.thinking,
    seed: file.seed,
    relabeled: true,
    labeler: LABELER,
    tickets: [],
  });
  return {
    stream: empty('ratchet-tickets-300', pre.stream),
    frozen: empty('frozen-30', pre.frozen),
    log: {
      labeler: LABELER,
      rubric: 'V2',
      changed: [],
      counts: NONE,
      bySet: { stream: NONE, frozen: NONE },
    },
  };
}
