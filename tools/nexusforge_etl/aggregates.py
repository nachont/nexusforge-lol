"""Aggregate team, player, champion, and objective KPIs from reduced GRID data."""
from __future__ import annotations

from collections import Counter


def summarize_rosters(roster_rows: list[dict], games_by_key: dict[tuple[str, str, str], dict], team_filter: str = "") -> dict:
    tf = team_filter.lower()
    champ_games: Counter[str] = Counter()
    decided: Counter[str] = Counter()
    champ_wins: Counter[str] = Counter()
    player_games: Counter[str] = Counter()

    for r in roster_rows:
        tname = r.get("team_name", "")
        if tf and tf not in tname.lower():
            continue
        key = (r.get("series_id", ""), r.get("session") or "1", r.get("game_id", ""))
        g = games_by_key.get(key)
        if not g:
            continue
        champ = r.get("character_name", "Unknown")
        player = r.get("player_name", "Unknown")
        champ_games[champ] += 1
        player_games[player] += 1
        winner = g.get("winner_team_id")
        if not winner or g.get("team1_id") == g.get("team2_id") or winner not in (g.get("team1_id"), g.get("team2_id")):
            continue
        decided[champ] += 1
        if winner == r.get("team_id"):
            champ_wins[champ] += 1

    top_champs = [
        {
            "champion": c,
            "games": cnt,
            "wins": champ_wins[c],
            "win_rate_pct": round((champ_wins[c] / decided[c]) * 100, 1) if decided[c] else None,
        }
        for c, cnt in champ_games.most_common(20)
    ]
    return {
        "unique_champions": len(champ_games),
        "unique_players": len(player_games),
        "top_champions": top_champs,
    }
