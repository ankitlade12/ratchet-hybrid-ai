// The route receipt's three facts (UI-SPEC W7, WORK-06, D-21): who answered, where the text went
// and trust with its n, or why the cloud answered. Every answer-label state is built from the
// reducer's view of the router's events, and line 2 reads only the send ledger and cloud events.
import { describe, expect, test } from 'vitest';
import { line3Text, type ReceiptInput, receiptLines } from './receipt-text.ts';
import {
  cloudAnswered,
  deadlineFallback,
  deviceVerified,
  FRESH,
  gate,
  offlineAnswer,
  PRACTICING,
  received,
  retrieved,
  routed,
  trustAt,
  viewOf,
} from './test-views.ts';

const POLICY = { tau: 0.9, window: 200, cloudDeadlineMs: 8000, shadowRate: 0.2 };

function lines(view: ReceiptInput['view'], input: Partial<ReceiptInput> = {}) {
  return receiptLines({
    view,
    policy: POLICY,
    online: true,
    adapterKind: 'live',
    availability: 'available',
    ...input,
  });
}

function texts(view: ReceiptInput['view'], input: Partial<ReceiptInput> = {}): string[] {
  const receipt = lines(view, input);
  return [receipt.line1.text, receipt.line2.text, line3Text(receipt.line3)];
}

describe('the answer-label states (W7)', () => {
  test('R1: every test passed, no double-check', () => {
    const receipt = lines(deviceVerified());
    expect(texts(deviceVerified())).toEqual([
      'Answered by Nano on this device',
      'Text stayed on this device',
      'trusted 96% (n=180) · verified',
    ]);
    expect(receipt.line1.dot).toBe('device');
    expect(receipt.line2.help).toBeNull();
    expect(receipt.line3.whisker).toMatchObject({ n: 180, low: 96, trusted: true });
    expect(receipt.line3.tags).toEqual(['verified']);
    expect(receipt.line3.help).toBe('trust');
  });

  test('R3: a test failed, so the cloud answered while Nano practiced', () => {
    const receipt = lines(cloudAnswered());
    expect(texts(cloudAnswered())).toEqual([
      'Answered by Gemini in the cloud',
      'Text sent to the cloud for triage',
      'Why the cloud: Nano is still practicing',
    ]);
    expect(receipt.line1.dot).toBe('cloud');
    expect(receipt.line3.whisker).toBeNull();
    expect(receipt.line3.tags).toEqual([]);
    expect(receipt.line3.help).toBeNull();
  });

  test('R4: the cloud missed its deadline, so Nano’s answer shows, unverified', () => {
    const receipt = lines(deadlineFallback('timeout'));
    expect(texts(deadlineFallback('timeout'))).toEqual([
      'Answered by Nano on this device',
      'Sent to the cloud, no reply in 8 s; showing the on-device answer, unverified',
      'practicing: 84% of 90% (n=13)',
    ]);
    expect(receipt.line3.whisker).toMatchObject({ n: 13, low: 84, trusted: false });
    expect(receipt.line3.help).toBe('trust');
  });
});

describe('trust on line 3', () => {
  test('at n = 0 it reads no practice yet with the reset whisker, never 10%', () => {
    const receipt = lines(offlineAnswer(FRESH), { online: false });
    expect(line3Text(receipt.line3)).toBe('no practice yet (n=0) · local, unverified');
    expect(receipt.line3.whisker).toMatchObject({ n: 0, low: 10, high: 90 });
  });
});

describe('line 1 while streaming and in test builds', () => {
  test('a routed tier still answering is never a stalled card', () => {
    const toCloud = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1, ['trust_low']),
      routed('cloud', ['trust_low']),
    ]);
    const toDevice = viewOf([
      trustAt(PRACTICING),
      received(),
      retrieved(),
      gate(1),
      routed('local'),
    ]);
    expect(lines(toCloud).line1).toEqual({
      dot: 'cloud',
      text: 'Gemini is answering in the cloud…',
    });
    expect(lines(toDevice).line1).toEqual({
      dot: 'device',
      text: 'Nano is answering on this device…',
    });
  });

  test('a scripted answer never passes as live', () => {
    expect(lines(cloudAnswered(), { adapterKind: 'scripted' }).line1.text).toBe(
      'Scripted: answered by Gemini in the cloud',
    );
  });
});
