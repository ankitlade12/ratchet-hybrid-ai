// RED stub (plan 02-03 Task 1): the contract only. GREEN replaces every body.

export type CapturedError = {
  tier: 'device' | 'cloud';
  name: string;
  code?: string;
  status?: number;
  message: string;
};

export type RecordingKeyParts = {
  task: string;
  tier: 'device' | 'cloud';
  modelId: string;
  schemaVersion: string;
  options: unknown;
  prompt: string;
};

export type RecordingRecord = {
  v: 1;
  key: string;
  run: string;
  task: string;
  tier: 'device' | 'cloud';
  modelId: string;
  schemaVersion: string;
  promptHash: string;
  text: string;
  chunks: { atMs: number; delta: string }[];
  firstChunkMs: number | null;
  categoryMs: number | null;
  doneMs: number;
  inferenceSource: 'on_device' | 'in_cloud' | null;
  finishReason: string | null;
  usage: { promptTokens: number; outputTokens: number; thoughtTokens: number } | null;
  error: CapturedError | null;
  cleanedHash: string;
  at: string;
};

export async function sha256Hex(_text: string): Promise<string> {
  return '';
}

export function canonicalJson(_value: unknown): string {
  return '';
}

export async function recordingKey(_parts: RecordingKeyParts): Promise<string> {
  return '';
}

export function parseRecords(_jsonl: string): Map<string, RecordingRecord> {
  return new Map();
}
