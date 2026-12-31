# NexusForge — Fearless Draft Intelligence & Macro Scouting Studio

**Cloud9 x JetBrains: Sky's The Limit Hackathon 2026 · Category 2 (League of Legends Macro Scouting & Draft Management)**

- **Live Demo (GitHub Pages):** https://nachont.github.io/nexusforge-lol/
- **Demo Video (YouTube):** https://youtu.be/13D5XDf3weo (170 s, `1920×1080`, English captions + synthetic Windows SAPI narration `Microsoft Zira Desktop`, `en-US`)
- **GitHub Repository:** https://github.com/nachont/nexusforge-lol

## The Problem

Most draft tools evaluate only the current game. In a Fearless best-of-five, spending a flex pick now can leave two roles fighting for the same replacement later. **NexusForge** lets coaches compare legal replies, remaining five-role lineups, and Game 4–5 pool pressure *before* committing a decision.

## Core Workflows & What Was Built

1. **War-Room Overview:** Beta-Binomial Bayesian smoothing (`α=5, β=5`), recency half-life (`7d`–`All history`) with Kish effective sample size (`N_eff`), and approximate 95% credible intervals `[ciLow–ciHigh%]` guarding small samples.
2. **Fearless Draft Room & Unified Coach Mode (`C`):** Official 20-step pro sequence across Standard, Soft Fearless (side-isolated), Hard Fearless (locks picks, never bans), and Ironman (locks picks and bans). Bounded multi-ply beam search (`U(a) = V_cur + λV_fut − μRisk`), exact one-distinct-champion-per-role matching (zero flex double-counting), side-by-side two-alternative comparator showing **guaranteed vs conditional Game 5 legality** with zero state mutation, pre-decision `#1 vs #2` Coach Mode comparison, auditable manual coach overrides, ARIA keyboard navigation (`tablist` arrows, focus-trapped Coach Mode, Vault focus restore), and `localStorage` Draft Vault snapshots (synthetic mode only).
3. **Conditional Bo5 Monte Carlo (Web Worker):** Seeded Mulberry32 runs (`500`–`10,000`), immediate stop at 3 wins, conditional Game 4–5 reach metrics, progress/cancellation/restart, and a separate atomic **series + calendar-day** chronological holdout audit (`calibrated: false`).
4. **Macro & Rift Replay:** Verifiable 45-second pre-objective event windows (`[max(0, t-45), t]`), click-to-jump pausing playback, and multi-game series rollups with explicit `N/A` gaps — **never inferring wards, fog, or continuous positions**.
5. **Local Privacy-First GRID Engine & Printable Brief:** Browser-local streaming Zstandard (`fzstd 0.1.1`) + JS↔Python ETL parity (composite `makeGameKey`, integer-`0` rollback, explicit `character.id` replacement on `A→B→A`, order-invariant role/side provenance, opaque ban-only ID redaction, curated-match vs protected-ID separation, lazy JSONL streaming, minimal CLI `feed_audit` allowlist, and extension-agnostic `tools/check_report_leaks.py`). Protected imports disable outbound BYOK calls, share links, and Vault persistence. Printable A4 War-Room HTML wraps unbroken tokens safely (`688×1017` print check, `0` clipping) and attributes historical team, side, and cumulative score by ID while separating the practice draft log from the replay dataset.

## Verified Evidence (Synthetic Fixtures Only)

All checks below passed both on **GitHub Actions Linux CI** (PR #1 `release/nexusforge-2026` at `7ab766a`, run `52971195509`: `3/3` jobs, `9/9` Playwright Chromium Linux steps, reported by repository owner) and **locally** from the clean publish clone (`31/31` CI checks, Node 22.24.0, Python 3.12 `-X utf8=0`, headless Chrome, `EXIT_CODE: 0`, `0` failures):

- **3/3 license-guard checks PASS:** `git ls-files` allowlist, `tools/check_report_leaks.py --git` (`104` tracked files, `0` leaks), and static `git grep` allowlist.
- **18/18 Node 22 suites PASS:** `node-smoke 8/8`, `lookahead 15/15`, `privacy`, `pool 16/16`, `series`, `series-closure 10/10`, `simulation 10/10`, `holdout 10/10`, `scouting 12/12`, `integrity 5/5`, `hardening 27/27`, `coach-workflows 16/16`, `stages-55-57 5/5`, `catalog-outside 4/4`, `role-provenance 4/4`, `side-provenance 4/4`, `character-id-provenance 5/5`, `player-role-aggregation 3/3`.
- **Python 3.12 (`-X utf8=0`):** `20/20 OK` (`5.906 s`; dependencies in `tools/requirements.txt`: `zstandard==0.26.0`; Python 3.14+ includes stdlib `compression.zstd`).
- **9/9 Playwright Chromium/Chrome suites PASS:** `coach.cjs` (`57/57`), `coach-e2e.cjs`, `judge-audit.cjs` (`blocked=89` non-DDragon requests), `judge-flow.cjs` (`protectedReqs=0`, `0` localStorage), `validation-journeys.cjs`, `stages-55-57.cjs`, `stage-68-keyboard-flow.cjs assert`, `stage-71-pure-keyboard.cjs` (`53` pure keystrokes desktop & mobile), and `stage-72-73-print-parity.cjs assert` (`688/688` print width, `0` clipping, `0` raw jargon, `0` Coach↔HTML parity gaps). Local non-CI Linux runs require `CI=true` before `node tests/*.cjs` (after `npm install --no-save --ignore-scripts playwright@1.62.1` and `npx playwright install --with-deps chromium`).
- **JetBrains static analysis:** Real offline `WebStorm 2026.3.2` (`WS-263.9005.87`) headless CLI before/after inspection (`−8` findings across 38 files under `src/`, zero suppressions) — see `JETBRAINS_WORKFLOW.md`, `AI_SHOWCASE.md`, and `tests/webstorm-diff.html`. No Junie, Air, or JetBrains AI Assistant session is claimed.

## Honest Limitations & Licensing

- **Uncalibrated experimental heuristics (`calibrated: false`):** Simulation win rates, opponent responses, and Game 5 pool depletion priors are illustrative heuristics — not validated esports match predictions.
- **Catalog scope:** **`64` curated analytics champions**; additional Riot Data Dragon portraits use heuristic role tags only (no curated counters or synergies).
- **Video narration disclosure:** The published 170 s `1920×1080` demo video (https://youtu.be/13D5XDf3weo) uses synthetic English narration generated locally with Windows SAPI (`Microsoft Zira Desktop`, `en-US`) alongside synchronized English captions and `.srt`.
- **Zero proprietary data:** No GRID starter files or derived extracts are bundled, uploaded, or redistributed.
- *NexusForge isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties.*
