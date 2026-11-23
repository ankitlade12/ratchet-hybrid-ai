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

// The parts of a version key whose change restarts trust, and so are named when it does (D-17).
export type ResetPart = 'chromeMajor' | 'browserBrand' | 'teacherModelId' | 'groupHash';

// One change of version keys, as a re-proving notice tells it (TRUST-03, W18): the field groups
// whose trust restarts, what changed, and the new values worth naming (the browser's and the cloud
// model's, and the groups whose instructions changed).
export type ResetNotice = {
  groups: FieldGroup[];
  changed: ResetPart[];
  values: {
    chromeMajor?: string;
    browserBrand?: string;
    teacherModelId?: string;
    instructions?: FieldGroup[];
  };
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
