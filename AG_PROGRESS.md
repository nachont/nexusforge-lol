# AG_PROGRESS — NexusForge QA Copy (`NexusQA/nexusforge-lol`)

**Workspace** — isolated NexusForge working copy.
**Original (`scratch/nexusforge-lol`):** Completely untouched (verified via SHA256 and absent test files).  
**Node runtime** — Node 22.24.0.

---

## 1. Files Modified / Created (Strict Scope: 5 Files Only)

| File | Action | SHA256 |
| --- | --- | --- |
| `src/engines/pool-pressure.js` | Updated | `33322595A4C4612DE465D376072B1B68D0B100B5C00C4BCA2AC2D3C5B5FEFC96` |
| `src/engines/draft-lookahead.js` | Updated | `C4CBD88027E97E59498A7DFCC14F8A8E0DA74FB6EBB40D7B90BF8915E2774FDF` |
| `tests/pool.mjs` | Created | — |
| `tests/lookahead.mjs` | Expanded | — |
| `AG_PROGRESS.md` | Created | — |

Public APIs preserved 100% (`DEFAULT_LOOKAHEAD_CONFIG`, `runFearlessLookahead`, `analyzePoolPressure`, `evaluatePickPoolImpact` plus additive helpers `DEFAULT_DEPLETION_ASSUMPTIONS`, `solveExactRoleCoverage`, `maxSingleRosterMatching`).

---

## 2. Bugs & Weaknesses Caught and Fixed

1. **`pool-pressure.js` — Greedy allocation replaced with exact Kuhn augmenting-path matching (`solveExactRoleCoverage`, `maxSingleRosterMatching`):**
   - Previous greedy loop sorted flex champs by `roles.length` and locked them permanently to the smallest bucket; now round-by-round augmenting paths allow reassigning previously matched flex champs so `exactFullRosters` and `exactComfortFullRosters` are provably maximal with **zero double-counting** and full input-order invariance.
   - Added `roleDeltas` in `evaluatePickPoolImpact` so cross-role flex shifts caused by exact rebalancing are surfaced explicitly (e.g., picking `Rell` in Game 4 shifts `JGL viableDelta: -1` and `SUP comfortDelta: -1`).
2. **`pool-pressure.js` — Soft Fearless over-locking bug fixed:**
   - Previously called `getLockedChampions(series)` without `side`, causing Soft Fearless to wrongly lock the opponent's 5 picks as unavailable for `teamObj`. Now passes `teamSide = getTeamSide(series, teamObj)`.
3. **`pool-pressure.js` — Duplicate player mains & shared flex comfort inflation fixed:**
   - Deduplicates per-player `mains` (`new Set`) and computes exact non-double-counted `comfortAssigned` and `exactComfortFullRosters` over the unique comfort union.
4. **`pool-pressure.js` — Mode-aware explicit depletion assumptions (no invented evidence):**
   - Standard Draft previously applied `1.7` viable burn/game even though pools reset every game; now Standard uses `0`.
   - Centralized all assumptions in `DEFAULT_DEPLETION_ASSUMPTIONS` with `source: 'heuristic-assumption'` and `empiricallyValidated: false` (overrideable via `options.depletionRates`).
5. **`draft-lookahead.js` — Invalid `stepIdx` guard & ban-counter semantic fix:**
   - Added `!Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx >= DRAFT_STEPS.length` safety guard (previously `-1`/`NaN` would throw).
   - Fixed `advMove` and `oppRes` counter-risk/labeling so **ban** steps (`BB1..BB5`, `RB1..RB5`) never mislabel an enemy ban reply as `"Counters <champ>"` or `"Opponent can respond with <champ>"`.

---

## 3. Explicit Depletion Assumptions Table (`DEFAULT_DEPLETION_ASSUMPTIONS`)

All rates below are **uncalibrated planning heuristics (`empiricallyValidated: false`)** — NOT empirically derived from GRID match history:

| Mode | `viableBurnPerGame` | `comfortBurnPerGame` | Rationale |
| --- | --- | --- | --- |
| `standard` | `0` | `0` | Champions reset every game. |
| `soft` | `1.0` | `1.0` | Only own team picks (~1/role/game) lock out. |
| `hard` | `1.7` | `1.3` | Both teams lock 1 pick/role/game minus flex/off-meta variance. |
| `ironman` | `2.5` | `1.8` | Both teams picks and bans lock permanently across series. |

