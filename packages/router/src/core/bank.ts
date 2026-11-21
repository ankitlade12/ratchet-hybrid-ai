import type { BankEntry } from '../ports.ts';
import type { TriageAnswer } from '../prompts/taxonomy.ts';

export const AUTO_EXCLUDE_MIN = 3;
export const AUTO_EXCLUDE_RATIO = 0.5;

export function shouldAutoExclude(entry: Pick<BankEntry, 'agreeCount' | 'disagreeCount'>): boolean {
  return (
    entry.disagreeCount >= AUTO_EXCLUDE_MIN &&
    entry.disagreeCount / (entry.agreeCount + entry.disagreeCount) >= AUTO_EXCLUDE_RATIO
  );
}

export function bankEntryFor(input: {
  ticketId: string;
  cleaned: string;
  label: TriageAnswer;
  source: BankEntry['source'];
  version: string;
  flagged: boolean;
  at: number;
  previous?: BankEntry;
}): BankEntry {
  const previous = input.previous;
  return {
    id: previous?.id ?? input.ticketId,
    ticketId: input.ticketId,
    task: 'triage',
    inputText: input.cleaned,
    output: { ...input.label },
    source: input.source,
    version: input.version,
    createdAt: previous?.createdAt ?? input.at,
    uses: previous?.uses ?? 0,
    agreeCount: previous?.agreeCount ?? 0,
    disagreeCount: previous?.disagreeCount ?? 0,
    excluded: input.flagged || (previous?.excluded ?? false),
  };
}
