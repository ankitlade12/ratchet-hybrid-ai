# Ratchet

Ratchet is a support-ticket assistant for small support teams. It triages each ticket (category, urgency and key fields) and drafts a reply. It ships as a hosted web app and a thin Chrome extension whose side panel shows the same app.

Each request goes either to Gemini Nano on the device or to cloud Gemini, both through Firebase AI Logic. The choice rests on how often each model's answers have matched the team's final answers: more work moves on-device as Nano proves itself on that team's tickets, and every answer shows where it ran and where the ticket text went.

Ratchet is an entry in the #BuildHybridAI 2026 hackathon (Web/Chrome).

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

## Workspaces

- `apps/web`: the hosted app (Preact and Vite, with a precache service worker), served by Firebase Hosting.
- `apps/extension`: the Chrome extension shell, whose side panel frames the hosted app.
- `packages/bridge`: the origin-checked `postMessage` contract between the app and the extension.
- `packages/router`: the policy engine that routes each request between Gemini Nano and cloud Gemini.

## Evaluation

<!-- ratchet:evaluation:start -->
<!-- ratchet:evaluation:end -->

## License

Apache License 2.0. See [LICENSE](LICENSE).
