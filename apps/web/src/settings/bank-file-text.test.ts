import type { VersionKeyParts } from '@ratchet/router';
import type { RefusalCode } from '@ratchet/router/bank-file';
import { describe, expect, test } from 'vitest';
import type { ImportPreview } from '../app/bank-file-actions.ts';
import {
  BANK_EMPTY_NOW,
  CHOOSE_ANOTHER,
  CUSTOMER_DATA_STAYS,
  deviceLine,
  EXPORT_BUTTON,
  EXPORT_CLOSE,
  EXPORT_DOWNLOAD,
  EXPORT_EMPTY,
  EXPORT_FAILED,
  EXPORT_PREPARING,
  EXPORT_TITLE,
  exportBody,
  exportedStatus,
  exportFileLine,
  fileExamplesLine,
  fileTrustLine,
  flaggedLine,
  IMPORT_BUTTON,
  IMPORT_FAILED,
  IMPORT_READING,
  IMPORT_TITLE,
  INCLUDE_TRUST,
  importedStatus,
  KEEP_BANK,
  OTHER_TABS_UPDATE,
  previewLines,
  REPLACE_BANK,
  REPLACING_BANK,
  refusalNotice,
  refusalReason,
  replacesLine,
  seedRefusalNotice,
  TRUST_NONE_LINE,
  transferActions,
  trustAppliesLine,
  trustDiffersLine,
  trustHelper,
} from './bank-file-text.ts';

// UI-SPEC §12 and §16 E30 to E32, word for word, with the typographic apostrophes of §0.
describe('the actions row and the export dialog (§12.1, §12.2)', () => {
  test('the buttons and the empty bank’s reason', () => {
    expect(EXPORT_BUTTON).toBe('Export the example bank');
    expect(IMPORT_BUTTON).toBe('Import an example bank file');
    expect(IMPORT_READING).toBe('Reading the file…');
    expect(EXPORT_EMPTY).toBe('The example bank is empty, so there’s nothing to export.');
  });

  test('the dialog names the customer data and where to keep it', () => {
    expect(EXPORT_TITLE).toBe('Export the example bank');
    expect(exportBody(167)).toBe(
      'The file holds your customers’ ticket text: all 167 examples on this device, with their final answers. Keep it where you keep customer data, and delete it when you no longer need it.',
    );
    expect(exportBody(1)).toContain('the 1 example on this device');
    expect(exportBody(1204)).toContain('all 1,204 examples');
  });

  test('a bank past what a file carries says the file takes the newest, and why', () => {
    expect(exportBody(2300)).toBe(
      'The file holds your customers’ ticket text: the newest 2,000 of the 2,300 examples on this device, with their final answers. A file holds at most 2,000 examples, so the rest stay on this device only. Keep it where you keep customer data, and delete it when you no longer need it.',
    );
  });

  test('the checkbox, its helper, the file line and the buttons', () => {
    expect(INCLUDE_TRUST).toBe('Include the trust record');
    expect(trustHelper(167, 131)).toBe(
      'Off: another device measures Nano’s trust from zero. On: it starts from this device’s trust (triage n=167, urgency n=131), if it runs the same Chrome version, cloud model and version of Ratchet’s instructions.',
    );
    expect(exportFileLine('ratchet-example-bank-2026-11-25.json')).toBe(
      'Saves ratchet-example-bank-2026-11-25.json to your downloads.',
    );
    expect([EXPORT_CLOSE, EXPORT_DOWNLOAD, EXPORT_PREPARING]).toEqual([
      'Close without exporting',
      'Download the file',
      'Preparing the file…',
    ]);
    expect(EXPORT_FAILED).toBe('Ratchet couldn’t create the file. Nothing was exported.');
  });

  test('the status says what was saved, with or without the trust record', () => {
    const file = { name: 'ratchet-example-bank-2026-11-25.json', count: 167, total: 167 };
    expect(exportedStatus({ ...file, trust: true })).toBe(
      'Exported 167 examples to ratchet-example-bank-2026-11-25.json, with the trust record. The file holds customers’ ticket text.',
    );
    expect(exportedStatus({ ...file, trust: false })).toBe(
      'Exported 167 examples to ratchet-example-bank-2026-11-25.json. The file holds customers’ ticket text.',
    );
    expect(exportedStatus({ ...file, count: 1, total: 1, trust: false })).toContain(
      'Exported 1 example to',
    );
    expect(exportedStatus({ ...file, count: 2000, total: 2300, trust: false })).toContain(
      'Exported the newest 2,000 of 2,300 examples to',
    );
  });
});

