import { describe, expect, test } from 'vitest';
import type { TicketEvent } from '../src/events.ts';
import type { ModelAdapter } from '../src/ports.ts';
import { SENTIMENTS, type Sentiment, type TriageAnswer } from '../src/prompts/taxonomy.ts';
import { POLICIES } from '../src/runtime/policies.ts';
import { label } from './check-rig.ts';
import { policyRig, versionKeys } from './policy-rig.ts';

// WORK-02: the sentiment chip is "shown only and never used for routing". On a warm bank the router
// routes to Nano and runs every gate on its answer, so a sentiment that reached a gate, the trust
// outcome, the bank's counters or the double-check's verdict would show up here as a different
// decision for answers that differ only in their sentiment.
function rig(answers: { device: TriageAnswer; cloud?: TriageAnswer }) {
  const generate: ModelAdapter['generate'] = async (request) => ({
    text: JSON.stringify(request.tier === 'device' ? answers.device : (answers.cloud ?? label)),
    source: request.tier === 'device' ? 'on_device' : 'in_cloud',
    latencyMs: 1,
    firstTextMs: 1,
    finishReason: 'STOP',
    usage: null,
  });
  // The draw (0.1) is under the policy's shadow rate (0.2), so a verified local answer is
  // double-checked in the cloud.
  return policyRig(POLICIES.ratchet.config, { warm: true, generate });
}

// What the router decided, with the sentiment it carried left out.
type Decision = { type: TicketEvent['type'] } & Record<string, unknown>;
function decisions(events: readonly TicketEvent[]): Decision[] {
  return events.flatMap((e): Decision[] => {
    switch (e.type) {
      case 'routed':
        return [{ type: e.type, route: e.route, reasons: e.reasons }];
      case 'gate':
        return [{ type: e.type, gate: e.gate, pass: e.pass, reasons: e.reasons }];
      case 'answer':
        return [{ type: e.type, source: e.source, verified: e.verified, route: e.route }];
      case 'check.queued':
      case 'check.skipped':
        return [{ type: e.type, kind: e.kind }];
      default:
        return [];
    }
  });
}

const withSentiment = (sentiment: Sentiment): TriageAnswer => ({ ...label, sentiment });

describe('sentiment is shown only, never used for routing (WORK-02)', () => {
  test('Nano’s sentiment changes no route, gate, label or queued check', async () => {
    const runs = [];
    for (const sentiment of SENTIMENTS) {
      const r = rig({ device: withSentiment(sentiment) });
      await r.prepare();
      const result = await r.triage();
      runs.push({
        result: { route: result.route, verified: result.verified, source: result.source },
        decisions: decisions(r.events),
      });
    }
    const [first, ...rest] = runs;
    // Non-vacuous: this is the path where the gates judge Nano's own answer.
    expect(first?.result).toEqual({ route: 'local', verified: true, source: 'on_device' });
    expect(first?.decisions.filter((d) => d.type === 'gate')).toHaveLength(3);
    expect(first?.decisions).toContainEqual({ type: 'check.queued', kind: 'shadow' });
    for (const run of rest) expect(run).toEqual(first);
  });

  test('a decision that differs from Nano only in sentiment teaches trust and the bank as agreement', async () => {
    async function confirm(nano: Sentiment, agent: Sentiment) {
      const r = rig({ device: withSentiment(nano) });
      await r.prepare();
      await r.triage();
      await r.clock.runUntil(
        r.router.finalize(
          'T',
          {
            label: withSentiment(agent),
            reason: 'confirmed',
            at: r.clock.now(),
            urgencyChanged: false,
          },
          r.sink,
        ),
      );
      const examples = await r.examples.all();
      return {
        trust: await r.trust.snapshot('triage', versionKeys.triage),
        updates: r.events
          .filter((e) => e.type === 'trust.updated' && e.group === 'triage')
          .map((e) => (e.type === 'trust.updated' ? e.agree : null)),
        uses: examples.map((e) => [e.ticketId, e.agreeCount, e.disagreeCount]),
      };
    }
    const same = await confirm('negative', 'negative');
    const differs = await confirm('negative', 'positive');
    // Non-vacuous: the confirmation does teach triage trust, as one agreeing outcome.
    expect(same.updates).toEqual([true]);
    expect(same.trust.agree).toBe(same.trust.n);
    expect(differs).toEqual(same);
  });

  test('a cloud double-check that differs only in sentiment comes back the same', async () => {
    async function doubleCheck(cloud: TriageAnswer) {
      const r = rig({ device: label, cloud });
      await r.prepare();
      await r.triage();
      await r.drain();
      return r.events.filter((e) => e.type === 'check.done' && e.kind === 'shadow');
    }
    for (const sentiment of SENTIMENTS) {
      expect(await doubleCheck(withSentiment(sentiment))).toEqual([
        expect.objectContaining({ result: 'same' }),
      ]);
    }
    // The same check does tell a real difference.
    expect(await doubleCheck({ ...label, category: 'shipping_delay' })).toEqual([
      expect.objectContaining({ result: 'changed' }),
    ]);
  });
});
