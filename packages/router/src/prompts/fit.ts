// RED stub (plan 02-09 Task 1): the contract only. GREEN replaces every body.
export const DEVICE_TOKEN_CAP = 9216;
export const OUTPUT_RESERVE = 512;
export const EXAMPLE_CHAR_CAP = 1500;

export type DeviceCandidate = { used: number; prompt: string };
export type DeviceFit = { ok: true; used: number; prompt: string } | { ok: false };

export function estimateTokens(..._texts: string[]): number {
  return 0;
}

export function capExample(text: string): string {
  return text;
}

export function fitDevicePrompt(
  _system: string,
  _schemaText: string,
  _candidates: readonly DeviceCandidate[],
): DeviceFit {
  return { ok: false };
}
