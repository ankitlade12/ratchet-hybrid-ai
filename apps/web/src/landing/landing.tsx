// The front door at / (D-36; UI-SPEC §24; 03-DESIGN.md §9): the agent's desk, with Ratchet's real
// side panel docked at the right edge, and on the help-desk side the claim, the primary action
// into the Workspace and the five sample tickets, each a link that opens /app?sample=<id> already
// triaging; below the fold, "How it works" in three record entries, then the footer. Everything
// renders in the first paint from static fixtures; nothing is fetched, no model runs, and the page
// never initializes Firebase, App Check or LanguageModel, so a visit spends nothing. The /app
// chunks stay lazy, and the build's graph check proves this module's graph Firebase-free.
// Fixture-safe: no Firebase or router runtime.
import { Lockup } from '../brand/lockup.tsx';
import { SAMPLES } from '../workspace/samples.ts';
import { TermHelp } from '../workspace/term-help.tsx';
import { WholeIds } from '../workspace/whole-ids.tsx';
import { DockedPanel } from './docked-panel.tsx';
import { RecordEntries } from './record-entries.tsx';
import './landing.css';

export const CLAIM = 'Triage and draft support replies in seconds.';
// The subline's two sentences (UI-SPEC §24.1), each set on a line of its own.
export const SUBLINE = [
  'On-device where it has proven accurate, in the cloud where it hasn’t.',
  'Every answer shows which.',
] as const;

function SampleChips() {
  return (
    <ul class="sample-chips" aria-labelledby="sample-chips-title">
      {SAMPLES.map((sample) => (
        <li key={sample.id}>
          <a
            class="sample-chip"
            href={`/app?sample=${sample.id}`}
            aria-labelledby={`sample-${sample.id}`}
            aria-describedby={`sample-${sample.id}-subject`}
          >
            <span id={`sample-${sample.id}`} class="sample-chip-caption">
              {sample.caption}
            </span>
            <span id={`sample-${sample.id}-subject`} class="sample-chip-subject">
              <WholeIds text={sample.subject} />
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export function Landing() {
  return (
    <div class="landing">
      <header class="landing-bar">
        <Lockup href="/" />
        <div class="landing-bar-end">
          <nav class="landing-nav" aria-label="On this page">
            <a class="text-button" href="#how-it-works">
              How it works
            </a>
            <a class="text-button" href="#where-text-goes">
              Privacy
            </a>
          </nav>
          <a class="button button-primary" href="/app">
            Open the Workspace
          </a>
        </div>
      </header>
      <main>
        <section class="desk" aria-labelledby="landing-claim">
          <div class="desk-column">
            <h1 id="landing-claim" class="desk-claim">
              {CLAIM}
            </h1>
            <p class="desk-subline">
              <span>{SUBLINE[0]}</span> <span>{SUBLINE[1]}</span>
            </p>
            <a class="button button-primary desk-action" href="/app">
              Open the Workspace
            </a>
            <p id="sample-chips-title" class="desk-samples-title">
              Or try a sample ticket:
            </p>
            <SampleChips />
            <p class="desk-small">
              Free, no account. Works in desktop Chrome; on-device answers need Gemini{' '}
              <span class="desk-keep">
                Nano. <TermHelp term="On-device AI" />
              </span>
            </p>
          </div>
          <DockedPanel />
        </section>
        <RecordEntries />
      </main>
      <footer class="landing-footer">
        <p>
          Ratchet is a #BuildHybridAI 2026 entry, built on Firebase AI Logic with Gemini Nano and
          Gemini.
        </p>
      </footer>
    </div>
  );
}
