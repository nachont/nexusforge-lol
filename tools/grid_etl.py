#!/usr/bin/env python3
"""
NexusForge Companion Streaming GRID ETL CLI (Python 3.11+ / 3.14+).
Streams compressed `events_*_grid.jsonl.zst` matches from a LOCAL clone of
`cloud9esports/stl-hackathon-2026-grid-starter` without loading 1 GB feeds into RAM.

LICENSE COMPLIANCE:
  - Never copies raw GRID files into this repository.
  - Writes compact aggregate JSON summaries ONLY to an ignored output path (e.g. data/grid-cache/).
  - Enforces `AGENTS.md` caveats: session_valid filtering, multi-session splits, and `!` rollback handling.

Usage:
  python tools/grid_etl.py --data-dir ../stl-hackathon-2026-grid-starter --team "Cloud9" --out data/grid-cache/c9_summary.json
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import pathlib
from collections import Counter


def open_zst_text(path: pathlib.Path):
    """Support Python 3.14+ stdlib compression.zstd or fallback `zstandard` package."""
    try:
        from compression import zstd  # type: ignore
        return zstd.open(path, "rt", encoding="utf-8-sig")
    except ImportError:
        import zstandard  # type: ignore
        return zstandard.open(path, "rt", encoding="utf-8-sig")


def parse_series_feed(feed_path: pathlib.Path) -> dict:
    sessions = []
    cur = None
    last_full = None
    rolled_back_games: set[str] = set()
    event_counts: Counter[str] = Counter()
    rollback_count = 0

    with open_zst_text(feed_path) as fh:
        for line in fh:
            if not line.strip():
                continue
            env = json.loads(line)
            seq = env.get("sequenceNumber", 0)
            events = env.get("events", [])
            if cur is None or (seq == 1 and any(e.get("type") == "grid-started-feed" for e in events)):
                if cur is not None:
                    cur["final_state"] = last_full
                    sessions.append(cur)
                cur = {"series_id": str(env.get("seriesId", "")), "draft_actions": [], "objectives": []}
                last_full = None

            for evt in events:
                etype = str(evt.get("type", ""))
                event_counts[etype] += 1
                if "-!" in etype:
                    rollback_count += 1
                    if etype == "series-!started-game":
                        gid = str((evt.get("target") or {}).get("id", ""))
                        if gid:
                            rolled_back_games.add(gid)
                    continue
                if evt.get("includesFullState") and evt.get("seriesState"):
                    last_full = evt["seriesState"]
                if etype in ("team-picked-character", "team-banned-character"):
                    cur["draft_actions"].append({
                        "occurredAt": env.get("occurredAt"),
                        "action": "pick" if "picked" in etype else "ban",
                        "team": (evt.get("actor", {}).get("state") or {}).get("name"),
                        "character": (evt.get("target", {}).get("state") or {}).get("name"),
                    })
                elif etype in (
                    "player-completed-slayDragon",
                    "player-completed-slayBaron",
                    "player-completed-slayVoidGrub",
                    "player-completed-slayRiftHerald",
                    "player-destroyed-tower",
                ):
                    cur["objectives"].append({
                        "occurredAt": env.get("occurredAt"),
                        "type": etype,
                        "actor": (evt.get("actor", {}).get("state") or {}).get("name"),
                    })

    if cur is not None:
        cur["final_state"] = last_full
        sessions.append(cur)

    valid_sessions = [s for s in sessions if (s.get("final_state") or {}).get("valid") is not False]
    return {
        "file": feed_path.name,
        "sessions_total": len(sessions),
        "sessions_valid": len(valid_sessions),
        "rollbacks_handled": rollback_count,
        "rolled_back_games": sorted(rolled_back_games),
        "top_event_types": event_counts.most_common(12),
        "draft_action_count": sum(len(s["draft_actions"]) for s in valid_sessions),
        "objective_count": sum(len(s["objectives"]) for s in valid_sessions),
    }


def load_meta_summary(data_dir: pathlib.Path, team_filter: str) -> dict:
    games_csv = data_dir / "meta" / "games.csv"
    rosters_csv = data_dir / "meta" / "rosters.csv"
    if not games_csv.exists():
        raise FileNotFoundError(f"Missing {games_csv}. Pass --data-dir pointing to stl-hackathon-2026-grid-starter.")

    matched_games = []
    invalid_filtered = 0
    unknown_filtered = 0
    with games_csv.open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            if row.get("title") != "lol":
                continue
            sv = str(row.get("session_valid", "")).strip().lower()
            if sv == "false":
                invalid_filtered += 1
                continue
            if sv != "true":
                unknown_filtered += 1
                continue
            if team_filter.lower() in (row.get("team1_name", "") + " " + row.get("team2_name", "")).lower():
                matched_games.append(row)

    champ_counts: Counter[str] = Counter()
    if rosters_csv.exists():
        valid_ids = {(g["series_id"], g["game_id"]) for g in matched_games}
        with rosters_csv.open(encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                if row.get("title") == "lol" and (row.get("series_id"), row.get("game_id")) in valid_ids:
                    if team_filter.lower() in row.get("team_name", "").lower():
                        champ_counts[row.get("character_name", "Unknown")] += 1

    return {
        "team_filter": team_filter,
        "valid_lol_games": len(matched_games),
        "invalid_filtered": invalid_filtered,
        "unknown_filtered": unknown_filtered,
        "unique_series": len({g["series_id"] for g in matched_games}),
        "top_champions": champ_counts.most_common(15),
    }


def main():
    parser = argparse.ArgumentParser(description="Stream & summarize local GRID LoL data for NexusForge.")
    parser.add_argument("--data-dir", default=os.environ.get("STL_DATA_DIR", "../stl-hackathon-2026-grid-starter"))
    parser.add_argument("--team", default="Cloud9")
    parser.add_argument("--feed", help="Optional single lol/events_<id>_grid.jsonl.zst relative path to stream")
    parser.add_argument("--out", default="data/grid-cache/summary.json")
    args = parser.parse_args()

    data_dir = pathlib.Path(args.data_dir)
    result = {"meta": load_meta_summary(data_dir, args.team)}
    if args.feed:
        result["feed_audit"] = parse_series_feed(data_dir / args.feed)

    out_path = pathlib.Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(f"Wrote aggregate summary to {out_path} ({result['meta']['valid_lol_games']} valid LoL games).")


if __name__ == "__main__":
    main()
