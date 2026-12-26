# AG_AUDIT — Grouped Holdout Calibration & Scouting Hardening

Scope (QA copy only; original untouched; no `app.js` or prior tests edited):
- `src/engines/calibration-engine.js` (`SHA256: 2C8A2C4610C95DC0EC55DD49784F5A8FAE0F894B82350F5B4F5CD47F572D36AC`)
- `tests/holdout.mjs` (new)
- `src/engines/pair-synergy.js` (`SHA256: E421AC9D0EFF3349EAF8114279734EA359FB4D224F54496296703260219F3D69`)
- `src/engines/opponent-exploits.js` (`SHA256: 1810753095A0F2DC098CAD55DF8ADA952E19837FCF278C81CAFF95EDDC7D4162`)
- `tests/scouting.mjs` (new)
- `AG_AUDIT.md` (new)

---

## Stage 1–2 — `calibration-engine.js` & `tests/holdout.mjs`

### Additive API (for Codex integration)
```js
evaluateSeriesHoldout(games, buildSamples, {
  minSamples = 25,
  trainRatio = 0.7,
  groupBy = 'series-and-day', // 'series-and-day' | 'series' | 'day'
  buildMode = 'auto'          // 'auto' | 'split' | 'array'
} = {})
```
- `buildSamples` preferred leak-free form: `(trainGames, valGames) => ({ train: Sample[], val: Sample[] })`. Pass `buildMode: 'split'` when using default parameters (since `fn.length < 2`).
- Simple form: `(orderedGames) => Sample[]` aligned 1:1 with `orderedGames`.
- Existing `evaluateDraftCalibration(samples, { minSamples, trainRatio, groupBy })` preserved; automatically groups when `seriesId` or dates exist, and falls back to `splitMode: 'index-fallback'` when absent.
- Additive result fields: `splitMode`, `totalInputSize`, `droppedSamples`, `coverage` (computed, never hardcoded `1`), `deltaBrier`, `deltaLogLoss`, `brierSkillScore`, `leakageAudit` (`ordering`, `groupsTrain`, `groupsVal`, `sharedSeriesIds`, `sharedDays`, `zeroSeriesLeakage`, `zeroDayLeakage`), `trainGamesCount`, `valGamesCount`. `calibrated` remains `false`; `beatsBaseline` reports strictly whether the model beat `0.50` on the holdout.

### Real Bugs Fixed
- Union-find atomic grouping prevents multi-game series **and** overlapping calendar days from crossing train/val.
- `brierScore`, `logLoss`, `calibrationCurve`, `fitLogisticModel`, `predictLogistic`, and `sigmoid` now validate finite ranges, `{0,1}` labels, and length mismatches (dropping corrupted pairs cleanly instead of returning `NaN`).
- Invalid games (`valid === false`) excluded before splitting.

### Result (Node 22.24.0)
- `tests/holdout.mjs`: **`7 / 7 PASS`** (exit `0`).

---

## Stage 3–4 — `pair-synergy.js`, `opponent-exploits.js` & `tests/scouting.mjs`

### Additive API & Signatures Preserved
- `computePairSynergies(dataset, teamId = null, { minGames = 2, limit = 10, halfLifeDays = Infinity, prior = { alpha: 5, beta: 5 }, sideBiasThreshold = 0.8 } = {})`
  - Added `decided`, `unknownOutcomes`, `adjWinRate`, `effectiveN`, `confidence`, `gd15SampleSize`, `blueGames`, `redGames`, `dominantSide`, `sideBiasFlag`.
- `detectOpponentExploits(dataset, teamId, metrics, { minSideGames = 3, minObjectiveGames = 4, minBaronSamples = 3, minSplitGames = 3, minAnchorGames = 4 } = {})`
  - Added `sampleSize`, `evidenceAvailable`, `sideBalance`, `caveat`.

### Real Bugs Fixed
- `pair-synergy.js`: skips `valid === false`, malformed/duplicate role picks, and same-team rows; cross-checks `winnerSide` vs `winnerTeamId` (contradictions become `null` unknown); guards `Number.isFinite(g.gd15)` (prevents `NaN`/`Infinity` poisoning); sorts unknown outcomes (`adjWinRate: null`) below real decided rates instead of treating them as `0%`; flags side bias (`>=80%` single side with `>=3g`).
- `opponent-exploits.js`: blocks tiny/skewed false alerts (`1B/1R` `SIDE_GAP`, `5/1` `TEMPO_CLIFF`, `n=1..2` objective/Baron alerts); enforces `valid !== false` and `Number.isFinite(durationSec) && durationSec > 0`; uses `min(sideA, sideB)` for split confidence instead of inflated combined `N`; selects true max-`games` anchor even if `topPicks` is unsorted; flags `sideConfounded` caveats.

### Results & Timing (Node 22.24.0)
- `tests/scouting.mjs`: **`8 / 8 PASS`** (exit `0`).
- `tests/node-smoke.mjs`: **`8 / 8 groups PASS`** (exit `0`).
- Sample run on synthetic dataset (`seed=2026`, `75` valid games split `51` train / `24` val):
  - `computePairSynergies`: **`18.49 ms`** (`10` bot duos)
  - `detectOpponentExploits`: **`3.46 ms`** (`["SIDE_GAP"]`)
  - `evaluateSeriesHoldout`: **`11.4 ms`** (`zeroSeriesLeakage: true`, `zeroDayLeakage: true`, `brier: 0.2477` vs `0.25`, `beatsBaseline: true`, `calibrated: false`).

## Next Steps (For Codex Integration)
- Switch `src/app.js` `buildCalibrationSamples` to `evaluateSeriesHoldout(dataset.games, buildSamples, { buildMode: 'split' })` with leak-free pre-game features (removing constant `comfortDiff=0` and `sideBlue=1`).
- Surface `leakageAudit`, `sideBiasFlag`, `unknownOutcomes`, and `caveat` fields in the UI.
- Add `tests/holdout.mjs` and `tests/scouting.mjs` to CI alongside `pool.mjs`, `lookahead.mjs`, and `simulation.mjs`.
