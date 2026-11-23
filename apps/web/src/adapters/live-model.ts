import {
  type Availability,
  type CapturedError,
  CLOUD_MAX_OUTPUT_TOKENS,
  CLOUD_SCHEMA_BRANCH,
  DEVICE_MODEL_ID,
  LANE_BUSY,
  type ModelAdapter,
  ModelCallError,
  type ModelRequest,
  type ModelResult,
  type ObjectSchema,
  SYSTEM_PROMPT_DRAFT,
  SYSTEM_PROMPT_TRIAGE,
  SYSTEM_PROMPT_URGENCY,
  TRIAGE_KEYS,
  TRIAGE_SCHEMA,
  URGENCY_SCHEMA,
} from '@ratchet/router';
import {
  type AI,
  type EnhancedGenerateContentResponse,
  type GenerativeModel,
  getGenerativeModel,
  type HybridParams,
  InferenceMode,
  Schema,
  type LanguageModelCreateOptions as SdkCreateOptions,
  ThinkingLevel,
} from 'firebase/ai';

export const NANO_LOCK = 'ratchet:nano';
export type LanguageModelLike = {
  availability(options: LanguageModelCreateCoreOptions): Promise<Availability>;
};
// What the adapter needs from a GenerativeModel: streaming calls, and for the triage device model
// the SDK's consented download.
export type SdkModel = Pick<GenerativeModel, 'generateContentStream' | 'initializeDeviceModel'>;
export type LiveModelDeps = {
  ai: AI;
  modelFactory?: (ai: AI, params: HybridParams) => SdkModel;
  languageModel?: () => LanguageModelLike | undefined;
  // Web Locks: a foreground call waits for ratchet:nano, and stops waiting when its signal aborts;
  // a warm-up or a background sample asks ifAvailable, and its callback gets null when another
  // context holds the lock.
  locks?: {
    request<T>(
      name: string,
      options: { mode: 'exclusive'; ifAvailable?: boolean; signal?: AbortSignal },
      callback: (lock: unknown) => Promise<T>,
    ): Promise<T>;
  };
  now?: () => number;
};

const CREATE_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
  initialPrompts: [{ role: 'system', content: [{ type: 'text', value: SYSTEM_PROMPT_TRIAGE }] }],
} satisfies SdkCreateOptions;
// Plan 03-12 (D-09): the draft's session, the triage's options with the draft system prompt. It has
// no prompt options, so no responseConstraint: a draft is plain text.
const DRAFT_CREATE_OPTIONS = {
  ...CREATE_OPTIONS,
  initialPrompts: [{ role: 'system', content: [{ type: 'text', value: SYSTEM_PROMPT_DRAFT }] }],
} satisfies SdkCreateOptions;
type StreamModel = Pick<GenerativeModel, 'generateContentStream'>;
type CallIO = Parameters<ModelAdapter['generate']>[1];
type Locks = NonNullable<LiveModelDeps['locks']>;

// The warm-up's call (D-16): a few words and no ticket text, through the triage model. Its schema
// constraint still applies, so Nano answers with one short triage record, which is drained and
// dropped: what matters is that Chrome loads the model, and how long that took.
const WARM_REQUEST: ModelRequest = {
  ticketId: 'warm-up',
  task: 'triage',
  tier: 'device',
  modelId: DEVICE_MODEL_ID,
  schemaVersion: 'warm-up',
  options: {},
  prompt: 'Warm-up request. There is no ticket. Reply with one short record.',
  promptHash: 'warm-up',
};

// The live adapter, with the one way Ratchet downloads Gemini Nano (ONB-02, D-27).
export type LiveModelAdapter = ModelAdapter & {
  initializeDeviceModel(onProgress: (loaded: number) => void): Promise<void>;
  warm(): Promise<{ latencyMs: number } | null>;
};

