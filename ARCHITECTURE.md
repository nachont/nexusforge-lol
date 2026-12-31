# Architecture Overview — NexusForge v5

NexusForge v5 uses a zero-build, zero-backend Vanilla JavaScript ES Modules architecture paired with a streaming Python companion ETL package.

```text
nexusforge-lol/
├── index.html                    # 6-workspace war-room + Unified Coach Mode overlay
├── styles/
│   ├── tokens.css                # Broadcast dark tokens, focus-visible, reduced-motion
│   ├── layout.css                # Responsive shell, tabs, cards, modals
│   └── draft.css                 # Draft board, Coach Mode overlay, progress bars
├── src/
│   ├── app.js                    # State orchestration, Privacy Guard, benchmarks
│   ├── data/
│   │   ├── champions.js          # Curated + DDragon champs w/ provenance flags
│   │   └── synthetic-league.js   # Reproducible 30-series demo dataset w/ ageDays
│   ├── engines/
│   │   ├── fearless-engine.js    # 20-step draft, 4 Fearless modes, flex perm solver
│   │   ├── draft-evaluator.js    # Live rubric & damage/style balance evaluator
│   │   ├── bo5-planner.js        # Side swap, meta pool tracker, 5-game script sim
│   │   ├── draft-lookahead.js    # Bounded 2–3 legal-action lookahead (depth 3, beam 8)
│   │   ├── pool-pressure.js      # Exact Kuhn bipartite flex matching (no double count)
│   │   ├── opponent-response.js  # Enemy counter/comfort response ranker
│   │   ├── strategy-comparison.js# 3-strategy side-by-side table builder
│   │   ├── decision-log.js       # Auditable timestamped decision history + JSON export
│   │   ├── statistical-confidence.js # Beta-Binomial, recency decay, Neff, provenance
│   │   ├── matchup-engine.js     # Hierarchical lane matchup smoothing (skips unknown)
│   │   ├── calibration-engine.js # L2 logistic regression, Brier, Log Loss, atomic series+day holdout
│   │   ├── history-audit.js      # Chronological draft history sample builder & holdout audit
│   │   ├── evidence-engine.js    # Structured evidence card formatter
│   │   ├── macro-analytics.js    # Null-safe team & player KPI aggregators
│   │   ├── opponent-exploits.js  # Confidence-tagged exploit finder (skips N/A)
│   │   ├── pair-synergy.js       # Null-safe Bot & Mid-JGL 2v2 synergy matrices
│   │   ├── telemetry-diff.js     # Null-safe patch-over-patch meta shift
│   │   ├── monte-carlo.js        # Conditional Bo5 sim, stops at 3 wins, SE uncertainty
│   │   ├── grid-parser.js        # Streaming JSONL reducer, RFC-4180 CSV, BOM, merges
│   │   ├── grid-zstd.js          # Incremental local fzstd stream + AbortSignal + cap
│   │   ├── grid-validator.js     # Caveat health score & INCOMPLETE FEED classifier
│   │   ├── dataset-adapter.js    # Hot-swap adapter enforcing null missing-data semantics
│   │   ├── warroom-export.js     # Null-safe HTML, Draft JSON & formula-safe CSV exports
│   │   ├── byok-coach.js         # Deterministic + optional BYOK (blocked on GRID data)
│   │   ├── share-state.js        # Validated base64url #draft= encoder (blocked on GRID data)
│   │   ├── rift-notes.js         # VOD-review canvas note persistence
│   │   └── storage.js            # Saved Draft Vault (blocked on GRID data)
│   ├── vendor/fzstd/             # Bundled offline fzstd 0.1.1 + LICENSE
│   ├── workers/
│   │   ├── grid-worker.js        # Background JSONL parsing worker
│   │   └── simulation-worker.js  # Background Monte Carlo (progress/cancel/stale guard)
│   └── ui/
│       ├── charts.js             # XML-escaped pure-SVG radar, gold diff, cond. win prob, outcomes
│       ├── rift-map.js           # Procedural 14,870² Rift canvas + null-coord guard + N/A overlay
│       └── stage-clock.js        # Web Audio stage draft countdown cues
├── tools/
│   ├── grid_etl.py               # Single-file streaming Python GRID ETL CLI
│   ├── nexusforge_etl/           # Modular Python package (JS parity)
│   └── tests/                    # Python unittest suite (test_etl, test_parity, test_stream)
└── tests/
    ├── runner.html               # 57-test interactive browser regression suite
│   ├── webstorm-diff.html        # Sanitized WebStorm 2026.3.2 CLI before/after evidence
│   ├── *.cjs                     # 9 Playwright Chrome E2E, keyboard, print & judge suites
│   └── *.mjs                     # 18 Node 22 engine, provenance, privacy & integrity suites
```

## Key Architectural Guarantees

1. **Non-blocking execution:** Heavy Monte Carlo runs execute inside `simulation-worker.js` with `progress`, `cancel`, and `requestId` stale-result rejection.
2. **Bounded memory decompression:** `.zst` feeds stream incrementally through `fzstd.Decompress` and `TextDecoder({ stream: true })` with configurable decompressed MB limits and `AbortController` cancellation.
3. **Non-destructive What-If previews:** Draft previews operate exclusively on deep clones and never mutate `draftSeries.history` or `future`.
