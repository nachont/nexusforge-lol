# Verification log

## 1. Feed boundaries
Changed src/engines/grid-parser.js, tools/nexusforge_etl/event_reducer.py and tests/runner.html in a separate copy. Both implementations now reject replayed IDs before session transitions and check sequences inside sessions. No existing assertions changed.

Before: Node 24.22.3 line 144 and Python 3.12.14 line 39 counted four instead of three. Chrome passed 56/56, then 56/57 after adding a replay regression. After: Node 8/8 groups, Python 1/1, Chrome 57/57. Synthetic fixtures only. Next: test compressed streaming and protect missing data.

## 2. Streaming, protection and missing outcomes

Changed grid-zstd.js, grid-parser.js, byok-coach.js, dataset-adapter.js, macro-analytics.js, app.js, the Python ETL, tests/privacy.mjs, test_stream.py and test_parity.py. Bundled fzstd 0.1.1 and its license. Added byte and line limits to Python and removed the unbounded JS fallback. The first Python run raised io.UnsupportedOperation. A buffered binary reader fixed it. Final results come from the last full state. Session-aware roster joins and unknown winners have regression coverage. Protected map notes are disabled.

Node 22.24.0 smoke 8/8. Privacy script passed the mocked network guard, offline decompression, cap, abort and missing-winner checks. Python 3.12.14 with zstandard 0.26.0 passed 4/4 including a shared Node/Python fixture. Browser 57/57. Only synthetic fixtures tested. Malformed final JSON was tested, not all compressed-frame corruption. Caps limit decoded bytes, not total process memory. Next priority is licensed local validation following eligibility confirmation.

## 3. Draft and evidence

Antigravity changed draft-lookahead.js, pool-pressure.js, tests/lookahead.mjs and tests/pool.mjs. Codex reran 13/13 lookahead and 12/12 pool tests. Integrated the legal lines and complete lineup counts in app.js. Updated calibration-engine.js and monte-carlo.js to separate the experimental simulator from the holdout audit. Used the WebStorm inspection to connect HALF_LIFE_OPTIONS. See JETBRAINS_WORKFLOW.md. Next priority is an independent, series-separated evaluation with documented chronology.

## 4. Release candidate

Updated index.html, styles/draft.css, warroom-export.js, CI, ignore rules, README, methodology, presentation copy and workflow notes. Local Chrome, synthetic data. War room half-life, draft preview, commit, save, reload and restore, Coach Mode, worker cancellation control and rerun, replay, dossier change, self-test 12/12 and HTML export exercised. With network blocked the first run reported 323 console errors and 311 failed requests, including blocked portraits. With Data Dragon accessible and a favicon fix the final run reported 0 console errors and 0 failed requests. A 15 px draft overflow at 390 px was corrected. All six workspaces had zero page overflow at widths 390, 768 and 1366. The cancellation check was immediate, not a long-running cancellation benchmark.

Static review found 128 relative imports resolved and 152/152 unique literal DOM lookups present. No forbidden data extensions found. The original v5 reports predate this work. Hosted CI, publication, official data tests and Riot review are pending. Local 1920 × 1080 review recording has English subtitles, no narration and no public URLs. The video predates the final parser hardening. Next step is eligibility and asset clearance before public release.


## 5. Integrated audit, mobile Coach Mode and CI coverage

Backed up the QA copy outside the repository (`backup-before-ag-iter`, 185 files). Added `tests/integrity.mjs` confirming 20 unique actions, zero Fearless repeats, and uniform `ageDays` per series across 8 synthetic seeds, plus validation label-flip invariance (training samples, validation features, and fitted weights unchanged) and incomplete synthetic GRID null/privacy guards.

Updated `src/app.js` and `styles/draft.css`: guarded War-Room & Monte Carlo projections when team pools are incomplete (`hasUsablePools`, `isMcIntegrityOk`), added `gridWorker` `onerror` fallback, cancelled active workers in `useSeries()`, removed duplicate Vault guard, revoked export Blob URLs, warned when CSV imports produce 0 valid LoL games, surfaced `sideBiasFlag`, `decided`/`unknownOutcomes`, `gd15SampleSize`, `caveat`, `leakageAudit`, `droppedSamples`, `brierSkillScore`, explicit `tag · SIDE` labels, `bestLine` scenarios, `roleDeltas`, and `Adv/Exp` scores inside Coach Mode, and fixed mobile `390px` horizontal overflow in Coach Mode (`507px → 390px`).

Added `tests/holdout.mjs`, `tests/scouting.mjs`, and `tests/integrity.mjs` to `.github/workflows/ci.yml`. Updated `METHODOLOGY.md` and `README.md` to match exact Kuhn matching and atomic series+day holdout grouping.

