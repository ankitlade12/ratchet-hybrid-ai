import { fc, test as prop } from '@fast-check/vitest';
import { describe, expect, test } from 'vitest';
import {
  CROCKFORD,
  formatInviteCode,
  INVITE_CODE_LENGTH,
  inviteLink,
  isInviteCode,
  newInviteCode,
  normalizeInviteCode,
} from './invite-code.ts';

// Invite codes (D-09, T-04-11): 16 Crockford base32 characters from 80 random bits, read back the
// way people type them.
describe('newInviteCode', () => {
  test('16 characters, every one from Crockford’s alphabet, which the rules accept', () => {
    for (let i = 0; i < 200; i += 1) {
      const code = newInviteCode();
      expect(code).toHaveLength(INVITE_CODE_LENGTH);
      expect([...code].every((ch) => CROCKFORD.includes(ch))).toBe(true);
      expect(isInviteCode(code)).toBe(true);
    }
  });

  test('the alphabet is Crockford’s: 32 characters, no I, L, O or U', () => {
    expect(CROCKFORD).toHaveLength(32);
    expect(new Set(CROCKFORD).size).toBe(32);
    for (const left of 'ILOU') expect(CROCKFORD).not.toContain(left);
  });

  test('reads 80 bits, 5 to a character: all-zero bytes give zeros, all-one bytes the last letter', () => {
    expect(newInviteCode((bytes) => bytes.fill(0))).toBe('0000000000000000');
    expect(newInviteCode((bytes) => bytes.fill(0xff))).toBe('ZZZZZZZZZZZZZZZZ');
    // 0x08 0x42 0x10 0x84 0x21 repeated is 00001 00001 … : every group is 1.
    const ones = [0x08, 0x42, 0x10, 0x84, 0x21, 0x08, 0x42, 0x10, 0x84, 0x21];
    expect(newInviteCode((bytes) => bytes.fill(0).map((_, i) => ones[i] ?? 0))).toBe(
      '1111111111111111',
    );
  });

  test('asks for exactly 10 bytes', () => {
    let asked = -1;
    newInviteCode((bytes) => {
      asked = bytes.length;
      return bytes;
    });
    expect(asked).toBe(10);
  });

  test('comes from Web Crypto, never Math.random', () => {
    const [source = ''] = Object.values(
      import.meta.glob<string>('./invite-code.ts', {
        query: '?raw',
        import: 'default',
        eager: true,
      }),
    );
    // The code, its comments left out.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/Math\.random/);
    expect(code).toMatch(/crypto\.getRandomValues/);
  });

  prop.prop([fc.uint8Array({ minLength: 10, maxLength: 10 })])(
    'any 10 bytes make a valid code that round-trips through its display form',
    (random) => {
      const code = newInviteCode((bytes) => {
        bytes.set(random);
        return bytes;
      });
      expect(isInviteCode(code)).toBe(true);
      expect(normalizeInviteCode(formatInviteCode(code))).toBe(code);
    },
  );
});

describe('normalizeInviteCode', () => {
  test.each([
    ['7K3M9QX2WD4RJH8N', '7K3M9QX2WD4RJH8N'],
    ['7k3m9qx2wd4rjh8n', '7K3M9QX2WD4RJH8N'],
    ['7K3M-9QX2-WD4R-JH8N', '7K3M9QX2WD4RJH8N'],
    [' 7K3M 9QX2 WD4R JH8N ', '7K3M9QX2WD4RJH8N'],
    ['7K3M–9QX2—WD4R‑JH8N', '7K3M9QX2WD4RJH8N'],
    ['7K3M\n9QX2\tWD4R-JH8N', '7K3M9QX2WD4RJH8N'],
    ['IiLl', '1111'],
    ['Oo', '00'],
    ['7K3M-9QX2-WD4R-JH8NX', '7K3M9QX2WD4RJH8NX'],
  ])('%j reads as %j', (input, expected) => {
    expect(normalizeInviteCode(input)).toBe(expected);
  });

  test('a code with a letter Crockford leaves out, or the wrong length, is no code', () => {
    expect(isInviteCode(normalizeInviteCode('7K3M-9QX2-WD4R-JH8U'))).toBe(false);
    expect(isInviteCode(normalizeInviteCode('7K3M-9QX2-WD4R-JH8'))).toBe(false);
    expect(isInviteCode(normalizeInviteCode('7K3M-9QX2-WD4R-JH8NX'))).toBe(false);
    expect(isInviteCode(normalizeInviteCode('7K3M-9QX2-WD4R-JH8!'))).toBe(false);
    expect(isInviteCode(normalizeInviteCode('7k3m-9qx2-wd4r-jh8n'))).toBe(true);
  });
});

describe('the code as people see it', () => {
  test('shown in four groups of four', () => {
    expect(formatInviteCode('7K3M9QX2WD4RJH8N')).toBe('7K3M-9QX2-WD4R-JH8N');
  });

  test('the link opens the hosted team page with the code, without hyphens', () => {
    expect(inviteLink('7K3M9QX2WD4RJH8N')).toBe(
      'https://ratchet-hybrid-ai.web.app/app/team?join=7K3M9QX2WD4RJH8N',
    );
  });
});
