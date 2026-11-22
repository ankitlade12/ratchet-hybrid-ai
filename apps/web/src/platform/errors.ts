// What a failure may print: an error's code when it is a non-empty string, else its name, never
// the thrown value or its message, which can carry ticket text, tokens or response bodies (Phase 1
// decisions 117 and 126).
export function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('code' in error && typeof error.code === 'string' && error.code !== '') return error.code;
    if ('name' in error && typeof error.name === 'string' && error.name !== '') return error.name;
  }
  return 'unknown';
}

// One console line for a failure: where it happened and its code or name.
export function reportFailure(where: string, error: unknown): void {
  console.error(`Ratchet: ${where} failed (${errorCode(error)})`);
}
