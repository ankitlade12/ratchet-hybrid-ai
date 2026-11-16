// RED stub: the contract's names and types, with the research's first-draft rule in the bodies
// (monitoring counts as off whenever the mode is not ALL) and a comparison that reads only the name.

export type TelemetryConfig = { mode?: string; samplingRate?: number };
export type AiLogicConfig = { telemetryConfig?: TelemetryConfig; [field: string]: unknown };
export type TelemetryPlan = 'no-change' | 'update';

export function telemetryOff(config: AiLogicConfig): boolean {
  return config.telemetryConfig?.mode !== 'ALL';
}

export function planTelemetryUpdate(config: AiLogicConfig): TelemetryPlan {
  return telemetryOff(config) ? 'no-change' : 'update';
}

export function configUnchangedOutsideTelemetry(
  before: AiLogicConfig,
  after: AiLogicConfig,
): boolean {
  return before.name === after.name;
}

export function parseAiLogicConfig(_value: unknown): AiLogicConfig {
  return {};
}
