> Historical Antigravity baseline. See [PROGRESS.md](PROGRESS.md) for the current local checks.

# Performance Benchmarks — NexusForge v5

All timings below were measured **live inside the Chromium browser sandbox** using the reproducible in-app **`Run Perf Bench`** harness (`window.__nexusforgeBench(15)` in `src/app.js` using `performance.now()`). Zero numbers are estimated or fabricated.

## Measurement Environment

- **Browser Engine:** Built-in Chromium webview (`http://127.0.0.1:8790/`)
- **Hardware Concurrency:** `navigator.hardwareConcurrency = 4`
- **Dataset Size:** 81 synthetic games across 6 teams / 30 series (`SYNTHETIC DEMO`), 173 Riot Data Dragon champions (`Patch 16.24.1`)
- **CPU / RAM Model:** *Not exposed by browser APIs (`unknown`)*
- **Peak Heap Memory:** *Not measured (browser sandbox does not expose `performance.memory` CLI flags)*

## Verbatim Reproducible Results (`Run Perf Bench`)

| Operation | Phase 10 Target | Runs | Median | P95 | Status |
| --- | --- | --- | --- | --- | --- |
| Dataset Init (81 syn games) | `< 500 ms` | 5 | **`9.7 ms`** | **`28 ms`** | PASS |
| Draft Action + Undo | `< 50 ms` | 15 | **`0 ms`** (`< 0.1 ms` clamped) | **`0 ms`** | PASS |
| Recommendation Refresh | `< 200 ms` | 15 | **`0.1 ms`** | **`0.3 ms`** | PASS |
| Fearless Lookahead Beam (`depth=3, beam=8`) | `< 500 ms` | 10 | **`1.3 ms`** | **`1.8 ms`** | PASS |
| Monte Carlo 2,000 Sims (main thread) | `< 1,000 ms` | 5 | **`127.7 ms`** | **`151 ms`** | PASS |

## Additional Observed Web Worker Timings (Tab 3 Live Runs)

| Run | Observed Elapsed Time | Sampling SE |
| --- | --- | --- |
| 500 Sims (War-Room Overview) | `39 ms` | `±2.06%` |
| 500 Sims (Web Worker) | `30 ms` | — |
| 2,000 Sims (Web Worker) | `154 ms` / `193 ms` | `±1.06%` |
| 10,000 Sims (Web Worker) | `618 ms` / `622 ms` / `643 ms` | `±0.47%` |

## Reproducing Locally

1. Start NexusForge (`serve.ps1 -Port 8790`) and open `http://127.0.0.1:8790/`.
2. Navigate to **Tab 6 — GRID Data Lab & Export**.
3. Click **`Run Perf Bench`** to print fresh `Median` and `P95` timings for your hardware directly below the self-test panel.
