// RED stub (plan 02-03 Task 1): the contract only. GREEN replaces every body.

export type StringSchema = { type: 'string'; enum?: readonly string[] };
export type ObjectSchema = {
  type: 'object';
  properties: Record<string, StringSchema>;
  required: readonly string[];
};
export type CloudSchemaBranch = 'responseJsonSchema' | 'responseSchema';

export const TRIAGE_SCHEMA: ObjectSchema = { type: 'object', properties: {}, required: [] };
export const URGENCY_SCHEMA: ObjectSchema = { type: 'object', properties: {}, required: [] };
export const SCHEMA_VERSIONS = { triage: '', urgency: '' } as const;

export function schemaText(_schema: ObjectSchema): string {
  return '';
}

export const CLOUD_SCHEMA_BRANCH: CloudSchemaBranch = 'responseJsonSchema';
export const CLOUD_MAX_OUTPUT_TOKENS: number = 0;
