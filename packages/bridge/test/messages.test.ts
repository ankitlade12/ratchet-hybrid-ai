import { describe, expect, it } from 'vitest';
import {
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  HOSTED_MATCH_PATTERN,
  HOSTED_ORIGIN,
} from '../src/origins.ts';

describe('pinned origins', () => {
  it('EXTENSION_ID is 32 characters from a to p', () => {
    expect(EXTENSION_ID).toMatch(/^[a-p]{32}$/);
  });

  it('EXTENSION_ORIGIN is the chrome-extension origin of EXTENSION_ID', () => {
    expect(EXTENSION_ORIGIN).toBe(`chrome-extension://${EXTENSION_ID}`);
  });

  it('HOSTED_ORIGIN is the hosted app origin', () => {
    expect(HOSTED_ORIGIN).toBe('https://ratchet-hybrid-ai.web.app');
  });

  it('HOSTED_MATCH_PATTERN covers every path under HOSTED_ORIGIN', () => {
    expect(HOSTED_MATCH_PATTERN).toBe(`${HOSTED_ORIGIN}/*`);
  });
});