export function createLiveModelAdapter(deps: LiveModelDeps): LiveModelAdapter {
  const factory = deps.modelFactory ?? getGenerativeModel;
  const languageModel =
    deps.languageModel ??
    (() => (typeof LanguageModel === 'undefined' ? undefined : LanguageModel));
  const now = deps.now ?? (() => performance.now());
  let deviceModel: SdkModel | undefined;
  let draftModel: StreamModel | undefined;
  const cloudModels = new Map<string, StreamModel>();

  // The one triage device model: what triage prompts and what a download warms up (D-27). Callers
  // build it only with a LanguageModel present, because a model the SDK built without one answers
  // from the cloud, even in ONLY_ON_DEVICE.
  function triageDeviceModel(): SdkModel {
    deviceModel ??= factory(deps.ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: {
        createOptions: CREATE_OPTIONS,
        promptOptions: { responseConstraint: TRIAGE_SCHEMA },
      },
    });
    return deviceModel;
  }

  // The second long-lived device model, only for drafts (D-09): each GenerativeModel builds its own
  // on-device adapter and session, so a draft never replaces the triage's session. Built lazily,
  // under the same guard as the triage model.
  function draftDeviceModel(): StreamModel {
    draftModel ??= factory(deps.ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: { createOptions: DRAFT_CREATE_OPTIONS },
    });
    return draftModel;
  }

  async function availability(): Promise<Availability> {
    try {
      const provider = languageModel();
      return provider ? await provider.availability(CREATE_OPTIONS) : 'unavailable';
    } catch (error) {
      throw capturedError(error, 'device');
    }
  }

  // ratchet:nano's lock manager: the injected one, else the page's Web Locks.
  function lockManager(): Locks | undefined {
    return deps.locks ?? globalThis.navigator?.locks;
  }

  async function device(request: ModelRequest, io: CallIO) {
    // The SDK falls back to cloud if constructed without LanguageModel, even in ONLY_ON_DEVICE.
    // Construct lazily, only after the guard; never start a download as a side effect of routing.
    if (!languageModel()) throw nanoMissing();
    const run = async () => {
      // Re-probe inside the lock: another tab may have held it for an arbitrarily long time.
      if ((await availability()) !== 'available' || !languageModel()) throw nanoMissing();
      return consume(
        request.task === 'draft' ? draftDeviceModel() : triageDeviceModel(),
        request,
        io,
        now,
      );
    };
    const locks = lockManager();
    if (locks === undefined) {
      throw new ModelCallError({
        tier: 'device',
        name: 'Bug',
        code: 'nano-lock-missing',
        message: 'Nano requires Web Locks',
      });
    }
    // Background work (a retried trust sample, D-14) never waits for another context's Nano call:
    // it asks for the lock only if it is free, and says the lane is busy when it isn't.
    if (io.background === true) {
      return locks.request(NANO_LOCK, { mode: 'exclusive', ifAvailable: true }, (lock) =>
        lock === null ? Promise.reject(laneBusy()) : run(),
      );
    }
    // A call the router gave up on stops waiting for the lock (code review WR-02), so Nano never
    // runs later for a ticket nobody waits on. Web Locks refuse a signal with ifAvailable, so only
    // this foreground request carries one.
    const signal = io.signal === undefined ? {} : { signal: io.signal };
    return locks.request(NANO_LOCK, { mode: 'exclusive', ...signal }, run);
  }

  // The warm-up (D-16; research P5): only while ratchet:nano is free, since a context already
  // running Nano has the model loaded; only after a fresh availability check inside the lock,
  // because ONLY_ON_DEVICE on a downloadable model would start a download; and only through the
  // one triage model, so the session the SDK keeps afterwards is the one the next triage prompts.
  // Never a throwaway model, and never the raw Prompt API. Null when it didn't run.
  async function warm(): Promise<{ latencyMs: number } | null> {
    if (!languageModel()) return null;
    const locks = lockManager();
    if (locks === undefined) return null;
    try {
      return await locks.request(
        NANO_LOCK,
        { mode: 'exclusive', ifAvailable: true },
        async (lock) => {
          if (lock === null) return null;
          if ((await availability()) !== 'available' || !languageModel()) return null;
          const result = await consume(triageDeviceModel(), WARM_REQUEST, {}, now);
          return { latencyMs: result.latencyMs };
        },
      );
    } catch (error) {
      throw capturedError(error, 'device');
    }
  }

  async function cloud(request: ModelRequest, io: CallIO) {
    if (!io.permit || io.permit.ticketId !== request.ticketId) {
      throw new ModelCallError({
        tier: 'cloud',
        name: 'CloudPermitMissing',
        message: 'Cloud call requires a permit for this ticket',
      });
    }
    const key = JSON.stringify([request.task, request.modelId]);
    let model = cloudModels.get(key);
    if (!model) {
      model = factory(deps.ai, cloudParams(request));
      cloudModels.set(key, model);
    }
    return consume(model, request, io, now);
  }

  // The consented download (ONB-02, D-27): only a click on "Enable on-device AI" or "Show progress"
  // reaches here. The SDK's call comes before any await, so Chrome still sees the click when the SDK
  // calls create(). The SDK downloads only a downloadable or downloading model, refuses an
  // unavailable one, and never prompts, so this is never a warm-up.
  function initializeDeviceModel(onProgress: (loaded: number) => void): Promise<void> {
    if (!languageModel()) return Promise.reject(nanoMissing());
    let download: Promise<void>;
    try {
      download = triageDeviceModel().initializeDeviceModel((loaded) => {
        // The monitor reports 0 to 1; anything else is not progress the page can show.
        if (Number.isFinite(loaded)) onProgress(Math.min(1, Math.max(0, loaded)));
      });
    } catch (error) {
      return Promise.reject(capturedError(error, 'device'));
    }
    return download.catch((error: unknown) => {
      throw capturedError(error, 'device');
    });
  }

  return {
    kind: 'live',
    availability,
    initializeDeviceModel,
    warm,
    async generate(request, io) {
      try {
        const result = await (request.tier === 'device' ? device(request, io) : cloud(request, io));
        // A draft cut off at its output cap is no draft (D-10): the router offers Retry.
        if (request.task === 'draft' && result.finishReason === 'MAX_TOKENS')
          throw draftCutOff(request);
        return result;
      } catch (error) {
        throw capturedError(error, request.tier);
      }
    },
  };
}