describe('refusals, one reason per validator code (§12.3, E31)', () => {
  const REASONS: Record<RefusalCode, string> = {
    'not-format': 'it isn’t a Ratchet example bank file',
    'newer-version': 'it was made by a newer version of Ratchet',
    'too-large': 'it’s larger than 16 MB',
    'too-many': 'it holds more than 2,000 examples',
    'too-long': 'an example is longer than 30,000 characters',
    'malformed-example':
      'some examples are incomplete, or use categories or values Ratchet doesn’t have',
    'malformed-trust': 'its trust record is damaged',
    'no-examples': 'it holds no examples',
    unreadable: 'Ratchet couldn’t read it',
  };

  test.each(Object.entries(REASONS) as [RefusalCode, string][])('%s', (code, reason) => {
    expect(refusalReason(code)).toBe(reason);
    expect(refusalNotice(code)).toBe(`This file can’t be imported: ${reason}. Nothing changed.`);
  });

  test('the notice’s action', () => {
    expect(CHOOSE_ANOTHER).toBe('Choose another file');
  });
});

describe('the import preview (§12.3)', () => {
  test('the title, the groups’ lines and the buttons', () => {
    expect(IMPORT_TITLE).toBe('Replace this device’s example bank?');
    expect(fileExamplesLine(300, 6, 'Nov 22, 2026')).toBe(
      '300 examples, 6 of them excluded · exported Nov 22, 2026',
    );
    expect(
      fileTrustLine([
        { group: 'triage', n: 167 },
        { group: 'urgency', n: 131 },
      ]),
    ).toBe('Trust record for triage (n=167) and urgency (n=131)');
    expect(fileTrustLine([{ group: 'triage', n: 4 }])).toBe('Trust record for triage (n=4)');
    expect(fileTrustLine([])).toBe('No trust record');
    expect(deviceLine(12, 'practicing: 84% of 90% (n=13)')).toBe(
      '12 examples · triage practicing: 84% of 90% (n=13)',
    );
    expect(deviceLine(0, 'no practice yet (n=0)')).toBe(BANK_EMPTY_NOW);
    expect(BANK_EMPTY_NOW).toBe('The example bank is empty.');
    expect([KEEP_BANK, REPLACE_BANK, REPLACING_BANK]).toEqual([
      'Keep this device’s example bank',
      'Replace the example bank',
      'Replacing the example bank…',
    ]);
  });

  test('what happens to trust', () => {
    expect(
      trustAppliesLine([
        { group: 'triage', text: 'trusted 93% (n=167)' },
        { group: 'urgency', text: 'practicing: 84% of 90% (n=13)' },
      ]),
    ).toBe(
      'Trust comes from the file: triage trusted 93% (n=167), urgency practicing: 84% of 90% (n=13).',
    );
    expect(TRUST_NONE_LINE).toBe(
      'Trust restarts at n=0, and Nano re-proves itself on your tickets.',
    );
  });

  test('what is replaced, and where the file’s text stays', () => {
    expect(replacesLine(12)).toBe('12 examples here are deleted and replaced.');
    expect(replacesLine(1)).toBe('1 example here is deleted and replaced.');
    expect(CUSTOMER_DATA_STAYS).toBe(
      'The file holds customers’ ticket text. After import it stays in this browser, like the rest of the example bank.',
    );
    expect(OTHER_TABS_UPDATE).toBe('Other Ratchet tabs and panels on this device update too.');
  });

  test('the status after, and E32', () => {
    expect(importedStatus(167, 'applied', 160)).toBe(
      'Imported 167 examples. Trust came from the file (triage n=160).',
    );
    expect(importedStatus(1, 'restarted', 0)).toBe('Imported 1 example. Trust restarts at n=0.');
    expect(IMPORT_FAILED).toBe(
      'Ratchet couldn’t import the file. This device’s example bank is unchanged.',
    );
  });
});

const PARTS_157: VersionKeyParts = {
  teacherModelId: 'gemini-3.8-flash',
  groupHash: 'a'.repeat(64),
  chromeMajor: '157',
  browserBrand: 'Google Chrome',
};
const PARTS_158: VersionKeyParts = { ...PARTS_157, chromeMajor: '158' };

describe('a file whose trust doesn’t apply says what differs (§12.3)', () => {
  test('names Chrome 157 against this device’s Chrome 158', () => {
    expect(trustDiffersLine(PARTS_157, PARTS_158, ['chromeMajor'])).toBe(
      'The file’s trust doesn’t apply here: it was measured on Chrome 157, and this device runs Chrome 158. Trust restarts at n=0, and the file’s examples still help Nano.',
    );
  });

  test('joins only the differing parts, with this device’s matching values', () => {
    const file = {
      ...PARTS_157,
      browserBrand: 'Brave',
      teacherModelId: 'gemini-3.5-flash-lite',
      groupHash: 'b'.repeat(64),
    };
    expect(trustDiffersLine(file, PARTS_157, ['browserBrand', 'teacherModelId', 'groupHash'])).toBe(
      'The file’s trust doesn’t apply here: it was measured on another browser (Brave), the cloud model Gemini 3.5 Flash-Lite and another version of Ratchet’s instructions, and this device runs Google Chrome, Gemini 3.8 Flash and this version. Trust restarts at n=0, and the file’s examples still help Nano.',
    );
  });

  test('falls back to the plain sentence when the parts can’t be named', () => {
    expect(trustDiffersLine(null, PARTS_157, [])).toBe(
      'The file’s trust doesn’t apply here. Trust restarts at n=0, and the file’s examples still help Nano.',
    );
  });
});

