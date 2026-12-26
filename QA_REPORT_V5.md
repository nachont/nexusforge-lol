> Historical Antigravity baseline. See [PROGRESS.md](PROGRESS.md) for the current local checks.

# Final QA & Verification Report — NexusForge v5

**Date:** 2026-12-24  
**Project:** `nexusforge-lol` v5 (v4 backup preserved at `../nexusforge-lol-v4-backup`)  
**Target Hackathon:** Cloud9 x JetBrains — Sky's The Limit 2026 (Category 2: League of Legends)

## 1. Static Integrity Audit (PowerShell)

| Check | Result |
| --- | --- |
| Total project files | `62` (before adding `BENCHMARKS.md` / `QA_REPORT_V5.md`) |
| Proprietary GRID file leaks (`.zst`, `.jsonl`, `.parquet`, `.sqlite`, `.duckdb`, `grid-cache`) | **`0`** |
| Broken ES module relative imports (`src/`) | **`0`** |
| Broken test relative imports (`tests/`) | **`0`** |
| HTML DOM IDs matched (`index.html` vs `$('...')` in `src/app.js`) | **`150 / 150` matched** (`156` total HTML IDs, `0` missing, `0` duplicates) |

## 2. Live Browser QA (`http://127.0.0.1:8790/`, Chromium webview)

- **Console errors:** **`0`**
- **Failed local HTTP requests:** **`0`** (`50 / 50` HTTP `200` on `/` + HTTP `200` on `/tests/runner.html`)
- **Riot Data Dragon sync:** Loaded **`Patch 16.24.1 · 173 Champs`**
- **Browser regression suite (`tests/runner.html`):** **`56 / 56 PASSED`** (`0` failed)
  - Verified async fix: `BYOK Coach blocks outbound requests when protectedData=true — local-privacy-guard`
- **In-App Self-Test (Tab 6):** **`12 / 12 PASS`**
- **Tab 1 (War-Room Overview):** Verified `SYNTHETIC DEMO` badge, `Obs / Adj` win rates, `Neff`, `Est. Draft Adv.`, and dynamic Half-Life decay (`30d`: `68% → 57.5%`, `Neff 24.63 High` ↔ `7d`: `68% → 50%`, `Neff 11.98 Moderate`).
- **Tab 2 (Fearless Draft Room) & Coach Mode:**
  - Verified non-destructive **What-If Preview** (`#whatIfBanner` kept turn at `BB1`).
  - Verified **Commit Decision** advanced `BB1 → RB1` and incremented Decision History (`1`).
  - Verified **3-Strategy Comparison** & **5-role non-double-counted Pool Pressure Table**.
  - Verified **Full-Screen Coach Mode** fits cleanly in `1280×720` with footer controls accessible and zero blocking scrollbars; closes cleanly with `Escape`.
  - Verified **Shortcuts Modal (`?`)** paints visibly and closes with `Escape`.
- **Tab 3 (Bo5 Monte Carlo Web Worker):**
  - Verified `2,000 Sims` (`154–193 ms`, `3-0..0-3` SVG bars, conditional `reach` labels `G1 100%..G5 36%`).
  - Verified **Calibration Audit** chronological 70/30 split (`Train: 56, Val: 25 · Brier: 0.2434 vs 0.25 · Log Loss: 0.68 vs 0.6931 · Coverage: 100%`).
  - Verified **Full Bo5 Script Simulator** (`5 games · 50 unique champions`).
- **Tab 4 (Macro & Rift Replay):** Canvas `580×580`, Play/Pause clock progression verified, zero errors.
- **Tab 5 (Team & Player Dossiers):** All 4 tables rendered cleanly (`5` players, `34` champion pool rows w/ `Obs WR%`, `Adj WR% (95% CI)`, `Neff`, `Conf`, `curated` badges, `7` bot duos, `7` mid-jgl duos); zero `null`, `NaN`, or `undefined`.
- **Tab 6 (GRID Lab & Perf Bench):** Verified `Open Full 56-Test Suite ↗`, `12 / 12 PASS`, and real `Run Perf Bench` output (recorded in `BENCHMARKS.md`).
- **Responsive Viewports:**
  - `760×900`: `scrollWidth <= 760px` (zero horizontal overflow), nav tabs wrapped cleanly onto 2 rows.
  - `1280×720`: Draft board & Coach Mode aligned cleanly without clipping critical controls.

## 3. Bugs Caught & Fixed During QA

1. `tests/runner.html`: Fixed async test wrapper so `BYOK Coach` prints `local-privacy-guard` instead of `[object Promise]`.
2. `src/app.js`: Upgraded Web Worker cancel from queued `postMessage('cancel')` to immediate `simWorker.terminate()` + clean respawn.
3. `src/app.js`: Improved spacing/right-alignment on Coach Mode `LIKELY ENEMY RESPONSES` rows.
4. `index.html`: Updated test link label `55-Test` → `56-Test` and added 1-click **`Run Perf Bench`** button.

## 4. Honest Remaining Limitations & Pending Steps

1. **Web Worker mid-run Cancel observation:** Although `simWorker.terminate()` is wired cleanly and `#mcCancelBtn` enables immediately on start, the 10,000-sim Web Worker finished in `618–643 ms` before automated IPC-delayed clicks arrived. Manual click on slower devices or larger runs interrupts immediately.
2. **Brief portrait flash on cold reload:** Data Dragon images render cleanly once fetched; brief empty boxes appear only during initial network fetch.
3. **Node.js & Python tests NOT executed locally:** `node` and `python` are not installed on Windows PATH in this environment; `tests/node-smoke.mjs` and `tools/tests/test_etl.py` are prepared for GitHub Actions CI (`.github/workflows/ci.yml`).
4. **Real GRID starter data validation pending:** No authorized local clone of `stl-hackathon-2026-grid-starter` exists in this workspace; contract-shaped synthetic fixtures validate caveats instead.
5. **JetBrains IDE eligibility requirement pending:** Genuine usage inside WebStorm / PyCharm (plus real screenshots/diff in `AI_SHOWCASE.md`) must be performed by the user prior to Devpost submission. No `.idea/`, `.junie/`, or `.air/` artifacts were fabricated.
6. **Offline asset failure test:** Not simulated via DevTools offline toggle in this automated pass; monogram portrait fallbacks (`onerror`) and zero-backend ES modules are implemented in code.
