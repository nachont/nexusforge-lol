# GRID License & Riot Games Policy Compliance — NexusForge v5

## 1. Zero Redistribution of Proprietary GRID Data

NexusForge **does not contain, bundle, cache, upload, or redistribute** any files, match logs, rosters, or derived proprietary extracts from `cloud9esports/stl-hackathon-2026-grid-starter`.

Enforced technical controls:
- **Default public dataset:** 100% original synthetic tournament (`src/data/synthetic-league.js`).
- **Local-only ingestion:** Real `.csv`, `.jsonl`, and `.jsonl.zst` files are parsed purely in browser memory using streaming `fzstd` decompression (`src/engines/grid-zstd.js`) or locally via `tools/grid_etl.py` / `tools/nexusforge_etl`.
- **Automatic Privacy Guard (`protectedData: true`):** Whenever real GRID files are loaded in the browser:
  - External BYOK LLM requests are **blocked** (forced `local-privacy-guard` deterministic mode).
  - `#draft=` URL sharing is **disabled** so team/match data cannot leak via query/hash links.
  - Persistent `localStorage` Draft Vault saving is **disabled**.
- **CI License-Leak Guard (`.github/workflows/ci.yml`):** Fails any PR or commit containing `.zst`, `.jsonl`, `.parquet`, `.sqlite`, `.duckdb`, `meta/`, `val/`, `lol/`, `data/grid-cache/`, or references to specific starter dataset archives.
- **Deployment Allowlist:** Public static archives (`nexusforge-lol-final-cloudflare.zip`) strictly package only `index.html`, `styles/`, `src/` (including bundled `src/vendor/fzstd/`), `tests/runner.html`, `_headers`, and `LICENSE`. A separate reproducible MIT source archive (`nexusforge-lol-final-source-mit.zip`) packages allowlisted code, public docs, tests, and `tools/` without `.git/`, `.idea/`, `__pycache__/`, internal logs, or private data.
- **Series Participant & Partial-Score Integrity:** `seriesScore()`, `summarizeCompletedGames()`, and Vault loading reject `valid === false`, self-matches (`A/A`), and mismatched participants (`A/X`), preserving legal side swaps `(B, A)` and marking every subsequent cumulative score row `(partial · N N/A)` when any prior game is invalid or missing.

## 2. Official GRID Contract Handling (`AGENTS.md` Caveats)

Implemented identically across JS (`src/engines/grid-parser.js`) and Python (`tools/nexusforge_etl/`):
- String-based IDs and composite game key: `${title}:${seriesId}:${session}:${gameId}`
- `title === "lol"` filtering
- Multi-session splitting when `sequenceNumber === 1` with `grid-started-feed`
- Explicit session validity classification: `valid` | `invalid` (`valid: false`) | `unknown` (missing flag excluded from definitive stats)
- Partial `seriesState` merging by entity ID (missing fields never delete existing entities)
- Explicit `!` rollback events (e.g. `series-!started-game`)
- Duplicate envelope deduplication, out-of-order / sequence gap tracking, truncated JSONL handling, missing timestamp counting, and player substitution logging
- RFC-4180 CSV parsing (quoted fields, embedded commas) + UTF-8 BOM stripping (`\uFEFF` / `utf-8-sig`)

## 3. Riot Games Developer Policy Disclaimer

> NexusForge isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.

Champion icons/splash arts load dynamically from Riot's public Data Dragon CDN (no copyrighted Riot map textures are bundled; Summoner's Rift telemetry uses 100% original procedural vector drawing in `src/ui/rift-map.js`).