Risk thresholds: `HIGH` (`viable <= 2` or `comfort <= 1`), `MODERATE` (`viable <= 4` or `comfort <= 2`), else `LOW`.

---

## 4. Verification Results (`node-v22.24.0-win-x64\node.exe`)

| Suite | Result | Exit Code |
| --- | --- | --- |
| `tests/pool.mjs` | **`12 / 12 PASS`** (4 adversarial graphs incl. greedy traps & Hall bottlenecks, live catalog conservation, Soft Fearless side isolation, duplicate/flex comfort deduplication, explicit assumptions, override/API/monotonicity, shuffled-order invariance, **30 deterministic random graphs verified against an independent Kuhn `k`-roster oracle**, Game 5 zero-burn + `roleDeltas`) | `0` |
| `tests/lookahead.mjs` | **`13 / 13 PASS`** (API preservation + `compareDraftStrategies`, **all 20 draft turns `0..19`** legality/turn order/determinism/zero mutation, `BB1→RB1→BB2`, `BP1→RP1→RP2` with `adversarialScore <= expectedScore`, Red-side `RP1→RP2→BP2`, `BP2→BP3→RP3`, mixed transitions `RB3→BP1→RP1` / `RP3→RB4→BB4` / `BB5→RP4→BP4`, depth-2 caps, end & invalid `stepIdx`, Standard/Hard/Soft/Ironman Game 2, `maxNodes: 10` & `timeBudgetMs: 0`, Game 4 Hard Fearless w/ 30 locked picks, ban-step counter label check) | `0` |
| `tests/node-smoke.mjs` | **`ALL 8 NEXUSFORGE v5 NODE SMOKE GROUPS PASSED`** | `0` |

### Sample Game 4 Hard Fearless Output (30 picks locked, BP1)

```json
{
  "g4PoolMs": 17.43,
  "exactFullRosters": 3,
  "exactComfortFullRosters": 0,
  "assumptions": "heuristic-assumption",
  "empiricallyValidated": false,
  "lhMs": 28,
  "lhNodes": 136,
  "lhDepth": 3,
  "topPick": "Rell",
  "topLine": ["BP1:Rell", "RP1:Nautilus", "RP2:Varus"],
  "roleDeltas": [
    { "role": "JGL", "viableDelta": -1, "comfortDelta": 0 },
    { "role": "SUP", "viableDelta": 0, "comfortDelta": -1 }
  ]
}
```

### Original Copy Integrity Check

- `scratch/nexusforge-lol/src/engines/pool-pressure.js` SHA256: `E79D327A26E4ED8DD8881F90EA90F72E957598F3C1DB873E8B19430864AB3696` (`SAME=False`)
- `scratch/nexusforge-lol/src/engines/draft-lookahead.js` SHA256: `E93B37769A0B2496162A9562FE9AE3227547B70D536926F086A62512F82C2D55` (`SAME=False`)
- `ORIG_HAS_POOL_TEST=False | ORIG_HAS_LOOKAHEAD_TEST=False | ORIG_HAS_AG_PROGRESS=False`

---

## 5. Next Steps (Outside This 5-File Scope — For Codex / Integration)

1. **Wire new additive fields into UI (`src/app.js`, `index.html`) when integrating:** display `exactFullRosters`, `exactComfortFullRosters`, `roleDeltas`, `bestLine`, `adversarialScore` vs `expectedScore`, and explicit `heuristic-assumption` tooltip/badge.
2. **Calibrate depletion rates empirically (local only):** once Codex finishes GRID ingestion against authorized local series, compute empirical per-role pick/ban burn rates in `hard`/`soft`/`ironman` modes and pass via `options.depletionRates` (`empiricallyValidated: true`) without committing GRID data.
3. **Add `tests/pool.mjs` and `tests/lookahead.mjs` to `.github/workflows/ci.yml`** and mirror relevant cases inside `tests/runner.html`.
4. **Update `monte-carlo.js` / `buildCalibrationSamples()`** (outside this task scope) to remove constant features (`comfortDiff = 0`, `sideBlue = 1`) and use weighted sampling.
5. **Complete mandatory JetBrains IDE evidence** (WebStorm / PyCharm real session & screenshots) before Devpost submission.
