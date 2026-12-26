"""GRID `meta/*.csv` index loader (UTF-8 BOM safe, explicit valid/invalid/unknown classification)."""
from __future__ import annotations

import csv
import pathlib


def load_valid_lol_games(data_dir: pathlib.Path, team_filter: str = "") -> dict:
    games_csv = data_dir / "meta" / "games.csv"
    if not games_csv.exists():
        raise FileNotFoundError(f"Missing {games_csv}")
    tf = team_filter.lower()
    valid: list[dict] = []
    invalid_count = 0
    unknown_count = 0
    with games_csv.open(encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            if row.get("title") != "lol":
                continue
            sv = str(row.get("session_valid", "")).strip().lower()
            if sv == "false":
                invalid_count += 1
                continue
            if sv != "true":
                unknown_count += 1
                continue
            if tf and tf not in (row.get("team1_name", "") + " " + row.get("team2_name", "")).lower():
                continue
            valid.append(row)
    return {
        "games": valid,
        "invalid_filtered": invalid_count,
        "unknown_filtered": unknown_count,
    }


def load_rosters_for_games(data_dir: pathlib.Path, valid_keys: set[tuple[str, str, str]]) -> list[dict]:
    rosters_csv = data_dir / "meta" / "rosters.csv"
    if not rosters_csv.exists():
        return []
    out: list[dict] = []
    with rosters_csv.open(encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            if row.get("title") == "lol" and (row.get("series_id"), row.get("session") or "1", row.get("game_id")) in valid_keys:
                out.append(row)
    return out
