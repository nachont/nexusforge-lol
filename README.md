# NexusForge — Fearless Draft Intelligence & Macro Scouting Studio

In a best-of-five, spending a flex pick now can leave two roles competing for the same champion later. **NexusForge** lets a coach compare legal replies, remaining five-role lineups, and Game 4–5 pool pressure before committing a move.

- **Live Demo (GitHub Pages):** https://nachont.github.io/nexusforge-lol/
- **Demo Video (YouTube):** https://youtu.be/13D5XDf3weo (170 s, `1920×1080`, English captions + synthetic narration via Windows SAPI `Microsoft Zira Desktop`, `en-US`)
- **Repository:** https://github.com/nachont/nexusforge-lol
- **Hackathon:** Cloud9 x JetBrains — Sky's The Limit 2026 (Category 2: League of Legends Macro Scouting & Draft Management)

## Try It Online or Locally

Open **https://nachont.github.io/nexusforge-lol/** directly, or run locally:

```sh
python3 -m http.server 8790 --bind 127.0.0.1
```

*(Use `python` instead of `python3` inside an active virtualenv or on Windows.)*

Then visit `http://127.0.0.1:8790/`. No build step, backend, login, or API key is required. The default league is **100% synthetic** (`64` curated analytics champions; optional Riot Data Dragon portraits beyond 64 use heuristic role tags only, with offline monogram fallbacks).

1. Switch **Half-life** from `30d` to `7d` to inspect observed versus Bayesian adjusted win rates (`95%` credible intervals) and Kish effective sample sizes (`N_eff`).
2. Open **Fearless Draft Room** (or click **Try Game 4 · 2–1 · 30 locked**). Compare two legal alternatives side by side, check **guaranteed vs conditional Game 5 legality**, preview non-destructively, commit manually, or press `C` for **Coach Mode**.
3. Run **Bo5 Monte Carlo** twice with the same seed in a Web Worker (`500`–`10,000` sims); inspect conditional Game 4–5 reach before reading role-collapse risk.
4. Inspect **Macro & Rift Replay** 45-second pre-objective event windows (never infers vision, wards, or continuous player positions) and **Team & Player Dossiers**.
5. In **GRID Data Lab & Export**, run the 12 in-app checks, drop authorized local `.csv`/`.jsonl`/`.jsonl.zst` files (processed strictly in browser RAM with external calls, share links, and Vault persistence disabled), and export a printable A4 War-Room HTML brief or Draft JSON.

Read [Methodology](METHODOLOGY.md), [Quickstart](QUICKSTART.md), [Privacy](PRIVACY.md), [Data Provenance](DATA_PROVENANCE.md), [GRID Compliance](GRID_COMPLIANCE.md), [WebStorm Workflow](JETBRAINS_WORKFLOW.md), and [Engineering Story](AI_SHOWCASE.md).

## Reproduce Verification (Linux & Windows)

Requires Node 22 on `PATH` and Python 3.12 with `tools/requirements.txt` (`zstandard==0.26.0`; Python 3.14+ includes stdlib `compression.zstd`). There is intentionally no `package.json` because the app runs as zero-build static ES Modules; Playwright `1.62.1` is installed on demand strictly for browser E2E checks (matching `.github/workflows/ci.yml`).

On **Linux** (outside GitHub Actions, set **`CI=true`** so Playwright selects its bundled Chromium instead of system Google Chrome via `channel: process.env.CI ? undefined : 'chrome'`; use `python` instead of `python3` inside an active virtualenv):

```sh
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

On **Windows**, run Python with `-X utf8=0 -B` (matching the UTF-8 stdin/stdout parity test) and drop `CI=true` if testing against installed Google Chrome.

Open `http://127.0.0.1:8790/tests/runner.html` for the 57-test interactive browser suite and `tests/webstorm-diff.html` for the sanitized `WebStorm 2026.3.2` (`WS-263.9005.87`) headless CLI before/after inspection (`−8` findings, zero suppressions).

## Verified Status (Synthetic Fixtures Only)

- **GitHub Actions Linux CI (commit `7ab766a`, PR #1 `release/nexusforge-2026`, run `52971195509`):** `3/3` jobs passed (`license-guard`, `js-engine-tests`, `python-etl-tests`), including all **`9/9` Playwright Chromium Linux steps** (reported by repository owner).
- **Local verification (`7ab766a`, `EXIT_CODE: 0`, `0` failures):** `31/31` CI checks executed directly from the clean publish clone:
  - **3/3 license-guard checks:** `git ls-files` allowlist, `tools/check_report_leaks.py --git` (`104` tracked files, `0` leaks), and static `git grep` check.
  - **18/18 Node 22 suites:** `node-smoke 8/8`, `lookahead 15/15`, `privacy`, `pool 16/16`, `series`, `series-closure 10/10`, `simulation 10/10`, `holdout 10/10`, `scouting 12/12`, `integrity 5/5`, `hardening 27/27`, `coach-workflows 16/16`, `stages-55-57 5/5`, `catalog-outside 4/4`, `role-provenance 4/4`, `side-provenance 4/4`, `character-id-provenance 5/5`, and `player-role-aggregation 3/3`.
  - **Python 3.12 (`-X utf8=0`):** `20/20 OK` (`5.906 s`; streaming lazy JSONL parser, JS↔Python reducer parity incl. integer-`0` rollback & `character.id` change replacement `A→B→A`, CLI privacy minimization, and extension-agnostic JSON report leak guard).
  - **9/9 Playwright Chrome suites:** `coach.cjs` (`57/57`), `coach-e2e.cjs`, `judge-audit.cjs`, `judge-flow.cjs`, `validation-journeys.cjs` (`5` journeys × `4` viewports, `0px` overflow), `stages-55-57.cjs` (incl. deterministic `importSeq` sync, out-of-catalog/role/side/FLEX provenance, opaque ban-only ID redaction, and curated-vs-protected separation), `stage-68-keyboard-flow.cjs assert`, `stage-71-pure-keyboard.cjs` (`53` pure keystrokes desktop & mobile), and `stage-72-73-print-parity.cjs assert` (A4 offline print `688×1017` wrapping `Q×150 + ENDNOTE` & long IDs with `0` clipping, `0` raw jargon, `0` Coach↔HTML parity gaps).
- **Important limitations:** Simulation win rates, opponent responses, and Game 5 pool depletion priors remain uncalibrated heuristics (`calibrated: false`). Offline curated analytics cover **`64` champions**. The published 170 s demo video (https://youtu.be/13D5XDf3weo) uses synthetic English narration (`Microsoft Zira Desktop`, Windows SAPI `en-US`) alongside synchronized English captions and `.srt`.

## Static Hosting & Rights

Static hosting requires only `index.html`, `_headers`, `LICENSE`, `styles/`, `src/`, and `tests/runner.html`. Keep any local GRID datasets strictly outside every repository and served directory.

MIT License for project code ([LICENSE](LICENSE)). Bundled `fzstd 0.1.1` carries its [own MIT license](src/vendor/fzstd/LICENSE). No GRID dataset is bundled or redistributed. Read the [GRID starter license](https://github.com/cloud9esports/stl-hackathon-2026-grid-starter/blob/main/LICENSE.md) before any local use.

NexusForge isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.
