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

## Follow-up local hardening & evidence audit (Cycles 5–12)

Subsequent test-driven audits inside the local QA copy (synthetic fixtures only, no real GRID reads or external pushes) caught and fixed additional real defects without relaxing prior assertions:
- **Ban-step evidence coherence (Cycle 5):** visual inspection of `release-v7/coach-game4.png` caught `#3 Jayce` showing opponent `2g · Very Low` in reasons alongside `Evidence: 0g · Conf: Moderate`. Fixed `draft-lookahead.js` to read `oppStats` on ban steps and `evidence-engine.js` to report `'None'` at `0g` (`release-v9/coach-game4.png` confirms `2g · Very Low`).
- **JS↔Python integer-`0` rollback bug & UTF-8 caps (Cycle 9):** a new parity test caught `makeGameKey()` turning `gameId = 0` into `'unknown'`, letting a rolled-back game slip through as valid in JS (`['0', 'keep']` vs `['keep']`). Fixed both reducers, deducted `-14` on `unknownSessionsFiltered` in `grid-validator.js`, matched UTF-8 byte `maxLineBytes` and positive caps in `grid-zstd.js`, and added `role="img"` + `<title>` to all 4 SVG charts.
- **Persistence, Worker lifecycle & Bayesian guards (Cycles 11–12):** fixed colliding Vault snapshot IDs, added `persisted` tracking, cleared stale `practiceBackup` on Vault load/reset, cancelled active `simWorker` on side swap/game lock/series reset, bounded `cancelledIds`, clamped `wins <= games` in `adjustedWinRate`/`betaCredibleInterval`, dropped non-boolean `won` entries in `estimateWeightedWinRate`, and rendered 95% Beta credible intervals in the Overview Target-Ban table.
- **Demo integrity:** fixed earlier duration/reload mismatches via `t=0` anchoring, `tpad`, CFR encoding (`5,100` frames at `30 fps` / `170.000 s`), and a second browser tab for `runner.html` / `webstorm-diff.html` so the exported report preserves G1–G3 intact.

## Second Comparable WebStorm 2026.3.2 Headless CLI Inspection

Running **WebStorm 2026.3.2 (build `WS-263.9005.87`)** via `inspect.bat` in headless offline CLI mode (`Project Default` profile, `-v2 -format xml`, zero GUI windows) on clean isolated copies of all 38 files under `src/` (excluding vendored `src/vendor/fzstd/`) produced verifiable before/after deltas (both runs exited `0`, zero warnings suppressed):
- `ES6UnusedImports`: `2 → 0` (`−2`, removed unused `ROLES` imports in `src/data/synthetic-league.js` and `src/app.js`).
- `UnnecessaryLocalVariableJS`: `2 → 0` (`−2`, removed redundant `badge` and `synAll` temporaries in `src/app.js`).
- `TrivialIfJS`: `1 → 0` (`−1`, simplified champion filter predicate in `src/app.js`).
- `ES6MissingAwait`: `1 → 0` (`−1`, added `await renderWarRoom()` inside `boot()` in `src/app.js`).
- `DuplicatedCode`: `6 → 4` (`−2`, extracted shared `resolveTeamGameOutcome()` in `src/engines/macro-analytics.js`).
- `JSUnusedGlobalSymbols`: `2 → 2` (retained public catalog exports `ROLE_LABELS` and `getDataDragonVersion`).

## Final Data-Integrity, Privacy & Usability Hardening Summary

Additional test-driven audits across local synthetic fixtures resolved subtle correctness, privacy, and accessibility bugs before final delivery (`30/30` automated groups passing, `EXIT_CODE: 0`):
- **Order-invariant provenance:** separated explicit match roles (`FLEX` tie counts, `N/A` when undocumented), team side deduction (`explicit`/`elimination`/`unknown`/`conflict`), and distinct string `characterId` tracking across both JS and Python.
- **`character.id` replacement parity (`A→B→A`):** fixed `mergePartialState` / `merge_partial_state` so an explicit ID change replaces the `character` object without carrying stale names/attributes, and updated `finalize()` to read `mergedState` directly so `A→B→A` never resurrects stale names.
- **Privacy minimization & leak prevention:** tagged opaque non-numeric ban-only IDs, separated curated catalog match from protected source ID redaction (`redacted_protected_id_count` vs `redacted_outside_catalog_id_count`, collision-safe), minimized CLI `feed_audit` output via explicit allowlist (`include_valid_games=False`), replaced eager JSONL buffering with lazy `iter_jsonl_envelopes()`, and added extension-agnostic binary/symlink-safe `tools/check_report_leaks.py` to CI.
- **Keyboard accessibility & A4 print fidelity:** verified pure-keyboard end-to-end flow (`53` keystrokes, zero `page.focus`/`click`, desktop & mobile, zero shortcut hijacking during typing), fixed hidden-opener focus loss and Vault restore focus, added deterministic `importSeq` upload sync, removed raw `"bipartite"` jargon from the HTML brief, and confirmed `688×1017` A4 print wrapping (`Q×150 + ENDNOTE` and 120-char IDs, `0` clipping, `0` Coach↔HTML parity gaps).

See [JETBRAINS_WORKFLOW.md](JETBRAINS_WORKFLOW.md) for the full sanitized WebStorm table and reproduction steps. Live demo: https://nachont.github.io/nexusforge-lol/. No Junie, Air, or JetBrains AI Assistant session is claimed.
