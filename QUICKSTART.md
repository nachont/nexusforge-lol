# Quickstart Guide — NexusForge

## 1. Try Online or Run Locally (Zero Build, Zero Keys)

- **Live GitHub Pages:** https://nachont.github.io/nexusforge-lol/
- **Demo Video (YouTube):** https://youtu.be/13D5XDf3weo (170 s, `1920×1080`, English captions + synthetic Windows SAPI narration `Microsoft Zira Desktop`, `en-US`)
- **Local Python static server (Linux/macOS):**
  ```bash
  python3 -m http.server 8790 --bind 127.0.0.1
  ```
  *(Use `python` instead of `python3` inside an active virtualenv or on Windows.)*
- **Local PowerShell (Windows):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\serve.ps1 -Port 8790
  ```

Open `http://127.0.0.1:8790/` in a modern browser. ES Modules and Web Workers require `http://127.0.0.1`, not `file://`. The default dataset is 100% synthetic (`64` curated analytics champions; optional Data Dragon portraits use heuristic role tags only).

## 2. Two-Minute Judge Walkthrough

1. **War-Room Overview:** Switch **Half-life** from `30d` to `7d` to inspect observed vs Bayesian adjusted WR% and 95% credible intervals `[low–high%]`.
2. **Game 4 Hard Fearless:** Click **Try Game 4 · 2–1 · 30 locked** to open **Coach Mode**, compare `#1 Corki` vs `#2 Maokai`, add an override note, commit manually, and press `Esc` (focus returns cleanly to `#coachModeBtn`).
3. **Compare Alternatives & Vault:** Inspect unique five-role pool deltas, **guaranteed vs conditional Game 5 legality** (Hard locks picks only, never bans), preview non-destructively, then save/reload via the Draft Vault (synthetic mode only).
4. **Bo5 Monte Carlo:** Run `10,000` seeded sims in a Web Worker, cancel mid-run, restart, and inspect conditional Game 4–5 reach plus the separate series+day holdout (`calibrated: false`).
5. **Macro Replay:** Jump to a 45-second pre-objective window (playback pauses automatically) and inspect the series rollup (`N/A` when untimed; no vision/wards inferred).
6. **Data Lab & Export:** Run the 12 in-app checks, open `http://127.0.0.1:8790/tests/runner.html` (`57/57`), and export A4 printable War-Room HTML / Draft JSON (separating historical `2–1` practice series by team ID from the replay dataset).

## 3. Run Full Automated Verification (Linux & Windows)

Requires Node 22 on `PATH`, Python 3.12 with `tools/requirements.txt` (`zstandard==0.26.0`; Python 3.14+ includes stdlib `compression.zstd`), and Playwright Chromium `1.62.1` installed on demand (no `package.json` is used for the zero-build static app; matches `.github/workflows/ci.yml`).

On **Linux** (set **`CI=true`** outside GitHub Actions so `tests/*.cjs` uses Playwright's bundled Chromium via `channel: process.env.CI ? undefined : 'chrome'` instead of looking for system Google Chrome):

```bash
python3 -m pip install -r tools/requirements.txt
python3 -B tools/check_report_leaks.py --git
python3 -B -m unittest discover -s tools/tests -v
for f in tests/*.mjs; do node "$f"; done
npm install --no-save --ignore-scripts playwright@1.62.1
npx playwright install --with-deps chromium
CI=true node tests/coach.cjs
CI=true node tests/coach-e2e.cjs
CI=true node tests/judge-audit.cjs
CI=true node tests/judge-flow.cjs
CI=true node tests/validation-journeys.cjs
CI=true node tests/stages-55-57.cjs
CI=true node tests/stage-68-keyboard-flow.cjs assert
CI=true node tests/stage-71-pure-keyboard.cjs
CI=true node tests/stage-72-73-print-parity.cjs assert
```

*(Use `npx playwright install chromium` if OS dependencies are already installed. On **Windows**, run Python as `python -X utf8=0 -B` and omit `CI=true` when targeting installed Google Chrome. In GitHub Actions run `52971195509` on PR #1 `release/nexusforge-2026` / `7ab766a`, all 3 jobs and 9 Playwright Chromium Linux steps passed.)*

Inspect `http://127.0.0.1:8790/tests/webstorm-diff.html` for the sanitized `WebStorm 2026.3.2` (`WS-263.9005.87`) headless CLI before/after table (`−8` findings).

## 4. Authorized Local GRID Data (Optional)

Keep GRID files strictly **outside** the repository and any served directory. Open **Tab 6 — GRID Data Lab & Export** and drop local `meta/games.csv` + `meta/rosters.csv` (or `.jsonl` / `.jsonl.zst`). Protected mode activates automatically (zero external calls, share links and Vault persistence disabled, raw protected source IDs redacted from exports, missing telemetry reported as `N/A`). Use `python tools/check_report_leaks.py --paths <dir>` before committing any directory to catch custom-named ETL or protected JSON reports regardless of file extension.

## 5. Keyboard Shortcuts

`ArrowLeft`/`ArrowRight`/`Home`/`End` Tabs · `1–6` Workspaces · `C` Coach Mode · `Ctrl+K` Command Palette · `Z`/`Y` Undo/Redo · `S` Swap Sides · `Space` Play/Pause Replay · `?` Shortcuts Guide (disabled automatically while typing in inputs).

- **Live Demo:** https://nachont.github.io/nexusforge-lol/
- **Demo Video:** https://youtu.be/13D5XDf3weo
- **Repository:** https://github.com/nachont/nexusforge-lol