describe('the examples that look like instructions (§12.3, §19.5)', () => {
  test('says so in the singular and the plural', () => {
    expect(flaggedLine(1)).toBe('1 example looks like instructions to Nano, so it stays excluded.');
    expect(flaggedLine(6)).toBe(
      '6 examples look like instructions to Nano, so they stay excluded.',
    );
  });
});

// A preview as importPreview builds it, so previewLines is read on the data it will get.
function previewOf(over: Partial<ImportPreview> = {}): ImportPreview {
  const snapshot = (n: number, agree = n) => ({
    bound: n === 0 ? 0.1 : 0.93,
    n,
    agree,
    demoted: [],
  });
  return {
    file: {
      format: 'ratchet-example-bank',
      version: 1,
      exportedAt: '2026-11-25T12:00:00.000Z',
      containsCustomerData: true,
      warning: 'w',
      source: 'export',
      examples: new Array(300)
        .fill(null)
        .map((_, i) => ({ id: `R${i}`, ticketId: `R${i}` })) as never,
    },
    excludedInFile: 6,
    flaggedNow: 0,
    trust: [],
    device: {
      examples: 12,
      triage: { bound: 0.84, n: 13, agree: 11, demoted: [] },
      urgency: snapshot(0),
      parts: PARTS_158,
    },
    refused: null,
    ...over,
  };
}
const POLICY = { tau: 0.9, window: 200 };

describe('the preview, line by line (§12.3)', () => {
  test('a file with no trust and a device with examples', () => {
    const lines = previewLines(previewOf(), POLICY);
    expect(lines.inFile).toEqual([
      '300 examples, 6 of them excluded · exported Nov 25, 2026',
      'No trust record',
    ]);
    expect(lines.onDevice).toMatch(/^12 examples · triage practicing: \d+% of 90% \(n=13\)$/);
    expect(lines.outcome).toBe('Trust restarts at n=0, and Nano re-proves itself on your tickets.');
    expect(lines.replaces).toBe('12 examples here are deleted and replaced.');
  });

  test('says nothing is replaced, and that the bank is empty, when this device has no examples', () => {
    const empty = previewOf({ device: { ...previewOf().device, examples: 0 } });
    const lines = previewLines(empty, POLICY);
    expect(lines.replaces).toBeNull();
    expect(lines.onDevice).toBe('The example bank is empty.');
  });

  test('a trust record that applies: the file’s trust, from the file', () => {
    const preview = previewOf({
      trust: [
        {
          group: 'triage',
          versionKey: 'k',
          snapshot: { bound: 0.93, n: 167, agree: 160, demoted: [] },
          applies: true,
          differs: [],
        },
      ],
    });
    const lines = previewLines(preview, POLICY);
    expect(lines.inFile[1]).toBe('Trust record for triage (n=167)');
    expect(lines.outcome).toBe('Trust comes from the file: triage trusted 93% (n=167).');
  });

  test('a trust record that doesn’t apply: what differs, and that the examples still help', () => {
    const key = `triage|gemini-3.8-flash|${'a'.repeat(64)}|157|Google Chrome|modelVersion-unreported`;
    const preview = previewOf({
      trust: [
        {
          group: 'triage',
          versionKey: key,
          snapshot: { bound: 0.93, n: 167, agree: 160, demoted: [] },
          applies: false,
          differs: ['chromeMajor'],
        },
      ],
    });
    expect(previewLines(preview, POLICY).outcome).toBe(
      'The file’s trust doesn’t apply here: it was measured on Chrome 157, and this device runs Chrome 158. Trust restarts at n=0, and the file’s examples still help Nano.',
    );
  });

  test('says how many examples look like instructions, only when some do', () => {
    expect(previewLines(previewOf({ flaggedNow: 0 }), POLICY).inFile).toHaveLength(2);
    expect(previewLines(previewOf({ flaggedNow: 2 }), POLICY).inFile.at(-1)).toBe(
      '2 examples look like instructions to Nano, so they stay excluded.',
    );
  });
});

describe('a sample inbox from another cloud model or other instructions (D-24)', () => {
  test('is refused with its reason, and changes nothing', () => {
    expect(seedRefusalNotice('teacher')).toBe(
      'This file can’t be imported: it was made with a different cloud model than this one uses. Nothing changed.',
    );
    expect(seedRefusalNotice('prompt')).toBe(
      'This file can’t be imported: it was made with another version of Ratchet’s instructions. Nothing changed.',
    );
  });
});

describe('where export and import work (§12.1, D-23)', () => {
  test('in a tab, both buttons', () => {
    expect(transferActions('tab')).toEqual({ kind: 'buttons' });
  });

  test('in the side panel, one line and a link to Settings in a tab, with no buttons', () => {
    expect(transferActions('panel')).toEqual({
      kind: 'panel',
      line: 'To export or import the example bank, open Settings in a tab.',
      link: 'Open Settings in a tab',
      hiddenNote: ' (opens in a new tab)',
      href: '/app/settings#example-bank',
    });
  });
});
