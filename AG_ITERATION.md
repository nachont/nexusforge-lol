# AG_ITERATION — Autonomous QA Copy Sprint Log

Backup created inside `NexusQA` outside the repo (`backup-before-ag-iter`, 185 files). Original `scratch/nexusforge-lol` untouched.

## Stage Summary

1. **Stage 1 — Synthetic integrity & leakage invariance (`tests/integrity.mjs`, new):**
   - Verified across 8 seeds (`202612, 42, 12345, 99999, 7, 0, 2026, 777`): every game has 20 unique actions (`5 BB + 5 RB + 5 BP + 5 RP`), zero Fearless repeats across games in a series, and uniform `ageDays` per `seriesId`.
   - Verified flipping every validation game's outcome leaves `train` samples, `val` feature vectors, and fitted logistic `weights`/`bias` identical (`zeroSeriesLeakage: true`, `zeroDayLeakage: true`, `calibrated: false`).
   - Verified incomplete synthetic GRID CSV (`winner` blank, `session_valid=false`, `session_valid=""`, BOM, quotes) and truncated JSONL stay `protectedData: true` and null-safe.
2. **Stage 2 & 3 — UI provenance/bias/coverage, pool safety, Vault & Worker guards (`src/app.js`):**
   - Guarded War-Room (`lastMc`) and Stress Test projections via `hasUsablePools` and `isMcIntegrityOk` so incomplete/sparse rosters show `N/A` (`Incomplete team pools — projection withheld`) instead of synthetic defaults.
   - Cancelled active `simWorker` inside `useSeries()`, added `gridWorker` `onerror` fallback, validated saved Vault snapshot team IDs (`blueTeamId !== redTeamId`), removed duplicate `isProtected()` branch, revoked export `Blob` URLs, and warned loudly if a CSV import yields 0 valid LoL games.
   - Surfaced `ex.caveat`, `leakageAudit` (`Series leak`, `Day leak`, `droppedSamples`, `BSS`), duo `Dec/Unk`, `Obs → Adj WR%`, `Conf`, `Side B/R` + `Bias` badge, and `gd15SampleSize`.
3. **Stage 4 — Game 4 Coach Mode & mobile UX (`src/app.js`, `styles/draft.css`):**
   - Added explicit `${teamA.tag} · BLUE` / `${teamB.tag} · RED` labels (eliminating side-swap confusion), disjoint lineup counts for both teams, `bestLine` scenario text, `roleDeltas`, `Adv / Exp` scores, and clearer draft-complete exit cue.
   - Caught and fixed real `390px` horizontal overflow inside `#coachOverlay` (`507px → 390px`, `coach-grid: 370/370`).
4. **Stage 5 — Test execution & CI (`.github/workflows/ci.yml`):**
   - Added `tests/holdout.mjs`, `tests/scouting.mjs`, and `tests/integrity.mjs` to CI.
   - Node `v22.24.0`: `9/9` suites PASS (`node-smoke`, `lookahead 13/13`, `privacy`, `pool 12/12`, `series`, `simulation 10/10`, `holdout 7/7`, `scouting 8/8`, `integrity 3/3`).
   - Python `3.12.14` (`zstandard 0.26.0`, Node 22 on PATH): `4/4` `unittest` PASS (`0.111s`, parity green).
   - Chrome headless (`tests/coach.cjs` with Playwright): **`57/57`** `runner.html`, Game 4 timer/lockouts/restore, closed series, in-progress worker cancel/rerun, protected import (`0` outbound calls, zero `NaN`/`undefined`/`null%`/`N/A%` across all 6 tabs).
   - Extra Chrome headless check: `390px`/`768px` Coach Mode `0px` overflow, swap-side labels (`CVG · BLUE` / `C9D · RED`), and sparse GRID metadata withheld projections (`PASS`).
   - Static audit: `155/155` `$('id')` matched (`161` HTML IDs), `0` forbidden files.
5. **Stage 6 — Docs (`METHODOLOGY.md`, `README.md`, `PROGRESS.md`):**
   - Updated stale Kuhn matching & series+day holdout text in `METHODOLOGY.md`, synced test commands in `README.md`, appended Section 5 to `PROGRESS.md`.

## Concrete Remaining Risks

1. **Zero real GRID validation yet:** all parity/streaming/holdout tests use synthetic fixtures; real `stl-hackathon-2026-grid-starter` series (`2885343` multi-session, invalid series, large `.jsonl.zst` archives) remain untested locally.
2. **Heuristic assumptions uncalibrated:** champion vectors, `DEFAULT_DEPLETION_ASSUMPTIONS` burn rates, lookahead weights (`λ=0.45`, `μ=0.35`), and Monte Carlo transition probabilities remain unvalidated heuristics (`calibrated: false`).
3. **Offline portrait errors in restricted networks:** blocked Data Dragon HTTPS triggers clean monogram fallbacks but logs console network errors if CDN is unreachable without service-worker caching.
4. **Hosted CI & real JetBrains submission evidence pending:** GitHub Actions has not yet run on a remote push, and real JetBrains IDE screenshots/diff for `AI_SHOWCASE.md` still need user confirmation (note `.idea/` already exists in this copy from WebStorm inspection).
5. **Worker/Zstd total process memory:** byte caps bound decoded payload size, not total browser/Python RSS under adversarial compression bombs or huge DOM history.

## Stage 7 — Final Hardening Pass (`/goal`)

- Fixed Bayesian WR & closed-series guard in `fearless-engine.js`, unknown/contradictory winner handling & undated recency disable (`recencyApplied: false`) in `matchup-engine.js` / `macro-analytics.js` / `statistical-confidence.js`, non-finite coordinate & self-match guards in `grid-parser.js`, `unknownSessionsFiltered` alignment in `grid-validator.js`, real elapsed seconds & `teamName` ban fallback in `dataset-adapter.js`, CSV formula-injection neutralization in `warroom-export.js`, SVG XML escaping in `charts.js`, null-coord/null-sec guards in `rift-map.js`, strict `#draft=` schema validation in `share-state.js`, `try/catch` storage resilience in `storage.js`/`rift-notes.js`/`byok-coach.js`, array guards in `draft-evaluator.js`, and aligned UI/test labels (`index.html`, `tests/runner.html`, `app.js`).
- Added `tests/hardening.mjs` (`10/10 PASS`) and wired it into `.github/workflows/ci.yml`.
- Verified `3` viewports (`390x844`, `768x1024`, `1366x768`) × `6` workspaces + Coach Mode: `0` errors, `0` horizontal overflow.
- Built fresh allowlist-only `NexusQA/nexusforge-lol-deploy.zip` including `src/vendor/fzstd/`.
