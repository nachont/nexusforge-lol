"""Stateful GRID event-stream reducer (v5 — parity with JS `grid-parser.js`)."""
from __future__ import annotations

import copy
from collections import Counter
from typing import Iterable


def make_game_key(title: str, series_id: str, session: int, game_id: str) -> str:
    return f"{title}:{series_id}:{session}:{game_id}"


def merge_partial_state(base_state: dict | None, partial: dict | None) -> dict | None:
    if not isinstance(partial, dict):
        return base_state
    if not isinstance(base_state, dict):
        return copy.deepcopy(partial)
    out = dict(base_state)
    for k, v in partial.items():
        if v is None:
            continue
        if k in ("games", "teams", "players") and isinstance(v, list):
            existing = list(out.get(k) or [])
            by_id = {str(item.get("id")): dict(item) for item in existing if isinstance(item, dict) and item.get("id") is not None}
            for patch in v:
                if not isinstance(patch, dict) or patch.get("id") is None:
                    continue
                pid = str(patch["id"])
                by_id[pid] = merge_partial_state(by_id[pid], patch) if pid in by_id else copy.deepcopy(patch)
            out[k] = list(by_id.values())
        elif isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = merge_partial_state(out[k], v)
        else:
            out[k] = v
    return out


def reduce_series_envelopes(envelopes: Iterable[dict]) -> dict:
    sessions: list[dict] = []
    cur: dict | None = None
    merged_state: dict | None = None
    rolled_back_keys: set[str] = set()
    seen_env_ids: set[str] = set()
    seen_seq: set[tuple[int, int]] = set()
    event_counts: Counter[str] = Counter()
    rollbacks = 0
    duplicates = 0
    seq_gaps = 0
    out_of_order = 0
    missing_ts = 0

    def finalize_cur():
        if cur is None:
            return
        final_state = cur.get("final_state")
        if isinstance(final_state, dict) and isinstance(final_state.get("valid"), bool):
            cur["validity"] = "valid" if final_state["valid"] else "invalid"
        else:
            cur["validity"] = "unknown"
        sessions.append(cur)

    for env in envelopes:
        if not isinstance(env, dict):
            continue
        seq = env.get("sequenceNumber", 0) or 0
        events = env.get("events", []) or []
        has_start = any(isinstance(e, dict) and e.get("type") == "grid-started-feed" for e in events)
        # Replayed starts must not finalize the current session.
        env_id = str(env["id"]) if env.get("id") is not None else None
        if env_id and env_id in seen_env_ids:
            duplicates += 1
            continue
        if cur is None or (seq == 1 and has_start):
            finalize_cur()
            cur = {
                "series_id": str(env.get("seriesId", "")),
                "session": len(sessions) + 1,
                "last_seq": None,
                "draft_actions": [],
                "objectives": [],
            }
            merged_state = None

        seq_key = (cur["session"], seq) if seq > 0 else None
        if seq_key and seq_key in seen_seq:
            duplicates += 1
            continue
        if env_id:
            seen_env_ids.add(env_id)
        if seq_key:
            seen_seq.add(seq_key)

        if not env.get("occurredAt"):
            missing_ts += 1
        if seq > 0 and cur["last_seq"] is not None:
            if seq < cur["last_seq"]:
                out_of_order += 1
            elif seq > cur["last_seq"] + 1:
                seq_gaps += seq - cur["last_seq"] - 1
        if seq > 0:
            cur["last_seq"] = max(cur["last_seq"] or 0, seq)

        for evt in events:
            if not isinstance(evt, dict):
                continue
            etype = str(evt.get("type", ""))
            event_counts[etype] += 1
            if "-!" in etype:
                rollbacks += 1
                if etype == "series-!started-game":
                    gid = str((evt.get("target") or {}).get("id", ""))
                    if gid:
                        rolled_back_keys.add(make_game_key("lol", cur["series_id"], cur["session"], gid))
                continue
            if evt.get("includesFullState") is True and isinstance(evt.get("seriesState"), dict):
                cur["final_state"] = evt["seriesState"]
                merged_state = copy.deepcopy(evt["seriesState"])
            elif evt.get("seriesState"):
                merged_state = merge_partial_state(merged_state, evt["seriesState"])

    finalize_cur()

    valid_sessions = [s for s in sessions if s["validity"] == "valid"]
    invalid_sessions = [s for s in sessions if s["validity"] == "invalid"]
    unknown_sessions = [s for s in sessions if s["validity"] == "unknown"]
    valid_game_ids = []
    valid_game_keys = []
    for s in valid_sessions:
        for g in (s.get("final_state") or {}).get("games", []):
            gid = str(g.get("id", ""))
            gkey = make_game_key("lol", s["series_id"], s["session"], gid)
            if gkey not in rolled_back_keys:
                valid_game_ids.append(gid)
                valid_game_keys.append(gkey)

    return {
        "sessions_total": len(sessions),
        "sessions_valid": len(valid_sessions),
        "sessions_invalid": len(invalid_sessions),
        "sessions_unknown": len(unknown_sessions),
        "duplicate_envelopes": duplicates,
        "sequence_gaps": seq_gaps,
        "out_of_order": out_of_order,
        "missing_timestamps": missing_ts,
        "rollbacks_handled": rollbacks,
        "rolled_back_games": sorted(rolled_back_keys),
        "valid_game_ids": valid_game_ids,
        "valid_game_keys": valid_game_keys,
        "top_event_types": event_counts.most_common(12),
    }
