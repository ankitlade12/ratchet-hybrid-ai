// A value the payload must never hold; null or undefined until the check that finds it has run.
export type Secret = string | null | undefined;

// A payload holds a secret when its text contains any run of this many of the secret's characters
// in order. A whole-value match alone would miss a cut copy: runCheck keeps the first 64
// characters of a detail string, and an App Check token is several hundred long.
const LEAK_RUN = 8;

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// The first hex characters of the value's SHA-256, through WebCrypto. Never any part of the raw
// value (C-15): the uid and the App Check token appear in results only this way.
export async function hashPrefix(value: string, hexChars = 8): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return toHex(new Uint8Array(digest)).slice(0, hexChars);
}

// Throws when the serialized payload holds any non-empty secret, whole or in part (T-01-25).
export function assertRedacted(payload: unknown, secrets: readonly Secret[]): void {
  const text = JSON.stringify(payload) ?? '';
  for (const secret of secrets) {
    if (secret && holds(text, secret)) throw new Error('diagnostics: payload holds a secret');
  }
}

function holds(text: string, secret: string): boolean {
  if (secret.length <= LEAK_RUN) return text.includes(secret);
  for (let start = 0; start + LEAK_RUN <= secret.length; start += 1) {
    if (text.includes(secret.slice(start, start + LEAK_RUN))) return true;
  }
  return false;
}
