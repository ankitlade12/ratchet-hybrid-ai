// AI monitoring on the AI Logic backend (D-22, Pitfall 1). While it is on, AI Logic stores the
// prompts and outputs of sampled requests in Cloud Logging, so it must be off (mode NONE) before
// any real ticket text is sent.
//
//   node scripts/ai-monitoring.ts [--check]   read the config and print its mode
//   node scripts/ai-monitoring.ts --apply     set the mode to NONE if it differs, then check
//
// The update is a PATCH with an update mask on the mode alone, and the read-back requires every
// field outside telemetryConfig to be unchanged. Output is the mode and PASS or FAIL text only.
import { isDeepStrictEqual } from 'node:util';
import { PROJECT_ID } from '../apps/web/src/platform/firebase-config.ts';
import {
  CloudError,
  enumText,
  field,
  GoogleApiError,
  googleJson,
  isRecord,
  parseMode,
  runMain,
} from './lib/cloud.ts';

export type TelemetryConfig = { mode?: string; samplingRate?: number };
// The config as read, every field kept, so the read-back can compare all of them.
export type AiLogicConfig = { telemetryConfig?: TelemetryConfig; [field: string]: unknown };
export type TelemetryPlan = 'no-change' | 'update';

const CONFIG_URL = `https://firebasevertexai.googleapis.com/v1beta/projects/${PROJECT_ID}/locations/global/config`;
// The discovery document's own example spelling first, then the same field path in camel case.
const UPDATE_MASK = 'telemetry_config.mode';
const FALLBACK_UPDATE_MASK = 'telemetryConfig.mode';

export function telemetryOff(config: AiLogicConfig): boolean {
  return config.telemetryConfig?.mode === 'NONE';
}

export function planTelemetryUpdate(config: AiLogicConfig): TelemetryPlan {
  return telemetryOff(config) ? 'no-change' : 'update';
}

export function configUnchangedOutsideTelemetry(
  before: AiLogicConfig,
  after: AiLogicConfig,
): boolean {
  const { telemetryConfig: _before, ...restBefore } = before;
  const { telemetryConfig: _after, ...restAfter } = after;
  return isDeepStrictEqual(restBefore, restAfter);
}

const unreadable = () => new CloudError('unexpected AI Logic config output');

// Reads getConfig output: an object whose telemetryConfig, if present, holds a string mode and a
// numeric sampling rate.
export function parseAiLogicConfig(value: unknown): AiLogicConfig {
  if (!isRecord(value)) throw unreadable();
  const { telemetryConfig, ...rest } = value;
  if (telemetryConfig === undefined) return rest;
  const mode = field(telemetryConfig, 'mode');
  const samplingRate = field(telemetryConfig, 'samplingRate');
  if (
    !isRecord(telemetryConfig) ||
    !(mode === undefined || typeof mode === 'string') ||
    !(samplingRate === undefined || typeof samplingRate === 'number')
  ) {
    throw unreadable();
  }
  return { ...rest, telemetryConfig: { mode, samplingRate } };
}

async function readConfig(): Promise<AiLogicConfig> {
  return parseAiLogicConfig((await googleJson(CONFIG_URL)).json);
}

const modeText = (config: AiLogicConfig) => enumText(config.telemetryConfig?.mode, 'unset');

const patchMode = (mask: string) =>
  googleJson(`${CONFIG_URL}?updateMask=${mask}`, {
    method: 'PATCH',
    body: { telemetryConfig: { mode: 'NONE' } },
  });

// If the API refuses the first mask spelling (HTTP 400), the other is tried once. Any other
// failure, or a second refusal, stops the apply; the fallback is then the console's AI Logic
// Settings tab, which is the user's step.
async function turnMonitoringOff(): Promise<void> {
  try {
    await patchMode(UPDATE_MASK);
  } catch (error) {
    if (!(error instanceof GoogleApiError && error.httpStatus === 400)) throw error;
    console.log(`ai-monitoring: update mask ${UPDATE_MASK} refused (HTTP 400), trying the other`);
    await patchMode(FALLBACK_UPDATE_MASK);
  }
}

async function check(): Promise<number> {
  const config = await readConfig();
  console.log(`ai-monitoring: mode ${modeText(config)}`);
  if (telemetryOff(config)) return 0;
  console.log('FAIL ai-monitoring: prompts and outputs are still logged; the mode must be NONE');
  return 1;
}

async function apply(): Promise<number> {
  const before = await readConfig();
  if (planTelemetryUpdate(before) === 'no-change') {
    console.log('apply: no change');
    return check();
  }
  await turnMonitoringOff();
  const after = await readConfig();
  const unchanged = configUnchangedOutsideTelemetry(before, after);
  console.log(
    `${unchanged ? 'PASS' : 'FAIL'} ai-monitoring: every field outside telemetryConfig is unchanged`,
  );
  if (!telemetryOff(after))
    console.log(`FAIL ai-monitoring: mode ${modeText(after)} after the update`);
  if (!unchanged || !telemetryOff(after)) return 1;
  console.log('apply: changed');
  return check();
}

async function main(argv: string[]): Promise<number> {
  const mode = parseMode(argv);
  if (mode === null) {
    console.error('usage: node scripts/ai-monitoring.ts [--check | --apply]');
    return 1;
  }
  return mode === 'apply' ? apply() : check();
}

if (import.meta.main) runMain('ai-monitoring', main);
