// RED stub (plan 03-01 Task 3): exits 0 for any input, so the behavior tests fail on their
// assertions rather than on a missing file. The implementation replaces it.
export function main(_args: readonly string[]): number {
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
