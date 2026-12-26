# Quickstart Guide — NexusForge v5

## 1. Run Locally (Zero Install!)

### Option A — PowerShell (Windows)
```powershell
powershell -ExecutionPolicy Bypass -File .\serve.ps1 -Port 8790
```
Then open `http://127.0.0.1:8790/` in Chrome/Edge/Firefox.

### Option B — Python / Node Static Server
```bash
python -m http.server 8790
# or: npx serve -l 8790 .
```

> **Note:** ES Modules (`<script type="module">`) and Web Workers require HTTP (`localhost`), not `file://`.

## 2. Run Automated Tests

- **Browser Regression Suite (57 tests):** Open `http://127.0.0.1:8790/tests/runner.html`.
- **Node.js CI Smoke Suite:** `node tests/node-smoke.mjs` (Node 20+).
- **Python ETL Unit Tests:** `python -m unittest discover -s tools/tests -v` (Python 3.11+).

## 3. Load Your Own Authorized Local GRID Data (Optional)

1. Never copy GRID files into this repository. Keep them in a separate folder (e.g., `../stl-hackathon-2026-grid-starter`).
2. Open **Tab 6 — GRID Data Lab & Export** and drop `meta/games.csv` + `meta/rosters.csv` (or a local `events_*_grid.jsonl` / `.jsonl.zst`).
3. Watch the **GRID License & Privacy Guard** banner activate automatically (metadata-only imports show `N/A` for unavailable event telemetry).
4. For multi-gigabyte archives, use the streaming Python ETL CLI:
   ```bash
   python tools/grid_etl.py --data-dir ../stl-hackathon-2026-grid-starter --team "Cloud9" --out data/grid-cache/c9_summary.json
   ```

## 4. Key Shortcuts

- `1–6`: Switch workspaces
- `C`: Toggle Unified Full-Screen Coach Mode
- `Ctrl+K`: Command & Champion Palette
- `Z` / `Y`: Undo / Redo draft step
- `S`: Swap Blue / Red sides
- `Space`: Play / Pause Rift Replay
- `?`: Show Shortcuts Guide
