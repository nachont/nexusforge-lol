"""CLI entry point for the modular `nexusforge_etl` package."""
from __future__ import annotations

import argparse
import json
import os
import pathlib

from .aggregates import summarize_rosters
from .event_reducer import reduce_series_envelopes
from .meta_index import load_rosters_for_games, load_valid_lol_games
from .zstd_reader import iter_jsonl_zst


def main() -> None:
    parser = argparse.ArgumentParser(description="NexusForge modular GRID streaming ETL CLI.")
    parser.add_argument("--data-dir", default=os.environ.get("STL_DATA_DIR", "../stl-hackathon-2026-grid-starter"))
    parser.add_argument("--team", default="Cloud9")
    parser.add_argument("--feed", help="Optional single lol/events_<id>_grid.jsonl.zst relative path")
    parser.add_argument("--out", default="data/grid-cache/summary.json")
    args = parser.parse_args()

    data_dir = pathlib.Path(args.data_dir)
    meta_res = load_valid_lol_games(data_dir, args.team)
    games = meta_res["games"]
    keys = {(g["series_id"], g.get("session") or "1", g["game_id"]) for g in games}
    games_by_key = {(g["series_id"], g.get("session") or "1", g["game_id"]): g for g in games}
    rosters = load_rosters_for_games(data_dir, keys)

    report = {
        "team_filter": args.team,
        "valid_games": len(games),
        "invalid_filtered": meta_res["invalid_filtered"],
        "unknown_filtered": meta_res["unknown_filtered"],
        "aggregates": summarize_rosters(rosters, games_by_key, args.team),
    }
    if args.feed:
        report["feed_audit"] = reduce_series_envelopes(iter_jsonl_zst(data_dir / args.feed))

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"Wrote {out} ({len(games)} valid LoL games, {report['aggregates']['unique_champions']} unique champions).")


if __name__ == "__main__":
    main()
