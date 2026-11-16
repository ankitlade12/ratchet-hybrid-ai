// The hashing shared by prompts and recordings, the D-41 recording key and the record shape the
// overnight harness writes and the Node replay reads. Web Crypto is the same in Chrome and Node 24,
// so the record page and the replay compute the same key for the same request. Hashes are taken
// over the UTF-8 bytes of the exact strings: nothing is normalized after cleaning.

// A model failure reduced to plain data (D-20): what the live adapter throws, what a record stores
// and what classifyError reads. Messages have any key= value redacted before they get here.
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

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// JSON with every object's keys sorted (by UTF-16 code unit) and arrays kept in order. The value
// first takes its JSON form, so undefined properties, toJSON and non-finite numbers behave exactly
// as JSON.stringify treats them.
export function canonicalJson(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError('canonicalJson: the value has no JSON form');
  return render(JSON.parse(json));
}

function render(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(render).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const members = Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${render(object[key])}`);
    return `{${members.join(',')}}`;
  }
  return JSON.stringify(value);
}

// D-41: sha256 of task | tier | modelId | schemaVersion | options | prompt. The first four parts
// may not hold a `|` and canonical JSON has none outside its strings, so the join is unambiguous.
export async function recordingKey(parts: RecordingKeyParts): Promise<string> {
  for (const name of ['task', 'tier', 'modelId', 'schemaVersion'] as const) {
    if (parts[name].includes('|')) throw new TypeError(`recordingKey: ${name} may not contain |`);
  }
  return sha256Hex(
    [
      parts.task,
      parts.tier,
      parts.modelId,
      parts.schemaVersion,
      canonicalJson(parts.options),
      parts.prompt,
    ].join('|'),
  );
}

// One record per line. Blank lines are skipped and the first record of a duplicated key wins, so a
// resumed run that re-appended a key replays what was recorded first.
export function parseRecords(jsonl: string): Map<string, RecordingRecord> {
  const records = new Map<string, RecordingRecord>();
  for (const [index, line] of jsonl.split('\n').entries()) {
    if (line.trim() === '') continue;
    const record = JSON.parse(line) as Partial<RecordingRecord> | null;
    if (record?.v !== 1 || typeof record.key !== 'string') {
      throw new Error(`parseRecords: line ${index + 1} is not a version 1 record with a key`);
    }
    if (!records.has(record.key)) records.set(record.key, record as RecordingRecord);
  }
  return records;
}
