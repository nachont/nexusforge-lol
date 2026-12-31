# Methodology & Mathematical Transparency — NexusForge v5

All formulas are deterministic, configurable, and exposed directly in code without hidden black-box services.

## 1. Bayesian Win-Rate Smoothing (`src/engines/statistical-confidence.js`)

To prevent small-sample mirages (e.g., treating 4–0 as a 100% pick), NexusForge applies a Beta-Binomial posterior mean with configurable prior (`α = 5, β = 5` default):

$$\hat{p} = \frac{wins + \alpha}{games + \alpha + \beta}$$

Example: **4 wins / 4 games** (`100%` observed) → `(4+5)/(4+10) = 64.3%` adjusted (`Low` confidence).

Approximate 95% credible intervals are calculated from the posterior Beta variance and clamped cleanly to `[0, 1]`. Contextual priors (`buildContextualPrior`) exclude the current `gameId` so games are never double-counted.

## 2. Recency Decay & Effective Sample Size

Historical observations receive exponential decay weights controlled by the topbar Half-Life selector (`7d`, `14d`, `30d`, `60d`, `All history`):

$$w_i = 2^{-\frac{age_i}{halfLife}}, \qquad N_{eff} = \frac{(\sum w_i)^2}{\sum w_i^2}$$

Confidence tiers (`None`, `Very Low`, `Low`, `Moderate`, `High`) are driven by `N_eff` rather than raw game counts.

## 3. Lane Matchup Hierarchical Smoothing (`src/engines/matchup-engine.js`)

Separates champion baseline edge, side advantage, player comfort, patch relevance, and direct matchup history. When `directGames === 0`, the engine returns `available: false`, `observedWr: null`, and `adjustedWr: null` — never fabricated matchup win rates.

## 4. Fearless Future Impact (`src/engines/draft-lookahead.js`, `pool-pressure.js`)

A **pruned adversarial beam search** (not an exact minimax solver), bounded by `{ searchDepth: 3, beamWidth: 8, maxCandidates: 12, timeBudgetMs: 350, deterministicSeed: 2026 }`, optimizes:

$$U(a) = V_{current}(a) + \lambda V_{future}(a) - \mu Risk(a)$$

Default weights: `λ = 0.45`, `μ = 0.35`.

**Flex non-double-counting:** `analyzePoolPressure` uses **exact Kuhn augmenting-path bipartite matching** (`solveExactRoleCoverage`, `maxSingleRosterMatching`) to find the maximal number of disjoint five-role lineups (`exactFullRosters`, `exactComfortFullRosters`) and assign eligible champions uniquely without double-counting. Future depletion rates (`DEFAULT_DEPLETION_ASSUMPTIONS`) are mode-aware (`standard=0`, `soft=1.0/1.0`, `hard=1.7/1.3`, `ironman=2.5/1.8`) and explicitly flagged `source: 'heuristic-assumption'`, `empiricallyValidated: false`.

## 5. Conditional Bo5 Monte Carlo & Calibration (`monte-carlo.js`, `calibration-engine.js`)

- Uses seeded Mulberry32 PRNG for reproducible runs (`500`, `2,000`, `5,000`, `10,000`).
- Respects current series score (`startWinsA`, `startWinsB`) and stops immediately when either team reaches **3 wins**.
- Game 4–5 win rates and role-collapse cells are **conditional on series reaching that game** (`reachProbPct[g]`). Unreached games return `null` (`N/A`).
- Separates Monte Carlo **sampling standard error** (`±sqrt(p(1-p)/N)`) from model uncertainty.
- `evaluateDraftCalibration` runs an L2-regularized logistic regression on a **chronological 70/30 split**, reporting Brier Score, Log Loss, coverage, and 5-bin calibration curve against a constant `0.50` coinflip baseline. When uncalibrated or below minimum sample size (`25` games), outputs are labeled explicitly as **Estimated Draft Advantage — Experimental simulation**.
## Interpretation and limits for this build

The search evaluates legal moves on clones, including consecutive moves by the same side. The displayed line is one scenario. A node or time limit can shorten it and affect rankings on slow hardware. Utility is a ranking score.

