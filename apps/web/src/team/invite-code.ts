// Invite codes (D-09, T-04-11): 16 Crockford base32 characters, 80 bits from Web Crypto, never
// Math.random. Shown and copied as four hyphenated groups ("7K3M-9QX2-WD4R-JH8N"); the link carries
// the code without hyphens. Input is read the way Crockford's alphabet means it to be read: case,
// hyphens and spaces don't matter, I and L read as 1 and O as 0. Pure, so the UI, the team service
// and the rules suite share one definition.

// Crockford's alphabet: the digits and the letters but I, L, O and U.
export const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const INVITE_CODE_LENGTH = 16;

// The rules' own pattern for invites/{code} (firestore.rules).
const CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{16}$/;

// Where a copied link opens: the hosted app, whatever origin copied it (UI-SPEC §9).
export const APP_ORIGIN = 'https://ratchet-hybrid-ai.web.app';

// Fills the array with random bytes and returns it: Web Crypto unless a test passes its own.
export type RandomFill = (bytes: Uint8Array<ArrayBuffer>) => Uint8Array;
const webCrypto: RandomFill = (bytes) => crypto.getRandomValues(bytes);

// A new code: 10 random bytes are exactly 80 bits, and each 5-bit group picks one of the 32
// characters, so every character is uniform and nothing is wasted or biased.
export function newInviteCode(fill: RandomFill = webCrypto): string {
  const bytes = fill(new Uint8Array(10));
  let code = '';
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      code += CROCKFORD[(value >> bits) & 31];
    }
    // Only the bits not read yet stay.
    value &= (1 << bits) - 1;
  }
  return code;
}

// Spaces, line breaks and every dash a paste can bring: hyphen, the Unicode hyphens and dashes,
// and the minus sign.
const SEPARATORS = /[\s\-‐-―−]+/g;

// What the agent typed or pasted, read as a code: upper case, no separators, I and L as 1 and O as
// 0. The result may still be no code at all; isInviteCode says.
export function normalizeInviteCode(input: string): string {
  return input.toUpperCase().replace(SEPARATORS, '').replace(/[IL]/g, '1').replace(/O/g, '0');
}

export function isInviteCode(code: string): boolean {
  return CODE_PATTERN.test(code);
}

// "7K3M-9QX2-WD4R-JH8N": four groups of four.
export function formatInviteCode(code: string): string {
  return (code.match(/.{1,4}/g) ?? [code]).join('-');
}

// The join link a lead copies: the hosted app's team page with the code, without hyphens.
export function inviteLink(code: string): string {
  return `${APP_ORIGIN}/app/team?join=${code}`;
}
