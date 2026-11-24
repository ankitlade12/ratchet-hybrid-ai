// UI-SPEC W19 (AF-17, D-30): in a test build that runs the scripted adapter, a band above everything
// says the answers are not Gemini's and, from Phase 4 (04-UI-SPEC §14), that team data is not
// Firestore's: the scripted team store stands in for it there. It cannot be dismissed, so every
// test-build screenshot carries it. A live runtime renders nothing.
export function TestAdapterBand({ adapterKind }: { adapterKind: 'live' | 'scripted' | null }) {
  if (adapterKind !== 'scripted') return null;
  return (
    <div class="test-band" role="note">
      Test build: answers and team data are scripted, not Gemini or Firestore.
    </div>
  );
}
