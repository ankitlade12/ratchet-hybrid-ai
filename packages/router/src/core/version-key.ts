// Trust version keys, one per field group (D-27, TRUST-03): changing one group's prompt or schema
// resets only that group's trust. The SDK never reports the cloud model's modelVersion (research),
// so the key records it as unreported instead of leaving an empty slot.
import type { FieldGroup } from '../ports.ts';

export type VersionKeyParts = {
  teacherModelId: string;
  groupHash: string;
  chromeMajor: string;
  browserBrand: string;
};

const UNREPORTED_MODEL_VERSION = 'modelVersion-unreported';

// The parts may not hold a `|`, so two different part lists can never join to the same key.
export function versionKey(group: FieldGroup, parts: VersionKeyParts): string {
  const fields = [
    group,
    parts.teacherModelId,
    parts.groupHash,
    parts.chromeMajor,
    parts.browserBrand,
  ];
  if (fields.some((field) => field.includes('|'))) {
    throw new TypeError('versionKey: a part may not contain |');
  }
  return [...fields, UNREPORTED_MODEL_VERSION].join('|');
}
