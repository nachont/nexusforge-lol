"""Stateful GRID event-stream reducer (v5 — parity with JS `grid-parser.js`)."""
from __future__ import annotations

import copy
import json
from collections import Counter
from typing import Iterable, Iterator


MAX_SAFE_ID_INT = 9007199254740991  # (1 << 53) - 1, exact parity with JS Number.MAX_SAFE_INTEGER
STRICT_INT_ID_KEYS = {"id", "seriesId", "sequenceNumber"}


def make_game_key(title: str, series_id: str, session: int, game_id: str) -> str:
    return f"{title}:{series_id}:{session}:{game_id}"


def normalize_explicit_role(raw) -> str | None:
    if not isinstance(raw, str):
        return None
    k = raw.strip().upper()
    if k == "TOP":
        return "TOP"
    if k in ("JGL", "JG", "JUNGLE", "JUNGLER"):
        return "JGL"
    if k in ("MID", "MIDDLE", "MIDLANE"):
        return "MID"
    if k in ("ADC", "BOT", "BOTTOM", "CARRY"):
        return "ADC"
    if k in ("SUP", "SUPP", "SUPPORT", "UTILITY"):
        return "SUP"
    return None


def _id_to_str(val) -> str:
    if val is None or isinstance(val, bool):
        return ""
    if isinstance(val, str):
        return val
    if isinstance(val, int) and 0 <= val <= MAX_SAFE_ID_INT:
        return str(val)
    return ""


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
            by_id = {
                str(item["id"]): dict(item)
                for item in existing
                if isinstance(item, dict) and item.get("id") is not None and item.get("id") != ""
            }
            for patch in v:
                if not isinstance(patch, dict) or patch.get("id") is None or patch.get("id") == "":
                    continue
                pid = str(patch["id"])
                by_id[pid] = merge_partial_state(by_id[pid], patch) if pid in by_id else copy.deepcopy(patch)
            out[k] = list(by_id.values())
        elif k == "character" and isinstance(v, dict) and isinstance(out.get(k), dict):
            base_char_id = _id_to_str(out[k].get("id"))
            patch_char_id = _id_to_str(v.get("id"))
            if base_char_id != "" and patch_char_id != "" and patch_char_id != base_char_id:
                out[k] = copy.deepcopy(v)
            else:
                out[k] = merge_partial_state(out[k], v)
        elif isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = merge_partial_state(out[k], v)
        else:
            out[k] = v
    return out


