# Privacy Policy & Local-First Data Handling — NexusForge v5

- **No backend required:** NexusForge runs 100% client-side as static ES modules.
- **Zero telemetry / analytics:** No cookies, trackers, pixels, or external event analytics are embedded.
- **Local GRID files stay local:** Dropped `.csv`, `.jsonl`, or `.jsonl.zst` files are read via the browser File API into volatile memory only and never transmitted to any server.
- **Protected-data safeguards:** When `protectedData === true` (any local GRID import):
  - Outbound BYOK AI requests are disabled.
  - URL hash draft serialization (`#draft=`) is disabled.
  - `localStorage` persistence of draft snapshots is disabled.
- **Synthetic demo local storage:** Only when running the public synthetic demo dataset may users optionally store Draft Vault snapshots, VOD-review Rift notes, or an optional BYOK OpenAI-compatible API key inside their own browser `localStorage` (clearable anytime via the **Clear** button in Tab 6).
- **External requests made by the browser:**
  1. Riot Games Data Dragon CDN (`ddragon.leagueoflegends.com`) for public patch version & champion portraits (graceful monogram fallback when offline).
  2. Zstandard runs locally using bundled fzstd 0.1.1.
  3. Optional user-configured BYOK endpoint **only** on non-protected synthetic data when the user explicitly enters a key.
