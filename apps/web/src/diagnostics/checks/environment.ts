import type { EmbedWindow, Surface } from '../../platform/embed.ts';
import type { CheckOutcome } from '../run.ts';

// The Prompt API's read-only availability probe, as the LanguageModel global exposes it.
export type PromptApiProbe = {
  availability(options: LanguageModelCreateCoreOptions): Promise<Availability>;
};
export type OnDeviceAnswer = { text: string; inferenceSource: string | null };
export type PromptApiDeps = {
  languageModel: PromptApiProbe | undefined;
  generate: () => Promise<OnDeviceAnswer>;
  now?: () => number;
};

// RED stub with spike 002's on-device step: it calls the model whatever the global and the
// availability say.
export async function checkPromptApi({
  languageModel,
  generate,
}: PromptApiDeps): Promise<CheckOutcome> {
  const answer = await generate();
  return {
    ok: answer.inferenceSource === 'on_device',
    detail: { lmType: typeof languageModel, inferenceSource: answer.inferenceSource },
  };
}

// RED stub with spike 002's context step: embedded or not.
export function checkFramedBy(surface: Surface, win: EmbedWindow = window): CheckOutcome {
  return { ok: true, detail: { surface, framedBy: win.self === win.top ? 'top' : 'embedded' } };
}
