# Performance Benchmarks — NexusForge

All timings below are **actual measured machine timings** (local headless Chromium / Node 22, zero fabricated or extrapolated claims). Machine timings measure engine latency — **not** human coaching effectiveness or time savings.

## Latest Verified Full-Suite Run (`HeadlessChrome/159.0.0.0`, 4 cores, 81 synthetic games, `64` curated champions, offline CDN)

### Offline Zero-Network Benchmark (`node tests/judge-audit.cjs`, all external blocked: `113` aborted)

| Operation | Target | Runs | Median | P95 | Status |
| --- | --- | ---: | ---: | ---: | --- |
| Dataset Init (81 syn games) | `< 500 ms` | 5 | **`17.0 ms`** | **`18.9 ms`** | PASS |
| Draft Action + Undo | `< 50 ms` | 15 | **`0.0 ms`** | **`0.4 ms`** | PASS |
| Recommendation Refresh | `< 200 ms` | 15 | **`0.1 ms`** | **`0.2 ms`** | PASS |
| Multi-Ply Fearless Lookahead (`depth=3, beam=8`) | `< 500 ms` | 10 | **`43.0 ms`** | **`49.2 ms`** | PASS |
| Monte Carlo 2,000 Sims (main thread) | `< 1,000 ms` | 5 | **`95.7 ms`** | **`119.8 ms`** | PASS |

### Single-Decision Flow Timings (`node tests/judge-flow.cjs`, headless Chrome)

| Flow Step | Elapsed Wall Time |
| --- | ---: |
| Clean boot (`page.goto` → `#gameFourDemo`) | **`839 ms`** |
| Open Game 4 Coach Mode (`3` games, `30` locks) | **`903 ms`** |
| Compare two distinct bans | **`161 ms`** |
| Manual `#2` override commit + coach note | **`405 ms`** |
| Export printable War-Room HTML brief | **`500 ms`** |

### Node 22 Engine Micro-Timings (`pool.mjs`, `simulation.mjs`, `lookahead.mjs`)

- `100× analyzeSimultaneousRoleCoverage` (`64` curated champs): **`424 ms`**
- `2,000` Bo5 Monte Carlo sims (`simulation.mjs`): **`211 ms`** (`SE ±1.02%`)
- `G4 BB1` sensitivity diagnostic (`6` perturbations, `lookahead.mjs`): **`212 ms`**

### Python 3.12 ETL Memory Audit (`tracemalloc`, synthetic `pad="x"*2048`)

- `reduce_jsonl_lines()` on **repeated duplicate IDs** (`500` / `4,000` lines): **`10,459 B` / `10,459 B`** warm (down from `1,334,056 B` / `10,287,875 B` eager list buffering — ~`983.6×` lower peak at `4,000` lines).
- `reduce_jsonl_lines()` on **unique IDs** (`500` / `4,000` lines): **`135,114 B` / `758,555 B`** (NOT constant memory: `seen_env_ids`, `seen_seq`, `sessions`, and state grow with unique IDs/sessions).
- `reduce_series_envelopes(..., include_valid_games=False)` (`20` sessions × `10` padded players): **`14,145 B`** vs **`175,561 B`** (`~12.4×` lower peak).

## Reproducing Locally

1. Run `node tests/judge-audit.cjs` or `node tests/judge-flow.cjs` for zero-network headless timings.
2. Open **Tab 6 — GRID Data Lab & Export** and click **`Run Perf Bench`** inside the browser to measure fresh `Median` and `P95` latencies on your hardware.
