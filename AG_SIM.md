# AG_SIM — Round 3 (`monte-carlo.js` Audit & Verification)

Files updated/added in QA copy only (original untouched):
- `src/engines/monte-carlo.js` (SHA256 `D4F94C785501851D12D05CB4083683C7F1CE125AAA9A1575F8C50F136E1A18FA`)
- `tests/simulation.mjs` (new)
- `AG_SIM.md` (new)

## Fixes (API preserved)
- Fallback picks now enforce `!locked.has(c) && !bannedNow.has(c)`, prefer role-eligible champs before off-role fallback, and count exhausted slots cleanly without crashing.
- Deduplicated roster `mains` (`new Set`) and `uniqueA`/`uniqueB` ban pools to avoid duplicate comfort inflation and skew.
- Turn order respects `sidePattern[g % sidePattern.length]`; `sumComfort` and `collapse` reflect the active team's pool at pick time.
- Fixed `seed = 0` aliasing to `424242` in `mulberry32`.
- Clamped invalid scores, rejected `3-3` via `RangeError`, handled already-won `3-0`/`0-3` cleanly with `null` conditional metrics, and emitted final `100%` in `onProgress`.
- Added additive telemetry: `integrity`, `reachedCounts`, `alreadyDecided`, `startWinsA`, `startWinsB`. Heuristic/logistic labels remain explicitly experimental.

## Verification (Node 22.24.0)
- `tests/simulation.mjs`: **10 / 10 PASS** (exit `0`) — includes pool legality, fallback ban guard, total exhaustion, dedup, seed determinism & `seed=0`, `3-0`/`0-3`/`3-3`, partial scores `2-0`/`2-1`/`1-2`/`2-2`, conditional monotonicity, progress `100%`.
- `tests/node-smoke.mjs`: **8 / 8 groups PASS** (exit `0`).
- **Performance (`2,000` sims, seed `2026`):** `166 ms` (`A=70%`, `SE ±1.02%`, `reach=[100,100,100,73,35]`, `outcomes={"3-0":371,"3-1":490,"3-2":548,"2-3":160,"1-3":258,"0-3":173}`).
