import type { RefusalCode } from '@ratchet/router/bank-file';
import { describe, expect, test } from 'vitest';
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
  IMPORT_BUTTON,
  IMPORT_FAILED,
  IMPORT_READING,
  IMPORT_TITLE,
  INCLUDE_TRUST,
  importedStatus,
  KEEP_BANK,
  OTHER_TABS_UPDATE,
  REPLACE_BANK,
  REPLACING_BANK,
  refusalNotice,
  refusalReason,
  replacesLine,
  TRUST_NONE_LINE,
  trustAppliesLine,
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
