# The green browser suite that missed a fourth session

A replayed feed start could finalize a session twice. A coach would see a misleading session count and could lose context for later partial updates. The original 56 browser checks all passed. Node and Python independently counted four sessions in a fixture that expected three.

## Who did what

Antigravity built the initial application and tests. The project owner supplied the earlier ChatGPT diagnosis and an in-memory fix. Codex reproduced both failures on a separate copy, added a Chrome regression that failed before the change, and updated both reducers. The key decision was to distinguish a feed-wide identity from a session-local sequence number. Check the identity before touching the active state. Accept a fresh start with a new ID even when its sequence restarts at one.

The original Node and Python assertions stayed intact. Chrome went from 56/57 to 57/57. The new regression also replays an older start after a legitimate restart. No claim here depends on access to a licensed match.

## How WebStorm affected the implementation

We ran the WebStorm 2026.3.2 offline inspector on src/engines with Project Default. JSUnusedGlobalSymbols.xml identified HALF_LIFE_OPTIONS in statistical-confidence.js. The UI had its own conversion logic. Codex connected the selector to the shared options and kept a 30-day fallback. [View the inspection excerpt and follow-up](tests/inspection.html). The excerpt comes from the original report, before the change. WebStorm also flagged dynamic feed properties such as map bounds. Treat these as schema review prompts. Suppressing them would not validate a feed.

Antigravity then implemented legal multi-action search and exact flex assignment. Codex ran the independent suites and connected scenario lines and complete lineup counts to the draft UI. The team kept the coach in control and separated the historical diagnostic from the simulator.

No Junie, Air or JetBrains AI Assistant session is claimed. The WebStorm contribution was static analysis. The AI contributions came from ChatGPT, Codex and Antigravity.

## Real GRID LoL validation follow-up

After publishing to GitHub Actions (all three CI jobs green, zero proprietary data committed), read-only local testing against three representative `.jsonl.zst` LoL feeds outside the repository (`~40.1 MB` raw decompressed via bundled offline `fzstd`, exact JS↔Python line/byte/session/validity parity) uncovered three schema gaps missed by synthetic fixtures: player coordinates nested under `actor.state.game.position`, elemental/elder drake and Atakhan event names (`slayMountainDrake`, `slayElderDragon`, `slayVoraciousAtakhan`, etc.), and per-game `draftActions` scoping via `seriesStateDelta.games[0].id` (eliminating multi-game ban inflation). All three were fixed and covered by a synthetic regression in `tests/hardening.mjs` (`11/11`), alongside a fresh `WebStorm 2026.3.2` project capture kept locally outside the repo for submission media.