A complete lineup is a set of five distinct champions covering all five roles. Bipartite matching finds the largest number of disjoint lineups in the supplied pool. The result is exact for those role labels. Future depletion remains an assumption. In Hard Fearless the default rates are 1.7 viable and 1.3 comfort champions per role per remaining game.

The audit orders games by decreasing age in days and groups atomically by **series AND calendar day** via union-find closure in `evaluateSeriesHoldout` (`zeroSeriesLeakage: true`, `zeroDayLeakage: true`). Same-day games never contribute to each other's features, and flipping validation labels does not alter training samples, validation features, or fitted weights. It uses prior team win rates, prior champion selection frequencies, composition differences and alternating team perspective. Missing age disables the audit. The included league is synthetic and its ages are simulated. `calibrated` remains `false`; beating a baseline on one holdout (`beatsBaseline: true`) does not establish real-world calibration. The simulator always uses its separate experimental heuristic in the UI. Sampling error describes variation across simulations under these assumptions.

## 6. Pre-Objective 45s Event Windows & Two-Alternative Comparison

- **`src/engines/pre-objective.js`:** Builds verifiable setup windows `[max(0, obj.sec - 45), obj.sec]` strictly from recorded timestamped events (Dragon/Drake/Elder, VoidGrub, Rift Herald, Baron, Atakhan, Tower). Marks `clamped: true` when `obj.sec < 45`, reports exact coverage (`timedObjectives/totalObjectives`, `timedEvents/totalEvents`), and returns `available: false` (`N/A`) when timestamps or objectives are absent. **Does not infer vision, wards, fog-of-war control, or continuous player positions.** `analyzeSeriesPreObjectiveSummary()` rolls up per-game provenance, coverage, and `N/A` gaps across a series.
- **`src/engines/strategy-comparison.js` (`compareTwoDraftAlternatives`):** Compares any two distinct legal champions for the active turn without mutating `series.current`, `series.history`, or `series.future`. Reports per-role pool deltas (`viableDelta`, `comfortDelta`) via exact Kuhn bipartite matching, disjoint five-role lineup counts before/after, top three likely opponent responses, and bounded lookahead scenarios when inside the top beam.

## 7. Bayesian Clamping, Missing Outcomes & Privacy Controls

- `adjustedWinRate` and `betaCredibleInterval` clamp `wins` into `[0, games]` so posterior probabilities always stay strictly within `[0, 1]`. `estimateWeightedWinRate` drops observations whose `won` field is not a boolean (reporting `droppedInvalid` instead of counting missing results as losses). `macro-analytics.js` returns `null` (`N/A`) for `ciLow`/`ciHigh` when a champion has zero decided games, and the Overview Target-Ban table displays approximate 95% credible intervals `[ciLow–ciHigh%]`.
- On ban steps (`draft-lookahead.js`), evidence is grounded on `oppStats` (never `allyStats`), and zero-sample curated champions report confidence `'None'` rather than `'Moderate'`.
- `grid-parser.js` and `event_reducer.py` share composite identity `makeGameKey` (preserving integer `0`), `mergePartialState` ignoring `null`/`undefined`, BOM-safe JSONL truncation counts, and rollback handling. `grid-zstd.js` enforces positive caps and UTF-8 byte `maxLineBytes` parity with Python `zstd_reader.py`.
- `byok-coach.js` allows remote BYOK calls only over credential-free `https://` (or loopback `http://`), emits `blockedReason: 'insecure-url'` when blocked, and disables outbound calls whenever `protectedData !== false`. `warroom-export.js` neutralizes leading-whitespace CSV formula prefixes, prints a `PROTECTED LOCAL DATA` notice on non-synthetic HTML exports, and marks `exportDraftJson()` with `dataset_mode` and `protected_local_data`.
- Remaining limitations: simulation win rates, opponent responses, and Game 5 pool depletion priors remain uncalibrated heuristics (`calibrated: false`); real-time voice narration and external deployment/submission remain pending.