def reduce_series_envelopes(envelopes: Iterable[dict], *, include_valid_games: bool = True) -> dict:
    sessions: list[dict] = []
    cur: dict | None = None
    merged_state: dict | None = None
    rolled_back_keys: set[str] = set()
    seen_env_ids: set[str] = set()
    seen_seq: set[tuple[int, int]] = set()
    event_counts: Counter[str] = Counter()
    rollbacks = 0
    duplicates = 0
    invalid_envelopes = 0
    invalid_envelope_reasons: dict[str, int] = {}
    seq_gaps = 0
    out_of_order = 0
    missing_ts = 0

    def record_invalid(reason: str):
        nonlocal invalid_envelopes
        invalid_envelopes += 1
        invalid_envelope_reasons[reason] = invalid_envelope_reasons.get(reason, 0) + 1

    def is_valid_nonneg_int(val) -> bool:
        return isinstance(val, int) and not isinstance(val, bool) and 0 <= val <= MAX_SAFE_ID_INT

    def is_valid_id(val) -> bool:
        return isinstance(val, str) or is_valid_nonneg_int(val)

    def find_invalid_nested_id(node, depth: int = 0) -> str | None:
        if isinstance(node, list):
            for item in node:
                r = find_invalid_nested_id(item, depth + 1)
                if r:
                    return r
            return None
        if isinstance(node, dict):
            for k, v in node.items():
                if k in STRICT_INT_ID_KEYS and v is not None:
                    ok = is_valid_nonneg_int(v) if k == "sequenceNumber" else is_valid_id(v)
                    if not ok:
                        if depth == 0 and k == "sequenceNumber":
                            return "invalid_sequence_number"
                        if depth == 0 and k == "seriesId":
                            return "invalid_series_id"
                        if depth == 0 and k == "id":
                            return "invalid_id"
                        return "invalid_nested_id"
                elif isinstance(v, (dict, list)):
                    r = find_invalid_nested_id(v, depth + 1)
                    if r:
                        return r
        return None

    def finalize_cur():
        nonlocal merged_state
        if cur is None:
            return
        final_state = cur.get("final_state")
        if isinstance(final_state, dict) and isinstance(final_state.get("valid"), bool):
            cur["validity"] = "valid" if final_state["valid"] else "invalid"
        else:
            cur["validity"] = "unknown"
        if not include_valid_games:
            raw_games = final_state.get("games") if isinstance(final_state, dict) else None
            cur["game_ids"] = [
                ("unknown" if g.get("id") is None or g.get("id") == "" else str(g.get("id")))
                for g in (raw_games if isinstance(raw_games, list) else [])
                if isinstance(g, dict)
            ]
            cur.pop("final_state", None)
            cur.pop("merged_state", None)
            merged_state = None
        sessions.append(cur)

    for env in envelopes:
        if not isinstance(env, dict):
            continue
        # Explicit conservative type policy (parity with JS grid-parser.js):
        # reject type-invalid envelopes before touching sessions, dedup sets, sequences, or timestamps.
        raw_seq = env.get("sequenceNumber")
        if raw_seq is not None and not is_valid_nonneg_int(raw_seq):
            record_invalid("invalid_sequence_number")
            continue
        raw_events = env.get("events")
        if raw_events is not None and not isinstance(raw_events, list):
            record_invalid("invalid_events")
            continue
        raw_id = env.get("id")
        if raw_id is not None and not is_valid_id(raw_id):
            record_invalid("invalid_id")
            continue
        raw_sid = env.get("seriesId")
        if raw_sid is not None and not is_valid_id(raw_sid):
            record_invalid("invalid_series_id")
            continue
        nested_reason = find_invalid_nested_id(env, 0)
        if nested_reason:
            record_invalid(nested_reason)
            continue

        has_explicit_sid = raw_sid is not None and raw_sid != ""
        seq = 0 if raw_seq is None else raw_seq
        events = [] if raw_events is None else raw_events
        has_start = any(isinstance(e, dict) and e.get("type") == "grid-started-feed" for e in events)
        # Replayed starts must not finalize the current session.
        env_id = str(raw_id) if raw_id is not None else None
        if env_id and env_id in seen_env_ids:
            duplicates += 1
            continue
        is_reset = cur is None or (seq == 1 and has_start)
        if not is_reset and has_explicit_sid and str(raw_sid) != cur["series_id"]:
            record_invalid("series_id_mismatch")
            continue
        if is_reset:
            finalize_cur()
            cur = {
                "series_id": str(raw_sid) if has_explicit_sid else "unknown",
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
                    tid = (evt.get("target") or {}).get("id")
                    gid = "" if tid is None else str(tid)
                    if gid:
                        rolled_back_keys.add(make_game_key("lol", cur["series_id"], cur["session"], gid))
                continue
            if evt.get("includesFullState") is True and isinstance(evt.get("seriesState"), dict):
                cur["final_state"] = evt["seriesState"]
                if include_valid_games:
                    cur["merged_state"] = copy.deepcopy(evt["seriesState"])
                    merged_state = cur["merged_state"]
            elif include_valid_games and evt.get("seriesState"):
                merged_state = merge_partial_state(merged_state, evt["seriesState"])
                if cur.get("merged_state") is not None:
                    cur["merged_state"] = merge_partial_state(cur["merged_state"], evt["seriesState"])

    finalize_cur()

    valid_sessions = [s for s in sessions if s["validity"] == "valid"]
    invalid_sessions = [s for s in sessions if s["validity"] == "invalid"]
    unknown_sessions = [s for s in sessions if s["validity"] == "unknown"]
    valid_game_ids = []
    valid_game_keys = []
    valid_games = []
    for s in valid_sessions:
        if not include_valid_games:
            for gid in s.get("game_ids", []):
                gkey = make_game_key("lol", s["series_id"], s["session"], gid)
                if gkey not in rolled_back_keys:
                    valid_game_ids.append(gid)
                    valid_game_keys.append(gkey)
            continue
        games = (s.get("final_state") or {}).get("games")
        if not isinstance(games, list):
            games = []
        merged_games = (s.get("merged_state") or {}).get("games")
        mg_by_id = {}
        if isinstance(merged_games, list):
            for mg in merged_games:
                if isinstance(mg, dict):
                    mid = _id_to_str(mg.get("id"))
                    if mid != "":
                        mg_by_id[mid] = mg
        for g in games:
            if not isinstance(g, dict):
                continue
            raw_gid = g.get("id")
            gid = "unknown" if raw_gid is None or raw_gid == "" else str(raw_gid)
            gkey = make_game_key("lol", s["series_id"], s["session"], gid)
            if gkey not in rolled_back_keys:
                valid_game_ids.append(gid)
                valid_game_keys.append(gkey)
                mg = mg_by_id.get(_id_to_str(raw_gid))
                m_teams = {}
                if isinstance(mg, dict) and isinstance(mg.get("teams"), list):
                    for mt in mg["teams"]:
                        if isinstance(mt, dict) and _id_to_str(mt.get("id")) != "":
                            m_teams[_id_to_str(mt.get("id"))] = mt
                out_teams = []
                for tm in (g.get("teams") or []):
                    if not isinstance(tm, dict):
                        continue
                    tm_id = _id_to_str(tm.get("id"))
                    m_tm = m_teams.get(tm_id) or {}
                    m_players = {}
                    if isinstance(m_tm.get("players"), list):
                        for mp in m_tm["players"]:
                            if isinstance(mp, dict) and _id_to_str(mp.get("id")) != "":
                                m_players[_id_to_str(mp.get("id"))] = mp
                    out_players = []
                    for p in (tm.get("players") or []):
                        if not isinstance(p, dict):
                            continue
                        pid = _id_to_str(p.get("id"))
                        mp = m_players.get(pid) or {}
                        base_ch = p.get("character") if isinstance(p.get("character"), dict) else {}
                        patch_ch = mp.get("character") if isinstance(mp.get("character"), dict) else None
                        char_obj = patch_ch if patch_ch is not None else base_ch
                        char_id = _id_to_str(char_obj.get("id"))
                        raw_cname = char_obj.get("name")
                        char_name = raw_cname if isinstance(raw_cname, str) and raw_cname.strip() else None
                        role = (
                            normalize_explicit_role(p.get("role") or p.get("lane") or (p.get("position") if isinstance(p.get("position"), str) else None))
                            or normalize_explicit_role(mp.get("role") or mp.get("lane") or (mp.get("position") if isinstance(mp.get("position"), str) else None))
                        )
                        out_players.append({
                            "id": pid,
                            "name": p.get("name") or mp.get("name") or pid,
                            "role": role,
                            "characterId": char_id if char_id != "" else None,
                            "characterName": char_name,
                            "champion": char_name or "Unknown",
                        })
                    out_teams.append({
                        "id": tm_id,
                        "name": tm.get("name") or m_tm.get("name") or tm_id,
                        "players": out_players,
                    })
                valid_games.append({"gameKey": gkey, "gameId": gid, "teams": out_teams})

    result = {
        "sessions_total": len(sessions),
        "sessions_valid": len(valid_sessions),
        "sessions_invalid": len(invalid_sessions),
        "sessions_unknown": len(unknown_sessions),
        "duplicate_envelopes": duplicates,
        "invalid_envelopes": invalid_envelopes,
        "invalid_envelope_reasons": invalid_envelope_reasons,
        "sequence_gaps": seq_gaps,
        "out_of_order": out_of_order,
        "missing_timestamps": missing_ts,
        "rollbacks_handled": rollbacks,
        "rolled_back_games": sorted(rolled_back_keys),
        "valid_game_ids": valid_game_ids,
        "valid_game_keys": valid_game_keys,
        "top_event_types": event_counts.most_common(12),
    }
    if include_valid_games:
        result["valid_games"] = valid_games
    return result


def iter_jsonl_envelopes(
    lines: Iterable[str],
    stats: dict[str, int] | None = None,
) -> Iterator[dict]:
    """Lazily parse raw JSONL lines (BOM-safe) in a single pass.

    Counts malformed/truncated JSON and non-object JSON records in
    ``stats["truncated_lines"]`` when ``stats`` is provided (updated as the
    iterator is consumed). Strips a leading UTF-8 BOM per line and skips
    blank/whitespace-only lines without buffering parsed envelopes in memory.
    """
    if stats is not None:
        stats["truncated_lines"] = int(stats.get("truncated_lines", 0))
    for raw in lines:
        line = (raw[1:] if isinstance(raw, str) and raw.startswith("\ufeff") else str(raw)).strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            if stats is not None:
                stats["truncated_lines"] += 1
            continue
        if not isinstance(obj, dict):
            if stats is not None:
                stats["truncated_lines"] += 1
            continue
        yield obj


def reduce_jsonl_lines(lines: Iterable[str], *, include_valid_games: bool = True) -> dict:
    """Lazily parse raw JSONL lines (BOM-safe), count truncated/malformed records, and reduce.

    Memory limits:
      - Eliminates buffering parsed envelopes in a list, so repeated duplicate
        envelope IDs stay near-constant regardless of line count.
      - Pass ``include_valid_games=False`` for audit-only callers to avoid
        retaining `final_state` / `merged_state` or building `valid_games`.
      - NOT constant memory overall: `seen_env_ids`, `seen_seq`, `sessions`,
        `rolled_back_keys`, and `event_counts` grow with unique IDs/sessions.
    """
    stats = {"truncated_lines": 0}
    out = reduce_series_envelopes(
        iter_jsonl_envelopes(lines, stats),
        include_valid_games=include_valid_games,
    )
    out["truncated_lines"] = stats["truncated_lines"]
    return out
