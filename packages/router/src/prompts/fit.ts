// Prompt fitting (D-26, WORK-14). Nano takes at most 9,216 tokens per request, and the device budget
// is that cap less an output reserve. A prompt's size is estimated as ceil(chars / 3) over the system
// prompt, the schema text and the prompt together; dividing by 4 underestimates IDs and URLs
// (Pitfall 18). The ladder tries 3 examples, then 2, then 1, and a ticket that no rung fits goes to
// the cloud as too_long_for_device. countTokens is never used: it is unreliable in hybrid mode and
// throws for on-device calls.
export const DEVICE_TOKEN_CAP = 9216;
// Set from measurement (D-26): the largest of spike 001's recorded Nano answers on the dev fixture is
// 59 tokens (T007, 176 characters). The reserve stays at least twice that and never below 512.
export const OUTPUT_RESERVE = 512;
// Each example's cleaned text is capped near this length before it enters a prompt.
export const EXAMPLE_CHAR_CAP = 1500;

const BUDGET = DEVICE_TOKEN_CAP - OUTPUT_RESERVE;
const CUT_MARK = ' …';

// A device prompt with `used` examples; candidates come in ladder order (3, 2, 1, or one zero-shot).
export type DeviceCandidate = { used: number; prompt: string };
export type DeviceFit = { ok: true; used: number; prompt: string } | { ok: false };

// ceil(total characters / 3) over the texts together: never rounded down, and never per text.
// Characters are JavaScript string length, as for every length rule after cleanTicket.
export function estimateTokens(...texts: string[]): number {
  const chars = texts.reduce((total, text) => total + text.length, 0);
  return Math.ceil(chars / 3);
}

// A text of up to EXAMPLE_CHAR_CAP characters is kept. A longer one is cut at the last whitespace
// before EXAMPLE_CHAR_CAP, or at EXAMPLE_CHAR_CAP when no whitespace comes before it, and marked.
export function capExample(text: string): string {
  if (text.length <= EXAMPLE_CHAR_CAP) return text;
  const head = text.slice(0, EXAMPLE_CHAR_CAP);
  const space = head.search(/\s\S*$/);
  return `${(space > 0 ? head.slice(0, space) : head).trimEnd()}${CUT_MARK}`;
}

// The first candidate whose estimate, with the system prompt and the schema text, fits the budget.
export function fitDevicePrompt(
  system: string,
  schemaText: string,
  candidates: readonly DeviceCandidate[],
): DeviceFit {
  const fit = candidates.find(
    (candidate) => estimateTokens(system, schemaText, candidate.prompt) <= BUDGET,
  );
  return fit === undefined ? { ok: false } : { ok: true, used: fit.used, prompt: fit.prompt };
}
