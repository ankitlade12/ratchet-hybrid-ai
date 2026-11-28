// Ratchet's sample inbox (plan 05-04, D-24, LAB-06): the seed bank file built from the final state of
// the recorded Ratchet x stream replay, its 300 examples (the 6 that look like instructions kept
// excluded) and its triage and urgency trust, with every usage count at zero (buildSeedFile).
//
// The bytes depend on the recordings alone: the provenance and `exportedAt` come from the stamps,
// never from the clock, so the same recordings always give the same file, and digests.json can pin
// its SHA-256. The seed holds 300 cleaned ticket texts, so it is never committed: it goes into the
// git-ignored replay pack (scripts/lab-pack.ts), and only its hash is committed (Pitfall 3).
import {
  buildSeedFile,
  type SeedProvenance,
  serializeBankFile,
  validateBankFile,
} from '../src/bank-file/index.ts';
import type { LabState } from '../src/lab/lab-root.ts';
import { createChannelTurn } from '../src/lab/macrotask.ts';
import { sha256HexBytes } from '../src/lab/pack.ts';
import {
  driftOf,
  type PairPlan,
  planPair,
  type Recordings,
  RecordingsRefusal,
  replayPair,
  reportFor,
} from '../src/lab/pairs.ts';

// The replay the sample inbox is the final state of.
export const SEED_PAIR = { policy: 'ratchet', run: 'stream' } as const;

// The recording computer as the sample inbox's dialog names it ("Apple M4 Mac"), the browser, the
// on-device model and its base, the night's first and last stamps, and the keys the recorded trust
// was earned under. A stamp that lacks one of them refuses: a seed must say where it came from.
export function seedProvenance(recordings: Recordings, plan: PairPlan): SeedProvenance {
  const start = recordings.stamps('start');
  const end = recordings.stamps('end');
  const missing = (what: string) => new RecordingsRefusal(`seed: the stamps lack ${what}`);
  if (start?.device == null) throw missing('the recording computer');
  if (start.chrome === null) throw missing("the browser's version");
  if (start.nanoVersion === null) throw missing("Gemini Nano's version");
  if (start.at === null || end?.at == null) throw missing("the night's times");
  return {
    device: `${start.device.cpu} Mac`,
    chrome: start.chrome,
    nano: start.nanoVersion,
    nanoBase: start.nanoBase ?? '',
    recorded: { start: start.at, end: end.at },
    recordedVersionKeys: {
      triage: plan.progress.versionKeys.triage,
      urgency: plan.progress.versionKeys.urgency,
    },
  };
}

// The seed's text from the state Ratchet x stream finished with, stamped with the night's end. It
// must read back through the import's own validator, or it is refused here rather than on a judge's
// device.
export function seedText(recordings: Recordings, plan: PairPlan, state: LabState): string {
  if (plan.policy !== SEED_PAIR.policy || plan.run !== SEED_PAIR.run)
    throw new RecordingsRefusal(`seed: built from ${SEED_PAIR.policy} x ${SEED_PAIR.run} only`);
  const provenance = seedProvenance(recordings, plan);
  const text = serializeBankFile(buildSeedFile(state, provenance, provenance.recorded.end));
  const read = validateBankFile(text);
  if (!read.ok) throw new RecordingsRefusal(`seed: the import refuses it (${read.code})`);
  return text;
}

// The seed's SHA-256, over its UTF-8 bytes: what digests.json pins and the pack's manifest lists.
export function seedSha256(text: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(text));
}

// Plans and replays Ratchet x stream on a MessageChannel turn, refusing a replay that drifted from its
// recordings, and gives the seed's text. The turn is closed whatever happens, so Node can exit.
export async function buildSeed(recordings: Recordings): Promise<string> {
  const plan = planPair(recordings, SEED_PAIR.policy, SEED_PAIR.run, { kind: 'all' });
  const channel = createChannelTurn();
  try {
    const result = await replayPair(plan, { macrotask: channel.turn });
    const drift = driftOf(result, reportFor(plan, result), plan.run);
    if (drift.length > 0) throw new RecordingsRefusal(`seed: ${drift.join('; ')}`);
    return seedText(recordings, plan, await result.state());
  } finally {
    channel.close();
  }
}