function draftCutOff(request: ModelRequest): ModelCallError {
  return new ModelCallError({
    tier: request.tier,
    name: request.tier === 'cloud' ? 'CloudOutputError' : 'DraftOutputError',
    code: 'max-tokens',
    message: 'The draft reached its output limit',
  });
}

function laneBusy(): ModelCallError {
  return new ModelCallError({
    tier: 'device',
    name: LANE_BUSY,
    message: 'Another Ratchet context is using the on-device model',
  });
}

function nanoMissing(): ModelCallError {
  return new ModelCallError({
    tier: 'device',
    name: 'NanoMissing',
    code: 'nano_missing',
    message: 'nano_missing',
  });
}

function cloudParams(request: ModelRequest): HybridParams {
  // A draft streams plain text (D-09): the policy's model, its own system prompt, thinking LOW and
  // the output cap, with no JSON mode and no schema.
  if (request.task === 'draft') {
    return {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: request.modelId,
        systemInstruction: SYSTEM_PROMPT_DRAFT,
        generationConfig: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          maxOutputTokens: CLOUD_MAX_OUTPUT_TOKENS,
        },
      },
    };
  }
  const schema = request.task === 'triage' ? TRIAGE_SCHEMA : URGENCY_SCHEMA;
  return {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: request.modelId,
      systemInstruction: request.task === 'triage' ? SYSTEM_PROMPT_TRIAGE : SYSTEM_PROMPT_URGENCY,
      generationConfig: {
        responseMimeType: 'application/json',
        ...(CLOUD_SCHEMA_BRANCH === 'responseJsonSchema'
          ? { responseJsonSchema: schema }
          : { responseSchema: sdkSchema(schema) }),
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        maxOutputTokens: CLOUD_MAX_OUTPUT_TOKENS,
      },
    },
  };
}