All verified locally on synthetic data (Node 22.24.0, Python 3.12.14, Chrome headless via Playwright): 9/9 Node suites (`node-smoke`, `lookahead` 13/13, `privacy`, `pool` 12/12, `series`, `simulation` 10/10, `holdout` 7/7, `scouting` 8/8, `integrity` 3/3), Python `unittest` 4/4 (JS↔Python parity green with Node on PATH), `tests/coach.cjs` (`57/57` browser runner + Game 4 + cancel/rerun + protected import 0 outbound calls), Coach Mode `390px`/`768px` (`0px` overflow), swap-side identity labels, and sparse GRID projection withholding. DOM check: `155/155` refs matched (`161` HTML IDs), `0` forbidden files. Hosted CI, official local GRID validation, and genuine JetBrains evidence remain pending.

## 6. Final hardening audit, SVG/map/share safety and release packaging

Hardened remaining edge cases across 16 modules (original `scratch/nexusforge-lol` untouched):
- `fearless-engine.js`: closed-series guard in `getDraftRecommendations`, Bayesian `adjWinRate` in live ban/pick reasoning (never raw small-sample `100%`), symmetric ban synergy check.
- `matchup-engine.js` & `macro-analytics.js` & `statistical-confidence.js`: reject `valid === false` and contradictory/unknown `winnerTeamId`/`winnerSide`; disable recency decay when observations lack finite `ageDays` (`recencyApplied: false`) instead of fabricating `ageDays = 0`.
- `grid-parser.js`, `grid-validator.js`, `dataset-adapter.js`: null non-finite event coordinates, skip self-match win counts in metadata CSV, align `unknownSessionsFiltered` with `INCOMPLETE FEED`, compute real relative elapsed seconds from `occurredAt` (`null` when missing), and fall back to `teamName` when ban `teamId` is absent.
- `warroom-export.js`: CSV formula-injection neutralization (`'${raw}` for non-numeric formula prefixes) and `== null` guards.
- `src/ui/charts.js` & `src/ui/rift-map.js`: XML-escape SVG team labels; skip null/non-finite event & note coordinates and prevent `null <= maxSec` from plotting at `(0,0)`.
- `share-state.js`: strict schema, mode, `bestOf`, `stepIdx`, string-array, and 20 KB length validation on `#draft=` hashes.
- `storage.js`, `rift-notes.js`, `byok-coach.js`, `draft-evaluator.js`: `try/catch` around `localStorage` writes/removals and array guards.
- `index.html`, `tests/runner.html`, `src/app.js`: aligned initial `#lockGameBtn` label (`Record result`) and `adjWinRate == null` guard; `tests/runner.html` runs `57/57` tests; added `tests/hardening.mjs` (10 tests) to `.github/workflows/ci.yml`.
- Built fresh allowlist-only static archive `../nexusforge-lol-deploy.zip` including bundled `src/vendor/fzstd/`.

External items honestly still pending: hosted Cloudflare HTTPS deploy and final narrated video/Devpost submit. (Fresh `WebStorm 2026.3.2` screenshot captured locally in `../release-v6/jetbrains-webstorm-nexusqa.jpg`.)

## 7. Real GRID LoL schema verification & GitHub Actions CI green

- Published clean repository (`88` allowlisted files, `0` GRID data, `0` `.idea/`) and confirmed GitHub Actions CI green on all 3 jobs (`GRID License-Leak Guard`, `JS Engine Smoke Suite`, `Python ETL Unit Tests`).
- Verified read-only against local `stl-hackathon-2026-grid-starter` outside the repository (zero proprietary rows copied or committed): `meta/*.csv` (`1,741` LoL rows → `1,697` valid, `44` invalid excluded, `44` teams, `METADATA ONLY`, `protected: true`) plus three representative `.jsonl.zst` LoL feeds (`~40.1 MB` raw decompressed via bundled offline `fzstd`, exact JS↔Python line/byte/session/validity parity).
- Fixed three real-data schema bugs uncovered only by testing real GRID LoL feeds:
  1. `grid-parser.js`: read player coordinates from `actor.state.game.position` / `target.state.game.position` (fallback to `state.position`), restoring `148/148` and `78/78` Rift coordinates (previously `0`).
  2. `grid-parser.js`, `macro-analytics.js`, `rift-map.js`: match real elemental/elder drakes (`slayMountainDrake`, `slayOceanDrake`, `slayHextechDrake`, `slayCloudDrake`, `slayInfernalDrake`, `slayChemtechDrake`, `slayElderDragon`) and Atakhan (`slayVoraciousAtakhan` / `slayRuinousAtakhan`), restoring real `firstDrakePct` and map markers.
  3. `grid-parser.js`: scope `draftActions` and `timelineEvents` per `gameId` from `seriesStateDelta.games[0].id`, fixing multi-game ban inflation (`90` → `[10, 10, 10]` across 3 games).
- Added a synthetic real-schema regression test in `tests/hardening.mjs` (`11/11`) and re-ran full local gate (`10/10` Node suites, `4/4` Python tests, `57/57` Chrome `tests/coach.cjs`, `0` failures).
