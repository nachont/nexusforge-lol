# WebStorm Workflow — Headless CLI Before/After Evidence

NexusForge was inspected twice with **WebStorm 2026.3.2 (build `WS-263.9005.87`)** using `inspect.bat` in **headless offline CLI mode** (zero GUI windows opened, `Project Default` profile, `-v2 -format xml`) on clean isolated source snapshots (`src/`, excluding vendored `src/vendor/fzstd/` counts below for clarity; raw XML reports remain outside the distributable repository).

## 1. Earlier Baseline (`src/engines`, static excerpt)

- WebStorm flagged unused constant `HALF_LIFE_OPTIONS` (`JSUnusedGlobalSymbols.xml`) in `src/engines/statistical-confidence.js`. We wired the War-Room recency selector directly to `HALF_LIFE_OPTIONS` instead of duplicating conversion constants. See [tests/inspection.html](tests/inspection.html).

## 2. Comparable Full-`src/` Headless CLI Pass (Cycles 25–26)

Command shape (sanitized, executed on safe copies outside the repo):

```text
inspect.bat <safe-copy> "Project Default" <xml-out> -d <safe-copy>/src -v2 -format xml
```

Both passes exited `0` across all 38 files under `src/`. Comparing non-vendor problem counts:

| WebStorm Inspection ID | Before | After | Delta | Action Taken |
| --- | ---: | ---: | ---: | --- |
| `ES6UnusedImports` | 2 | **0** | **−2** | Removed unused `ROLES` imports in `src/data/synthetic-league.js` and `src/app.js` |
| `UnnecessaryLocalVariableJS` | 2 | **0** | **−2** | Removed redundant `badge` and `synAll` temporaries in `src/app.js` |
| `TrivialIfJS` | 1 | **0** | **−1** | Simplified champion filter predicate in `src/app.js` |
| `ES6MissingAwait` | 1 | **0** | **−1** | Added `await renderWarRoom()` inside `boot()` in `src/app.js` so initial brief settles before patch sync |
| `DuplicatedCode` | 6 | **4** | **−2** | Extracted shared `resolveTeamGameOutcome()` helper in `src/engines/macro-analytics.js` |
| `JSUnusedGlobalSymbols` | 2 | 2 | 0 | Retained public catalog exports `ROLE_LABELS` and `getDataDragonVersion` in `src/data/champions.js` |

Remaining non-actionable/intentional findings were not suppressed: dynamic GRID schema property lookups (`JSUnresolvedReference`: 52, e.g. `session_valid`, `killAssistsGiven`, `team1_id`, `bounds`), vendored `fzstd` internals, and catalog exports reserved for external callers.

## 3. Reproducing Locally

1. Copy clean source (`index.html`, `src/`, `styles/`, `tests/`) to a temporary folder outside the repository.
2. Run `inspect.bat <copy> "Project Default" <xml-out> -d <copy>/src -v2 -format xml` with WebStorm 2026.3.2 (or open `src/` in WebStorm and choose **Code → Inspect Code**).
3. No IDE caches (`.idea/`), license keys, or private workspace paths are included in the repository or distributable archives.
