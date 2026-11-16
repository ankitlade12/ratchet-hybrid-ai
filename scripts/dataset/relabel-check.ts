// RED stub: the exported surface only, so the tests load and fail on their assertions.

export interface BatchRecord {
  readonly id: string;
  readonly text: string;
}

export function checkBatchRecords(_records: unknown): string[] {
  return [];
}

export function renderBatch(_records: readonly BatchRecord[]): string {
  return '';
}

export function checkLabels(_batch: readonly BatchRecord[], _lines: readonly string[]): string[] {
  return [];
}
