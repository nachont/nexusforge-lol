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
- Contract-shaped synthetic fixtures validate all GRID caveats across `tests/runner.html` (57 tests), **18 Node 22 suites** (`node-smoke`, `lookahead`, `pool`, `simulation`, `holdout`, `scouting`, `series`, `series-closure`, `privacy`, `integrity`, `hardening`, `coach-workflows`, `stages-55-57`, `catalog-outside`, `role-provenance`, `side-provenance`, `character-id-provenance`, `player-role-aggregation`), **Python 3.12 `tools/tests/`** (`20` tests under `-X utf8=0`, incl. lazy JSONL streaming, `character.id` `A→B→A` replacement parity, CLI privacy minimization, and extension-agnostic JSON report leak guard), and **9 Playwright Chrome suites**.
- Local read-only verification against `stl-hackathon-2026-grid-starter` (kept strictly outside the repository) confirmed `meta/*.csv` parsing (`1,741` LoL rows → `1,697` valid, `44` `session_valid=false` excluded across `18` invalid series, `0` unknown, `44` teams, `METADATA ONLY`, `protected: true`, null macro KPIs) and exact JS↔Python↔`streamZstJsonl` parity across three representative `.jsonl.zst` LoL feeds (`~40.1 MB` raw decompressed): a 3-game completed series (`148/148` coordinates, `[10,10,10]` bans), a 2-session series (`1` valid session with `2` games, `78/78` coordinates, `[10,10]` bans, `1` invalid session discarded), and a `valid: false` series (`0` valid games, null macro metrics). No GRID data was copied into the repository.
