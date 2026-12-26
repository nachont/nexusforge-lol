# Data Provenance & Missing-Data Semantics — NexusForge v5

NexusForge enforces **explicit dataset provenance** across every statistic, visualization, recommendation, and export.

## Supported Dataset Modes

| Mode Badge | Source | Event Telemetry | Protected Data Guard |
| --- | --- | --- | --- |
| `SYNTHETIC DEMO` | `src/data/synthetic-league.js` (original deterministic seed) | Full synthetic timeline, gold curves, jungle paths, drafts, `ageDays` | OFF (safe public demo) |
| `LOCAL GRID DATA` | User-supplied local `events_*_grid.jsonl` or `.jsonl.zst` | Real feed events where present; missing fields remain `null` | **ON** (local RAM only) |
| `METADATA ONLY` | User-supplied local `meta/*.csv` (`games.csv`, `rosters.csv`, `teams.csv`) | Unavailable (`null`) — never replaced with zeros | **ON** (local RAM only) |
| `INCOMPLETE FEED` | Local JSONL feed with truncated lines, sequence gaps, or unknown session validity | Partial; degraded health grade flagged | **ON** (local RAM only) |

## Explicit Metric Provenance Shape

`src/engines/macro-analytics.js` wraps every aggregate metric using `metricValue()` from `src/engines/statistical-confidence.js`:

```json
{
  "value": null,
  "available": false,
  "source": "grid-meta",
  "sampleSize": 0,
  "reason": "Event feed required"
}
```

When only GRID metadata CSVs are loaded, the following metrics display **`N/A`** / **`Unavailable`** everywhere (UI tables, SVG charts, War-Room HTML, CSV exports, and AI Coach Brief):

- `GD@15`, `First Dragon`, `First VoidGrub`, `First Herald`, `First Tower`, `Baron Conversion`, `Game Duration`, `Draft Bans`, `Gold Curve`, and `Jungle Pathing`.

## Champion Classification Provenance (`src/data/champions.js`)

Every champion record carries `{ roleSource, tierSource, confidence, verified }`:
- **`curated`**: Manually verified pro-meta roster entries (`verified: true`, `confidence: "high"`).
- **`heuristic`**: Auto-merged Data Dragon champions outside the curated core (`verified: false`, `confidence: "low"`). These never silently claim professional-level confidence.

## Validation Status

- Undated observations disable recency decay cleanly (`recencyApplied: false` in `estimateWeightedWinRate`) rather than fabricating `ageDays = 0`.
- Contract-shaped synthetic fixtures validate all GRID caveats across `tests/runner.html` (57 tests), 10 Node suites (`node-smoke`, `lookahead`, `pool`, `simulation`, `holdout`, `scouting`, `series`, `privacy`, `integrity`, `hardening`), and Python `tools/tests/` (`test_etl.py`, `test_parity.py`, `test_stream.py`).
- **End-to-end validation against official local `stl-hackathon-2026-grid-starter` match files remains pending** because no authorized local clone is present in this environment.
