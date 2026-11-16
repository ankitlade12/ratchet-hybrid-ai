// A value the payload must never hold; null or undefined until the check that finds it has run.
export type Secret = string | null | undefined;

// RED stub with spike 002's behavior: it shows the start of the raw value (C-15) and guards
// nothing.
export async function hashPrefix(value: string, hexChars = 8): Promise<string> {
  return value.slice(0, hexChars);
}

export function assertRedacted(_payload: unknown, _secrets: readonly Secret[]): void {}
