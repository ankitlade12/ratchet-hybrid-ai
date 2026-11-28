# Ratchet

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue)](LICENSE)
[![Live app](https://img.shields.io/badge/Live_app-ratchet--hybrid--ai.web.app-1a73e8)](https://ratchet-hybrid-ai.web.app)
[![Release v0.1.0](https://img.shields.io/badge/Release-v0.1.0-2ea44f)](https://github.com/ankitlade12/ratchet-hybrid-ai/releases/tag/v0.1.0)
[![Firebase AI Logic](https://img.shields.io/badge/Firebase-AI_Logic-FFCA28?logo=firebase&logoColor=black)](https://firebase.google.com/docs/ai-logic)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3_side_panel-4285F4?logo=googlechrome&logoColor=white)](apps/extension/public/manifest.json)

The support copilot that earns its way onto your device: Gemini Nano answers where it has proven accurate on your tickets, cloud Gemini handles the rest, and every answer shows where it ran.

**Live app:** [ratchet-hybrid-ai.web.app](https://ratchet-hybrid-ai.web.app) · **Replay lab:** [ratchet-hybrid-ai.web.app/app/lab](https://ratchet-hybrid-ai.web.app/app/lab) · **Demo video:** [youtu.be/OvOfYT4yqDk](https://youtu.be/OvOfYT4yqDk)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/ankitlade12/ratchet-hybrid-ai/releases/download/v0.1.0/architecture-dark.png">
  <img src="https://github.com/ankitlade12/ratchet-hybrid-ai/releases/download/v0.1.0/architecture-light.png" alt="Architecture diagram: in desktop Chrome, the Ratchet side panel (an MV3 extension that talks to the app over postMessage) and a normal browser tab both reach the Ratchet app, a Vite PWA with a precache service worker. Inside the app, the Preact Workspace hands each ticket to the TypeScript router, which finds similar past tickets with MiniSearch BM25 in the IndexedDB bank and calls firebase/ai. Ticket text goes to Gemini Nano through Chrome's Prompt API on the device, and to the cloud only when routed or checked, through Firebase App Check and Firebase AI Logic to Gemini (gemini-3.8-flash). Firebase Auth signs people in anonymously or with Google, Cloud Firestore holds teams and counts but no ticket text, Remote Config sends the policy bounds, kill switch and model IDs, and Firebase Hosting serves the app shell." width="100%">
</picture>

<table>
<tr>
<td width="50%" valign="top">
<img src="https://github.com/ankitlade12/ratchet-hybrid-ai/releases/download/v0.1.0/panel.png" alt="Ratchet's side panel open beside a support ticket in Chrome. The ticket about a tent that hasn't arrived is triaged as Shipping delay with Medium urgency, the product and customer are read from the ticket while Order ID and Amount say Not in ticket, and the receipt says Answered by Gemini in the cloud, Text sent to the cloud for triage and the draft, and Why the cloud: Nano is still practicing." width="100%">
<p><b>The side panel.</b> Right-click a ticket on any page and choose Triage with Ratchet. The answer arrives with its receipt: who answered, and where the text went.</p>
</td>
<td width="50%" valign="top">
<img src="https://github.com/ankitlade12/ratchet-hybrid-ai/releases/download/v0.1.0/workspace.png" alt="The Ratchet Workspace in a browser tab with a sample ticket about a torn duffel bag, triaged in the cloud as Damaged item with Medium urgency. The order ID, product, customer and amount are read from the ticket, the receipt says Answered by Gemini in the cloud and Why the cloud: Nano isn't available in this browser, and Explain this answer is open on why the cloud answered and the three tests a Nano answer must pass." width="100%">
<p><b>The Workspace.</b> A live cloud answer on a sample ticket, with its receipt and Explain this answer open.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="https://github.com/ankitlade12/ratchet-hybrid-ai/releases/download/v0.1.0/lab.png" alt="The Replay lab's learning curve for a recorded replay of 300 tickets in arrival order. Ratchet's local share stays at zero until its trust reaches 90% at ticket 128, then climbs; Prefer on device sends nearly every ticket to Nano and Always cloud sends none; the Volt product line is marked from ticket 201. A second chart shows how often Nano matched the final answer." width="100%">
<p><b>The Replay lab.</b> Recorded model outputs replayed through the same router, labeled as recorded. It calls no model.</p>
</td>
<td width="50%" valign="top">
<img src="https://github.com/ankitlade12/ratchet-hybrid-ai/releases/download/v0.1.0/privacy.png" alt="The privacy page's table What Ratchet keeps, and where, with columns for what, where it's kept, who can read it and how long it stays. Its first rows are kept on this device: the example bank, recent tickets and the trust record, each in this browser only." width="100%">
<p><b>The privacy page.</b> Everything Ratchet keeps, where it lives, who can read it and for how long.</p>
</td>
</tr>
</table>

Ratchet is a support-ticket assistant for small support teams. It triages each ticket (category, urgency and key fields) and drafts a reply. It ships as a hosted web app and a thin Chrome extension whose side panel shows the same app.

Each request goes either to Gemini Nano on the device or to cloud Gemini, both through Firebase AI Logic. The choice rests on how often each model's answers have matched the team's final answers: more work moves on-device as Nano proves itself on that team's tickets, and every answer shows where it ran and where the ticket text went.

Ratchet is an entry in the #BuildHybridAI 2026 hackathon (Web/Chrome).

## Try it

1. **Watch it learn in the [Replay lab](https://ratchet-hybrid-ai.web.app/app/lab).** The lab replays recorded model outputs through the same router, on storage of its own, and labels what it shows as recorded. It runs Ratchet against Always cloud and Prefer on device on 300 synthetic tickets, through the new product line that arrives at ticket 201, and again in a shuffled order. It calls no model and sends nothing anywhere.
2. **Work a ticket live** at [ratchet-hybrid-ai.web.app](https://ratchet-hybrid-ai.web.app), with one of the Workspace's sample tickets or text of your own.
   - Without Gemini Nano, Ratchet runs cloud-only, and that is a complete product. App Check is enforced, and desktop Chrome passes it automatically, so cloud answers need no token or sign-in.
   - With Nano in desktop Chrome, turn on **Local only** (or turn Wi-Fi off): the on-device answer shows at once, labeled unverified.
   - Nano answers on its own only once the low end of its trust range reaches 90%. With none wrong, that takes 21 agreeing tickets, a count computed with `lowerBound` in [packages/router/src/core/trust.ts](packages/router/src/core/trust.ts).
3. **Open the side panel.** Download the extension zip from this repository's [latest release](../../releases/latest) and unzip it, or build it (see Setup). In `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick the folder. Then select text on any page and press ⌘⇧Y (Ctrl+Shift+Y on Windows and Linux), or right-click it and choose **Triage with Ratchet**.
4. **What to look at:** the receipt under each answer (who answered, where the text went, and trust with its n), **Explain this answer**, the practice meter, **Changed after review**, the Dashboard and the [privacy page](https://ratchet-hybrid-ai.web.app/app/privacy).

## How it works

`packages/router` is the policy engine: pure TypeScript, with no Firebase or UI code. For every ticket it can, it asks Gemini Nano on the device, then decides whose answer to show.

- **Three gates.** Before the device call: the kill switch, Nano available, a prompt that fits the device, a large enough example bank, and the trust bound. As the category streams in: at least 2 of the 3 most similar past tickets must share Nano's category, and that category must not be demoted. At the final parse: valid JSON with known values, and every field found in the ticket's own text, so an invented order ID never passes. If any gate fails, the cloud answers and Nano's answer counts as practice.
- **Trust per field group.** Triage, urgency and drafts each keep their own record of how often Nano matched the team's final answers. Trust is the low end of the likely range (the 10th percentile of a Beta distribution over the last 200 outcomes, by default), and it starts over when Chrome's major version, the cloud model or that group's instructions change.
- **The example bank.** Reviewed tickets join a bank in this browser's IndexedDB, and BM25 retrieval (MiniSearch) picks the 3 most similar for Nano's prompt and the vote.
- **The urgency cue check.** When a ticket has words like "charged twice" or "by Friday" and the on-device answer shows urgency below high, a cloud urgency check is queued, so a high-stakes ticket is never quietly downgraded.
- **Shadow checks.** About 1 in 5 trusted on-device answers also gets a cloud double-check, so trust keeps being measured.
- **A durable job queue.** Checks and retries wait in IndexedDB while the browser is offline and run on reconnect.

```mermaid
flowchart TD
  ticket["Ticket, pasted or handed over from any page"] --> nano["Gemini Nano on the device<br/>(ONLY_ON_DEVICE)"]
  nano --> gates{"Three gates: trust and the bank,<br/>the example vote, a valid grounded answer"}
  gates -->|all pass| local["Nano answers"]
  gates -->|any fails| cloud["Gemini in the cloud answers<br/>(ONLY_IN_CLOUD), and Nano's answer is practice"]
  local -.->|about 1 in 5, or an urgency cue| check["Queued cloud double-check<br/>or urgency check"]
  local --> receipt["Answer with its receipt"]
  cloud --> receipt
  receipt --> review["The agent confirms, corrects or copies"]
  review --> bank[("Example bank and trust per field group,<br/>in this browser")]
  check --> bank
  bank --> gates
```

Ratchet uses Firebase AI Logic on both tiers, through two explicit models: `ONLY_ON_DEVICE` (Gemini Nano through Chrome's Prompt API, with a response schema) and `ONLY_IN_CLOUD` (`gemini-3.8-flash` at thinking level LOW). The router picks the route, never the SDK, and each receipt reads the SDK's own `inferenceSource`. The rest of Firebase:

- **App Check** with reCAPTCHA Enterprise guards every AI Logic call. Judges get a token at run time; none is built in.
- **Auth** gives each Workspace visitor an anonymous account, and Google sign-in links it to join a team, through a normal tab when it starts in the side panel.
- **Firestore** holds the team structure (members, roles, invite codes and the team policy) and hourly counts, never ticket text or answers. Security rules carry the team logic, with no server code.
- **Remote Config** holds the policy's bounds, the kill switch for on-device answers and the pinned model IDs, with a real-time listener.
- **Hosting** serves the app as a PWA, whose precache service worker lets it load and triage offline.

The extension in `apps/extension` is a thin MV3 shell: its side panel frames the hosted app, and `packages/bridge` checks the origin of every `postMessage` between the two.

## Evaluation

<!-- ratchet:evaluation:start -->
<!-- Written by `npm run eval` from the recordings; `npm run verify` fails when it differs. Do not edit by hand. -->

Every number in this section comes from Ratchet's recorded replay: the answers Gemini Nano and Gemini in the cloud gave on 300 synthetic support tickets and 30 held-out ones on the night of Nov 21–22, 2026 (UTC), played back through Ratchet's router. They are recorded, not live.

Recorded on an Apple M4 (Mac16,12), 16 GB, macOS 26.5.2, in Google Chrome 157.0.8103.79, with Gemini Nano 2025.8.8.1141 (base v3Nano 2025.06.30.1229) on the device and `gemini-3.8-flash` at thinking level LOW in the cloud. Regenerated by `npm run eval` at commit `39c5e8a`.

How the replay works: Recorded answers, played back with their recorded times, not live calls. Each ticket arrives once Nano has finished the one before, so no ticket waits behind another. A ticket’s cloud checks finish first; then a simulated agent reviews it 6 seconds later, giving the correct answer except in the inattentive-agent arm. The held-out tickets have no agent, so nothing is learned from them. Time to first answer runs from a ticket’s arrival to the first answer shown, under the route Ratchet’s router chose. For Prefer on device, Nano has no time limit, because Firebase’s prefer-on-device mode sets none; every other policy here that asks Nano stops waiting after 20 seconds. A slow answer is waited for and counted at its full time.

### Outcomes by policy

_Recorded on the Apple M4 Mac with Gemini Nano 2025.8.8.1141 · 300 tickets in arrival order._

| Policy                     | Local share                            | Triage matched                         | Urgency matched                        | Wrong on the device                    | Shown below high, unchecked |
| -------------------------- | -------------------------------------- | -------------------------------------- | -------------------------------------- | -------------------------------------- | --------------------------- |
| Ratchet                    | 34.3% · 103 of 300 · likely 29.2–39.9% | 95.8% · 160 of 167 · likely 91.6–98.0% | 88.5% · 116 of 131 · likely 82.0–92.9% | 3.9% · 4 of 103 · likely 1.5–9.6%      | observed 0 in 85            |
| Always cloud               | observed 0 in 300 · likely 0.0–1.3%    | no on-device answers to score (n = 0)  | no on-device answers to score (n = 0)  | no on-device answers (n = 0)           | observed 0 in 85            |
| Prefer on device           | 99.3% · 298 of 300 · likely 97.6–99.8% | 90.6% · 270 of 298 · likely 86.8–93.4% | 86.8% · 184 of 212 · likely 81.6–90.7% | 9.4% · 28 of 298 · likely 6.6–13.2%    | 22 of 85                    |
| Tests, no examples         | 40.0% · 120 of 300 · likely 34.6–45.6% | 90.8% · 267 of 294 · likely 87.0–93.6% | 88.7% · 181 of 204 · likely 83.7–92.4% | 6.7% · 8 of 120 · likely 3.4–12.6%     | observed 0 in 85            |
| Examples, no tests         | 97.3% · 292 of 300 · likely 94.8–98.6% | 92.5% · 270 of 292 · likely 88.9–95.0% | 87.9% · 196 of 223 · likely 83.0–91.5% | 7.5% · 22 of 292 · likely 5.0–11.1%    | observed 0 in 85            |
| Similar tickets only       | 72.0% · 216 of 300 · likely 66.7–76.8% | nothing scored (n = 0)                 | nothing scored (n = 0)                 | 94.9% · 205 of 216 · likely 91.1–97.1% | observed 0 in 85            |
| Ratchet, no double-checks  | 34.3% · 103 of 300 · likely 29.2–39.9% | 95.8% · 160 of 167 · likely 91.6–98.0% | 88.5% · 116 of 131 · likely 82.0–92.9% | 3.9% · 4 of 103 · likely 1.5–9.6%      | observed 0 in 85            |
| Ratchet, inattentive agent | 34.0% · 102 of 300 · likely 28.9–39.5% | 96.4% · 160 of 166 · likely 92.3–98.3% | 20.0% · 2 of 10 · likely 5.7–51.0%     | 3.9% · 4 of 102 · likely 1.5–9.7%      | observed 0 in 85            |

### Cloud calls and time to first answer by policy

_Recorded on the Apple M4 Mac with Gemini Nano 2025.8.8.1141 · 300 tickets in arrival order._

| Policy                     | Cloud calls                                               | Compared with Always cloud    | Savings, estimated at list price on Nov 21, 2026 | Time to first answer, routed to the device     | Time to first answer, routed to the cloud      |
| -------------------------- | --------------------------------------------------------- | ----------------------------- | ------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------- |
| Ratchet                    | 229 made: 197 triage, 21 double-checks, 11 urgency checks | 77 fewer                      | about $0.06 less                                 | 9.58 s median · 9 in 10 within 11.57 s (n=103) | 2.54 s median · 9 in 10 within 10.96 s (n=197) |
| Always cloud               | 306 made: 306 triage                                      | the comparison for the others | the comparison for the others                    | observed 0 tickets                             | 1.91 s median · 9 in 10 within 3.28 s (n=294)  |
| Prefer on device           | 0 made                                                    | 306 fewer                     | about $0.27 less                                 | 5.99 s median · 9 in 10 within 7.75 s (n=298)  | observed 0 tickets                             |
| Tests, no examples         | 211 made: 180 triage, 21 double-checks, 10 urgency checks | 95 fewer                      | about $0.08 less                                 | 5.83 s median · 9 in 10 within 6.73 s (n=120)  | 2.09 s median · 9 in 10 within 6.40 s (n=180)  |
| Examples, no tests         | 34 made: 8 triage, 26 urgency checks                      | 272 fewer                     | about $0.22 less                                 | 8.91 s median · 9 in 10 within 11.19 s (n=292) | 10.98 s median · 9 in 10 within 22.68 s (n=8)  |
| Similar tickets only       | 112 made: 85 triage, 27 urgency checks                    | 194 fewer                     | about $0.17 less                                 | 0.00 s median · 9 in 10 within 0.00 s (n=216)  | 1.88 s median · 9 in 10 within 3.94 s (n=83)   |
| Ratchet, no double-checks  | 208 made: 197 triage, 11 urgency checks                   | 98 fewer                      | about $0.08 less                                 | 9.58 s median · 9 in 10 within 11.57 s (n=103) | 2.54 s median · 9 in 10 within 10.96 s (n=197) |
| Ratchet, inattentive agent | 231 made: 198 triage, 21 double-checks, 12 urgency checks | 75 fewer                      | about $0.06 less                                 | 6.92 s median · 9 in 10 within 7.75 s (n=102)  | 2.54 s median · 9 in 10 within 8.56 s (n=198)  |

### Ratchet in a shuffled order and on a second recording

_Recorded on the Apple M4 Mac with Gemini Nano 2025.8.8.1141 · 300 tickets each, every row its own replay of its own recording._

The shuffled order is the same tickets in another order, and the second recording is the arrival order recorded a second time; all three were recorded the same night.

| Run                        | Local share                            | Triage matched                         | Urgency matched                        | Wrong on the device               | Shown below high, unchecked | Cloud calls                                               | Compared with Always cloud |
| -------------------------- | -------------------------------------- | -------------------------------------- | -------------------------------------- | --------------------------------- | --------------------------- | --------------------------------------------------------- | -------------------------- |
| Ratchet · arrival order    | 34.3% · 103 of 300 · likely 29.2–39.9% | 95.8% · 160 of 167 · likely 91.6–98.0% | 88.5% · 116 of 131 · likely 82.0–92.9% | 3.9% · 4 of 103 · likely 1.5–9.6% | observed 0 in 85            | 229 made: 197 triage, 21 double-checks, 11 urgency checks | 77 fewer                   |
| Ratchet · shuffled order   | 31.3% · 94 of 300 · likely 26.3–36.8%  | 96.4% · 160 of 166 · likely 92.3–98.3% | 90.2% · 110 of 122 · likely 83.6–94.3% | 3.2% · 3 of 94 · likely 1.1–9.0%  | observed 0 in 85            | 238 made: 206 triage, 20 double-checks, 12 urgency checks | 68 fewer                   |
| Ratchet · second recording | 34.3% · 103 of 300 · likely 29.2–39.9% | 95.8% · 160 of 167 · likely 91.6–98.0% | 88.6% · 117 of 132 · likely 82.1–93.0% | 3.9% · 4 of 103 · likely 1.5–9.6% | observed 0 in 85            | 230 made: 197 triage, 21 double-checks, 12 urgency checks | 76 fewer                   |

### On 30 held-out tickets

_Recorded on the Apple M4 Mac with Gemini Nano 2025.8.8.1141 · 30 tickets the 300-ticket run never saw, each policy answering with the example bank it finished that run with._

Nothing is reviewed on these tickets, so nothing is learned, and each answer is scored against the dataset’s correct answer.

| Policy                    | Triage right                           | Urgency right                        | Local share                            |
| ------------------------- | -------------------------------------- | ------------------------------------ | -------------------------------------- |
| Ratchet                   | 100.0% · 30 of 30 · likely 88.6–100.0% | 93.3% · 28 of 30 · likely 78.7–98.2% | 66.7% · 20 of 30 · likely 48.8–80.8%   |
| Always cloud              | 93.3% · 28 of 30 · likely 78.7–98.2%   | 96.7% · 29 of 30 · likely 83.3–99.4% | observed 0 in 30 · likely 0.0–11.4%    |
| Prefer on device          | 96.7% · 29 of 30 · likely 83.3–99.4%   | 83.3% · 25 of 30 · likely 66.4–92.7% | 100.0% · 30 of 30 · likely 88.6–100.0% |
| Tests, no examples        | 96.7% · 29 of 30 · likely 83.3–99.4%   | 96.7% · 29 of 30 · likely 83.3–99.4% | observed 0 in 30 · likely 0.0–11.4%    |
| Examples, no tests        | 93.3% · 28 of 30 · likely 78.7–98.2%   | 90.0% · 27 of 30 · likely 74.4–96.5% | 96.7% · 29 of 30 · likely 83.3–99.4%   |
| Similar tickets only      | 30.0% · 9 of 30 · likely 16.7–47.9%    | 93.3% · 28 of 30 · likely 78.7–98.2% | 80.0% · 24 of 30 · likely 62.7–90.5%   |
| Ratchet, no double-checks | 100.0% · 30 of 30 · likely 88.6–100.0% | 93.3% · 28 of 30 · likely 78.7–98.2% | 66.7% · 20 of 30 · likely 48.8–80.8%   |

Ratchet, inattentive agent wasn’t run on the held-out tickets.

### Around the shift at ticket 201

_Recorded on the Apple M4 Mac with Gemini Nano 2025.8.8.1141 · each figure over the 50 tickets up to it, in arrival order._

From ticket 201 a new product line, Volt battery-powered gear, appears in 40 of the last 100 tickets, and a battery fault on it counts as a warranty claim, never a damaged item, so similar past tickets from before point the wrong way. A category is marked when its answers miss the final answer on 2 of its last 10 tickets, and stays marked until they match 10 in a row; ticket numbers count from 1 in the run’s order.

| Policy                     | Local share, tickets 151–200         | Local share, tickets 251–300           | Nano matched, tickets 151–200          | Nano matched, tickets 251–300         | Categories kept missing                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ------------------------------------ | -------------------------------------- | -------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ratchet                    | 60.0% · 30 of 50 · likely 46.2–72.4% | 66.0% · 33 of 50 · likely 52.2–77.6%   | 93.3% · 28 of 30 · likely 78.7–98.2%   | 97.0% · 32 of 33 · likely 84.7–99.5%  | Triage: none · Urgency: Billing charge from ticket 24, Warranty claim from ticket 298                                                                                                                                                                                                                                                      |
| Always cloud               | observed 0 in 50 · likely 0.0–7.1%   | observed 0 in 50 · likely 0.0–7.1%     | no on-device answers to score (n = 0)  | no on-device answers to score (n = 0) | Nano isn’t asked                                                                                                                                                                                                                                                                                                                           |
| Prefer on device           | 98.0% · 49 of 50 · likely 89.5–99.6% | 100.0% · 50 of 50 · likely 92.9–100.0% | 89.8% · 44 of 49 · likely 78.2–95.6%   | 78.0% · 39 of 50 · likely 64.8–87.2%  | Triage: Billing charge from ticket 22, Warranty claim from ticket 172, Address change from ticket 193, Product question from ticket 227, Wrong item from ticket 282, Damaged item from ticket 298 · Urgency: Billing charge from ticket 23, Shipping delay from ticket 232, Product question from ticket 253, Damaged item from ticket 298 |
| Tests, no examples         | 96.0% · 48 of 50 · likely 86.5–98.9% | 16.0% · 8 of 50 · likely 8.3–28.5%     | 89.8% · 44 of 49 · likely 78.2–95.6%   | 79.2% · 38 of 48 · likely 65.7–88.3%  | Triage: Billing charge from ticket 22, Warranty claim from ticket 172, Address change from ticket 193, Product question from ticket 227, Wrong item from ticket 282, Damaged item from ticket 298 · Urgency: Billing charge from ticket 24, Shipping delay from ticket 232, Product question from ticket 253, Damaged item from ticket 298 |
| Examples, no tests         | 98.0% · 49 of 50 · likely 89.5–99.6% | 96.0% · 48 of 50 · likely 86.5–98.9%   | 87.8% · 43 of 49 · likely 75.8–94.3%   | 93.8% · 45 of 48 · likely 83.2–97.9%  | Triage: Product question from ticket 182 · Urgency: Billing charge from ticket 23, Product question from ticket 149, Warranty claim from ticket 298                                                                                                                                                                                        |
| Similar tickets only       | 78.0% · 39 of 50 · likely 64.8–87.2% | 78.0% · 39 of 50 · likely 64.8–87.2%   | nothing scored (n = 0)                 | nothing scored (n = 0)                | Triage: none · Urgency: none                                                                                                                                                                                                                                                                                                               |
| Ratchet, no double-checks  | 60.0% · 30 of 50 · likely 46.2–72.4% | 66.0% · 33 of 50 · likely 52.2–77.6%   | 93.3% · 28 of 30 · likely 78.7–98.2%   | 97.0% · 32 of 33 · likely 84.7–99.5%  | Triage: none · Urgency: Billing charge from ticket 24, Warranty claim from ticket 298                                                                                                                                                                                                                                                      |
| Ratchet, inattentive agent | 62.0% · 31 of 50 · likely 48.2–74.1% | 64.0% · 32 of 50 · likely 50.1–75.9%   | 100.0% · 31 of 31 · likely 89.0–100.0% | 93.8% · 30 of 32 · likely 79.9–98.3%  | Triage: none · Urgency: Billing charge from ticket 128                                                                                                                                                                                                                                                                                     |

Ratchet marked no triage category, before or after ticket 201. Its only marks were in urgency: Billing charge from ticket 24 and Warranty claim from ticket 298; neither recovered. An urgency mark changes nothing about who answers: urgency checks keep high urgency safe.

### Time to category, recorded

_Recorded on the Apple M4 Mac with Gemini Nano 2025.8.8.1141 · from the start of each request to its category, as each model recorded it that night._

It is the model’s own speed, the same for every policy that replays that recording; time to first answer, above, is what each policy made of it.

| Recording                                       | Model                                    | Time to category                              |
| ----------------------------------------------- | ---------------------------------------- | --------------------------------------------- |
| Arrival order                                   | Gemini Nano, on the device               | 6.99 s median · 9 in 10 within 8.91 s (n=296) |
| Shuffled order                                  | Gemini Nano, on the device               | 6.10 s median · 9 in 10 within 7.05 s (n=296) |
| Second recording                                | Gemini Nano, on the device               | 5.77 s median · 9 in 10 within 6.60 s (n=297) |
| The inattentive agent’s run                     | Gemini Nano, on the device               | 5.50 s median · 9 in 10 within 6.31 s (n=297) |
| Prefer on device’s run, with no example tickets | Gemini Nano, on the device               | 3.93 s median · 9 in 10 within 4.83 s (n=298) |
| Every run’s cloud calls                         | Gemini in the cloud (`gemini-3.8-flash`) | 1.70 s median · 9 in 10 within 3.68 s (n=330) |

### Time to category, live

Measured once, live, and never merged with the recorded figures above.

| Measure                         | Median | n   | Where and when                                                                 | Versions                                                                                               |
| ------------------------------- | ------ | --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Time to category, on the device | 3.4 s  | 14  | the deployed app, in Chrome with real Gemini Nano, Nov 23, 2026, on a Mac16,12 | versions at the time of measurement unknown: Chrome changed after it (now Google Chrome 158.0.8127.38) |

The 14 answers mix Nano’s practice samples on tickets the cloud answered, Local only answers and page handoffs. The model was already loaded: the warm-up before them followed a page reopen, not a fresh Chrome start. The versions were read from this computer’s disk on Nov 28, 2026.

### How to read these numbers

- Cloud calls are compared with Always cloud’s replay of the same tickets: 306 calls for 300 tickets, 6 of them retries after the 8 s deadline. Savings are estimated at list price on Nov 21, 2026, from typical token counts for each kind of call; they aren’t a bill.
- Wrong on the device counts, among the answers in the local share, those whose category or key fields didn’t match the final answer: the rule Ratchet’s trust uses. Similar tickets only answers with every field empty, so by category alone it was wrong on 42 of 216. Ratchet, inattentive agent’s simulated agent copied 228 answers it was shown, 5 of them wrong.
- Ratchet scores Nano only on tickets whose similar past tickets agree on a category; Prefer on device is scored on every ticket Nano answered.
- Local share counts the tickets whose shown answer came from the device and passed every test the policy runs; a policy with no tests counts every on-device answer.
- Shown below high, unchecked counts the tickets with words like “charged twice” or “by Friday” (85 of the 300) whose on-device answer showed urgency below high, with no cloud urgency check.
- Every rate carries its n and its 95% Wilson interval, written “likely lo–hi%”; a zero reads “observed 0 in n”, and below 10 tickets only the count is given.
<!-- ratchet:evaluation:end -->

### The data

The evaluation runs on `ratchet-tickets-300`, 300 synthetic support tickets, plus 30 frozen held-out tickets, all generated with controlled gold: each ticket's labels came first, and its text was written to carry them. The category gold is the generation spec. The urgency gold was relabeled blind by Claude, an AI assistant, from each ticket's text alone, with the spec and every model output hidden; no human labeled these tickets. The tickets and their card, [DATASET.md](apps/web/public/datasets/DATASET.md), are released under Apache 2.0. To rerun the evaluation from the committed recordings, run `mise x -- npm run eval`; `npm run verify` fails when this section no longer matches them.

## Measured SDK findings

Each finding says what was measured, on what, when and over how many. The live figure stays apart from the recorded replay's figures above and is never merged with them.

- **On-device time to category, live: 3.4 s median over 14 answers**, in the deployed app, in desktop Chrome with real Gemini Nano on an Apple M4 Mac (Mac16,12), Nov 23, 2026. The browser and model versions at that moment weren't recorded, and Chrome updated afterwards. The 14 answers mix Nano's practice samples on tickets the cloud answered, Local only answers and page handoffs, and the model was already loaded. The overnight recording's 6.99 s median (n=296, Chrome 157.0.8103.79, Nov 21–22) stays in its own table above.
- **The cold first call, and the warm-up.** The first Nano call on a freshly loaded page took 15.6 s to category, and the next two took 2.4 s and 3.0 s (n=3, Chrome 157.0.8103.79, Nov 21, 2026). So the app warms the model as it opens; live on Nov 23, the last warm-up read 3.6 s cold and 3.1 s warm in Settings, after a page reopen with the model already loaded.
- **Cloud latency.** Live through the whole app, served locally, from the Triage click to the first category chip: 2.3 s median, from 1.5 to 6.9 s (n=16, headless Chrome 157 driven by Playwright, Nov 22, 2026); each page's first ticket includes the App Check token exchange. Recorded overnight: 1.70 s median to category, 9 in 10 within 3.68 s (n=330, `gemini-3.8-flash` at thinking level LOW, Nov 21–22).
- **Stalled cloud calls, and a resend.** In a probe of the deployed app on Nov 25, 2026, about 1 in 5 cloud calls stalled for 8 s or more, and the same request sent again answered in about 2.5 s; the probe's call count wasn't kept. Triage already falls back to the on-device answer after its 8 s deadline, and a stalled cloud draft is now sent once more before it's called unavailable.
- **`responseJsonSchema` works in the cloud.** On all 5 tickets tried, the cloud tier returned JSON in the schema, with every key, and completed the category in its first streamed chunk (n=5, Chrome 157.0.8103.79 headless, firebase 13.3.0, `gemini-3.8-flash` at LOW, Nov 16, 2026).
- **A locked screen pauses on-device work.** While the Mac's screen was locked, every Chrome process sat at 0% CPU, and a pending Nano call made no progress for over 15 minutes. In one run across hours of lock, 24 calls failed with runtime errors such as "The device is unable to create a session" (Chrome 157, Apple M4, Nov 15, 2026). Ratchet counts such errors as Nano being unavailable, never as disagreement, and retries them from its queue.
- **The Prompt API works inside the side panel's cross-origin iframe.** Under the extension's `chrome-extension://` page, with `allow="language-model"` on the iframe, an `ONLY_ON_DEVICE` call answered on the device in both runs, in 626 ms and 17.6 s (n=2, Chrome 157, Nov 16, 2026).
- **One storage partition, with host permissions.** With the extension's host permission for the hosted origin, the side panel and a normal tab shared IndexedDB, the anonymous Firebase session and the App Check token. With site access withheld, the panel had storage of its own (one run each, Chrome 157, Nov 16, 2026).
- **Google sign-in can't finish in the side panel.** `linkWithPopup` from the panel's iframe failed with `auth/popup-closed-by-user`, although Google's popup completed and closed itself (n=1, Chrome 157, Nov 16, 2026). So the panel's Sign in opens the hosted app in a normal tab, and the panel picks up the session through the shared storage.
- **Chrome and Node compute different last digits.** The same replay in headless Chrome and in Node 24.22.3 gave 33 of 5,859 trust bounds that differ in their last digits, because V8's `Math.pow`, `exp` and `log` differ between releases (Nov 26, 2026). So the lab's replay fingerprint rounds to 10 significant digits.

## Privacy

- **In this browser:** tickets, answers, drafts, the example bank and trust stay in the browser's storage for ratchet-hybrid-ai.web.app, which the side panel and tabs on the same computer share. Ticket and draft text is removed once a ticket is reviewed and no longer open; the example bank stays until you clear it in Settings.
- **In Firestore:** the team's names, roles, invite codes, team policy and counts, never ticket text or answers.
- **To Google's Gemini API:** ticket text and Ratchet's instructions, through Firebase AI Logic on the paid tier, only when an answer, a double-check, an urgency check or a draft runs in the cloud. The answer's receipt says so each time, and Local only keeps a ticket's text on the device.
- **Google's terms, as the privacy page states them:** on the paid tier, what Ratchet sends is kept for a limited time to detect abuse and for legal requirements, and isn't used to improve Google's products.

The [privacy page](https://ratchet-hybrid-ai.web.app/app/privacy) lists everything Ratchet keeps, where, who can read it and for how long.

## Prior work

Ratchet builds on known ideas and doesn't claim to have invented cascades. The closest prior work is Inter-Cascade (arXiv 2509.22984), in which a strong model teaches a weak one through retrieved strategies, between cloud models; in Ratchet the student is on the device, and the bank stays there. Few-shot knowledge distillation stores a big model's answers as examples for a cheaper model; Ratchet adds trust per field group, the gates and live verification. FrugalGPT, AutoMix and RouteLLM route between cloud models on a server; Ratchet routes across the boundary between the device and the cloud, in the browser. HybridInfer (arXiv 2609.30270) uses reinforcement learning to route across device, edge and cloud by thermal state; Ratchet is a product that learns from the team's own final answers. Firebase AI Logic's own hybrid modes route by device capability and connectivity; Ratchet sits on top of them and routes by measured agreement.

## Setup

Every command runs through [mise](https://mise.jdx.dev), which pins Node 24 and Java 21 for this repo only, so the machine's other Node versions stay untouched.

```sh
brew install mise
mise install
mise x -- npm ci
mise x -- npm run verify
mise x -- npm run smoke:emulator
```

`mise install` installs the runtimes pinned in `mise.toml`. `verify` refuses any Node but 24 first, then type-checks, lints, tests and builds every workspace, and checks that no build output contains an App Check debug token. `smoke:emulator` starts the Firestore emulator under Java 21 and checks that it answers; its first run downloads the emulator once.

```sh
mise x -- npm run test:rules
mise x -- npm run build -w apps/extension
mise x -- npm run eval
```

`test:rules` runs the Firestore security-rules suite against the emulator, under the Java 21 that mise pins. `build -w apps/extension` builds the side-panel shell into `apps/extension/dist`, ready for Load unpacked; its manifest pins the extension ID the hosted app trusts. `eval` replays the committed recordings through the router and rewrites the reports and the evaluation section, and `verify` runs it with `--check`.

The repo is wired to the public web config of the `ratchet-hybrid-ai` Firebase project, in `apps/web/src/platform/firebase-config.ts`. App Check is enforced there, so `npm run dev -w apps/web` serves the app locally, but its cloud calls need an App Check debug token registered to that project. A fork needs a Firebase project of its own.

## Workspaces

- `apps/web`: the hosted app (Preact and Vite, with a precache service worker), served by Firebase Hosting.
- `apps/extension`: the Chrome extension shell, whose side panel frames the hosted app.
- `packages/bridge`: the origin-checked `postMessage` contract between the app and the extension.
- `packages/router`: the policy engine that routes each request between Gemini Nano and cloud Gemini.

## License

Apache License 2.0, for the code and the dataset alike. See [LICENSE](LICENSE).

The architecture diagram was drawn with [stack-diagram](https://github.com/caru-ini/stack-diagram), with logos from [svgl](https://svgl.app) and icons from [Lucide](https://lucide.dev). The Chrome, Firebase, Gemini, Preact, TypeScript and Vite logos are trademarks of their owners, and showing them implies no endorsement.
