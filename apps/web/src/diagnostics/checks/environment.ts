import { GoogleAIBackend, getAI, getGenerativeModel, InferenceMode } from 'firebase/ai';
import type { FirebaseApp } from 'firebase/app';
import type { EmbedWindow, Surface } from '../../platform/embed.ts';
import { type CheckOutcome, withTimeout } from '../run.ts';

// English input and output, as the Prompt API and the on-device model are validated in English.
const ENGLISH = [{ type: 'text' as const, languages: ['en'] }];
const PROMPT = 'Reply with the single word: ready';

// D-15 check 8: the web side of "every panel open is a fresh page load". The shell facts add the
// load and open counts.
export function checkFreshLoad(): CheckOutcome {
  const entry = performance.getEntriesByType('navigation')[0];
  const navigationType = entry instanceof PerformanceNavigationTiming ? entry.type : 'unknown';
  return {
    ok: navigationType !== 'unknown',
    detail: {
      navigationType,
      timeOrigin: Math.round(performance.timeOrigin),
      swControlled: navigator.serviceWorker?.controller != null,
    },
  };
}

// D-15 check 9, its positive half: if the panel's payload arrives, the panel framed the app.
// A frame on any origin but the pinned extension's is a fail.
export function checkFramedBy(surface: Surface, win: EmbedWindow = window): CheckOutcome {
  const framedBy = win.self === win.top ? 'top' : (win.location.ancestorOrigins?.[0] ?? null);
  return { ok: surface !== 'other', detail: { surface, framedBy } };
}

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

// The real dependencies: the page's LanguageModel global, and one tiny ONLY_ON_DEVICE call
// through firebase/ai.
export function promptApiDeps(app: FirebaseApp): PromptApiDeps {
  return {
    languageModel: typeof LanguageModel === 'undefined' ? undefined : LanguageModel,
    generate: () => generateOnDevice(app),
  };
}

// D-15 check 10: inside the panel's iframe, the Prompt API reports its availability and answers
// one tiny on-device call. Two guards come before that call:
// - No LanguageModel global: firebase/ai then builds no on-device adapter and quietly sends even
//   an ONLY_ON_DEVICE call to the cloud model, labeled in_cloud, and no SDK option turns that off
//   (02-RESEARCH finding 1). So the check stops before touching firebase/ai.
// - Not 'available': while downloadable or downloading, a call would start the roughly 4 GB
//   download without consent (AF-06, ONB-02).
// The check passes only when the call ran and its answer came from on_device, so it can never
// claim the panel's Prompt API answered when the cloud did.
export async function checkPromptApi({
  languageModel,
  generate,
  now = () => performance.now(),
}: PromptApiDeps): Promise<CheckOutcome> {
  const lmType = typeof languageModel;
  const notCalled = { called: false, ms: null, outputLength: null, inferenceSource: null };
  if (languageModel === undefined) {
    return { ok: false, detail: { lmType, availability: null, ...notCalled } };
  }
  const availability = await withTimeout(
    languageModel.availability({ expectedInputs: ENGLISH, expectedOutputs: ENGLISH }),
    10_000,
    'availability',
  );
  if (availability !== 'available') {
    return { ok: false, detail: { lmType, availability, ...notCalled } };
  }
  const start = now();
  const answer = await withTimeout(generate(), 60_000, 'on-device call');
  return {
    ok: answer.inferenceSource === 'on_device',
    detail: {
      lmType,
      availability,
      called: true,
      ms: Math.round(now() - start),
      outputLength: answer.text.length,
      inferenceSource: answer.inferenceSource,
    },
  };
}

// The prompt is a fixed string, never ticket text. Day 0 makes no in-cloud model call at all.
async function generateOnDevice(app: FirebaseApp): Promise<OnDeviceAnswer> {
  const ai = getAI(app, { backend: new GoogleAIBackend() });
  const model = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: { createOptions: { expectedInputs: ENGLISH, expectedOutputs: ENGLISH } },
  });
  const { response } = await model.generateContent(PROMPT);
  return { text: response.text(), inferenceSource: response.inferenceSource ?? null };
}