function sdkSchema(schema: ObjectSchema): Schema {
  return Schema.object({
    properties: Object.fromEntries(
      Object.entries(schema.properties).map(([key, property]) => [
        key,
        property.enum ? Schema.enumString({ enum: [...property.enum] }) : Schema.string(),
      ]),
    ),
    propertyOrdering: schema === TRIAGE_SCHEMA ? [...TRIAGE_KEYS] : ['urgency'],
  });
}

async function consume(
  model: StreamModel,
  request: ModelRequest,
  io: CallIO,
  now: () => number,
): Promise<ModelResult> {
  const start = now();
  const result =
    request.tier === 'cloud'
      ? await model.generateContentStream(request.prompt, { signal: io.signal })
      : await model.generateContentStream(request.prompt);
  // The SDK tees the stream. Its aggregate reader can fail before or after our reader, so observe
  // the rejection immediately and await its settlement even on a source/stream/callback failure.
  const settled = result.response.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  let text = '';
  let firstTextMs: number | null = null;
  let last: EnhancedGenerateContentResponse | undefined;
  try {
    for await (const chunk of result.stream) {
      if (request.tier === 'device' && chunk.inferenceSource !== 'on_device') {
        throw new ModelCallError({
          tier: 'device',
          name: 'Bug',
          code: 'inference-source',
          message: 'Device response did not report on_device inference',
        });
      }
      last = chunk;
      const delta = chunk.text();
      if (!delta) continue;
      const atMs = now() - start;
      firstTextMs ??= atMs;
      text += delta;
      io.onText?.(delta, atMs);
    }
  } finally {
    await settled;
  }
  const aggregate = await settled;
  if (!aggregate.ok) throw aggregate.error;
  const usage = last?.usageMetadata;
  return {
    text,
    source: request.tier === 'device' ? 'on_device' : 'in_cloud',
    latencyMs: now() - start,
    firstTextMs,
    finishReason: last?.candidates?.[0]?.finishReason ?? null,
    usage: usage
      ? {
          promptTokens: usage.promptTokenCount ?? 0,
          outputTokens: usage.candidatesTokenCount ?? 0,
          thoughtTokens: usage.thoughtsTokenCount ?? 0,
        }
      : null,
  };
}

function capturedError(error: unknown, tier: CapturedError['tier']): ModelCallError {
  const value = error instanceof ModelCallError ? error.captured : error;
  const fields = typeof value === 'object' && value !== null ? value : {};
  const name = 'name' in fields && typeof fields.name === 'string' ? fields.name : 'Error';
  const message =
    'message' in fields && typeof fields.message === 'string'
      ? fields.message
      : typeof value === 'string'
        ? value
        : 'Model call failed';
  const code = 'code' in fields && typeof fields.code === 'string' ? fields.code : undefined;
  const custom = 'customErrorData' in fields ? fields.customErrorData : undefined;
  const status =
    typeof custom === 'object' && custom !== null && 'status' in custom
      ? custom.status
      : 'status' in fields
        ? fields.status
        : undefined;
  return new ModelCallError({
    tier,
    name: redact(name),
    message: redact(message),
    ...(code === undefined ? {} : { code: redact(code) }),
    ...(typeof status === 'number' && Number.isFinite(status) ? { status } : {}),
  });
}

function redact(value: string): string {
  return value
    .replace(/((?:key|api_key|apikey)=)[^&#\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/AIza[A-Za-z0-9_-]+/g, '[REDACTED]');
}
