#!/usr/bin/env python3
"""Read-only content-based JSON report leak guard for NexusForge CI & local checks.

Closes the custom `--out <any-name-or-extension>` gap left by path-only `.gitignore`
rules (`data/grid-cache/`) and suffix-only scans (`*.json`):
  - Inspects files regardless of extension (e.g. `out.json`, `custom.JSON`,
    `custom.report`, `summary`, uppercase Linux directories).
  - Reads only a small prefix first to skip binary files (null bytes) and non-JSON
    object text files immediately, and enforces `--max-bytes` (default 16 MiB).
  - Never follows symlinks or paths escaping the scanned root directory.
  - Never prints file contents, raw IDs, team/player names, or JSON snippets.
  - Strictly read-only: never modifies or deletes scanned files.

Usage:
  python tools/check_report_leaks.py --git
  python tools/check_report_leaks.py --paths path/to/dir path/to/file
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import subprocess
import sys
from typing import Iterable

DEFAULT_MAX_BYTES = 16 * 1024 * 1024  # 16 MiB cap to avoid loading huge binaries
PREFIX_BYTES = 4096
SKIP_DIRS = {".git", "node_modules", "__pycache__"}
PROTECTED_MODES = {"LOCAL GRID DATA", "METADATA ONLY", "INCOMPLETE FEED"}
GRID_EVENT_TYPES = {
    "grid-started-feed",
    "grid-ended-feed",
    "series-ended-game",
    "series-!started-game",
    "team-picked-character",
    "team-banned-character",
    "player-completed-slayDragon",
    "player-completed-slayBaron",
}


def _is_feed_audit_dict(obj: object) -> bool:
    return (
        isinstance(obj, dict)
        and {"sessions_total", "sessions_valid", "rollbacks_handled"}.issubset(obj.keys())
        and all(
            isinstance(obj[k], int) and not isinstance(obj[k], bool)
            for k in ("sessions_total", "sessions_valid", "rollbacks_handled")
        )
    )


def inspect_json_payload(data: object) -> list[str]:
    """Return structural report-leak reason tags found in parsed JSON data."""
    reasons: list[str] = []
    if not isinstance(data, dict):
        return reasons

    # 1. Modular ETL CLI report (tools/nexusforge_etl/cli.py), regardless of --out filename
    if (
        {"valid_games", "invalid_filtered", "unknown_filtered", "aggregates"}.issubset(data.keys())
        and isinstance(data.get("aggregates"), dict)
        and ("top_champions" in data["aggregates"] or "unique_champions" in data["aggregates"])
    ):
        reasons.append("nexusforge_etl_cli_report")

    # 2. Legacy standalone ETL report (tools/grid_etl.py)
    meta = data.get("meta")
    if (
        isinstance(meta, dict)
        and {"valid_lol_games", "invalid_filtered", "unknown_filtered"}.issubset(meta.keys())
        and ("top_champions" in meta or "unique_series" in meta)
    ):
        reasons.append("legacy_grid_etl_report")

    # 3. Embedded feed_audit section from either ETL CLI
    if _is_feed_audit_dict(data.get("feed_audit")):
        reasons.append("embedded_feed_audit")

    # 4. Raw reduce_series_envelopes() / reduce_jsonl_lines() dump
    if _is_feed_audit_dict(data) and (
        "valid_game_keys" in data
        or "valid_game_ids" in data
        or "valid_games" in data
        or "rolled_back_games" in data
        or "top_event_types" in data
    ):
        reasons.append("raw_event_reducer_dump")

    # 5. Raw valid_games list carrying team/player rows with characterId
    vg = data.get("valid_games")
    if isinstance(vg, list) and any(
        isinstance(g, dict)
        and "gameKey" in g
        and isinstance(g.get("teams"), list)
        and any(
            isinstance(t, dict)
            and isinstance(t.get("players"), list)
            and any(isinstance(p, dict) and "characterId" in p for p in t["players"])
            for t in g["teams"]
        )
        for g in vg
    ):
        reasons.append("raw_valid_games_player_rows")

    # 6. Protected nexusforge-draft/v2 export (SYNTHETIC DEMO with protected_local_data=false is allowed)
    if data.get("schema") == "nexusforge-draft/v2":
        mode_upper = str(data.get("dataset_mode") or "").strip().upper()
        if data.get("protected_local_data") is True or mode_upper in PROTECTED_MODES:
            reasons.append("protected_draft_export")

    # 7. Raw GRID event envelope JSON
    events = data.get("events")
    if (
        isinstance(events, list)
        and ("seriesId" in data or "sequenceNumber" in data)
        and any(
            isinstance(e, dict)
            and (
                "includesFullState" in e
                or "seriesState" in e
                or e.get("type") in GRID_EVENT_TYPES
            )
            for e in events
        )
    ):
        reasons.append("raw_grid_event_envelope")

    return sorted(set(reasons))


def _looks_like_json_object_prefix(prefix: bytes) -> bool:
    if b"\x00" in prefix:
        return False
    if prefix.startswith(b"\xef\xbb\xbf"):
        prefix = prefix[3:]
    stripped = prefix.lstrip(b" \t\r\n")
    return stripped.startswith(b"{")


def inspect_json_file(path: pathlib.Path, *, max_bytes: int = DEFAULT_MAX_BYTES) -> list[str]:
    """Read-only prudent content check for any filename/extension; skips binaries & oversized files."""
    if max_bytes <= 0:
        raise ValueError("max_bytes must be positive")
    try:
        if path.is_symlink():
            return []
        st = path.stat()
        if not os.path.stat.S_ISREG(st.st_mode) or st.st_size == 0 or st.st_size > max_bytes:
            return []
        with path.open("rb") as fh:
            prefix = fh.read(PREFIX_BYTES)
            if not _looks_like_json_object_prefix(prefix):
                return []
            rest = fh.read(max_bytes - len(prefix) + 1)
        if len(prefix) + len(rest) > max_bytes:
            return []
        raw_bytes = prefix + rest
        if b"\x00" in raw_bytes:
            return []
        raw = raw_bytes.decode("utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return []
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return []
    return inspect_json_payload(parsed)


def _is_within_root(candidate: pathlib.Path, root: pathlib.Path) -> bool:
    try:
        return candidate.resolve().is_relative_to(root)
    except OSError:
        return False


def _iter_git_files(repo_root: pathlib.Path) -> tuple[list[pathlib.Path], int]:
    root = repo_root.resolve()
    cmd = ["git", "-c", f"safe.directory={root.as_posix()}", "-C", str(root), "ls-files", "-z"]
    out = subprocess.check_output(cmd)
    files: list[pathlib.Path] = []
    skipped_links = 0
    for raw in out.decode("utf-8", errors="replace").split("\0"):
        if not raw:
            continue
        p = root / raw
        try:
            if p.is_symlink() or not _is_within_root(p, root):
                skipped_links += 1
                continue
            if p.is_file():
                files.append(p)
        except OSError:
            continue
    return files, skipped_links


def _iter_path_files(paths: Iterable[str]) -> tuple[list[pathlib.Path], int]:
    files: list[pathlib.Path] = []
    skipped_links = 0
    for raw in paths:
        p = pathlib.Path(raw)
        try:
            if p.is_symlink():
                skipped_links += 1
                continue
            if p.is_file():
                files.append(p)
            elif p.is_dir():
                root = p.resolve()
                for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
                    cur = pathlib.Path(dirpath)
                    kept_dirs: list[str] = []
                    for d in sorted(dirnames):
                        if d in SKIP_DIRS:
                            continue
                        sub = cur / d
                        if sub.is_symlink() or not _is_within_root(sub, root):
                            skipped_links += 1
                            continue
                        kept_dirs.append(d)
                    dirnames[:] = kept_dirs
                    for fname in sorted(filenames):
                        fp = cur / fname
                        if fp.is_symlink() or not _is_within_root(fp, root):
                            skipped_links += 1
                            continue
                        if fp.is_file():
                            files.append(fp)
        except OSError:
            continue
    return files, skipped_links


def scan_files(
    files: Iterable[pathlib.Path],
    *,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> tuple[list[tuple[pathlib.Path, list[str]]], int]:
    findings: list[tuple[pathlib.Path, list[str]]] = []
    skipped_oversized = 0
    for fp in files:
        try:
            if fp.is_symlink():
                continue
            if fp.stat().st_size > max_bytes:
                skipped_oversized += 1
                continue
        except OSError:
            continue
        reasons = inspect_json_file(fp, max_bytes=max_bytes)
        if reasons:
            findings.append((fp, reasons))
    return findings, skipped_oversized


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Read-only content-based JSON report leak guard.")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--git", action="store_true", help="Scan tracked files via `git ls-files` (default).")
    group.add_argument("--paths", nargs="+", help="Scan specific local files or directories (read-only).")
    parser.add_argument("--repo-root", default=str(pathlib.Path(__file__).resolve().parents[1]))
    parser.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_BYTES, help="Skip files larger than this byte cap.")
    args = parser.parse_args(argv)
    if args.max_bytes <= 0:
        print("FAIL: --max-bytes must be positive.", file=sys.stderr)
        return 2

    repo_root = pathlib.Path(args.repo_root).resolve()
    files, skipped_links = _iter_path_files(args.paths) if args.paths else _iter_git_files(repo_root)
    findings, skipped_oversized = scan_files(files, max_bytes=args.max_bytes)
    if findings:
        print(f"FAIL: Detected {len(findings)} restricted ETL/GRID JSON report(s):", file=sys.stderr)
        for fp, reasons in findings:
            print(f"  - {fp}: {', '.join(reasons)}", file=sys.stderr)
        return 1
    meta = []
    if skipped_links:
        meta.append(f"skipped_links={skipped_links}")
    if skipped_oversized:
        meta.append(f"skipped_oversized={skipped_oversized}")
    suffix = f" ({', '.join(meta)})" if meta else ""
    print(f"PASS: Checked {len(files)} file(s){suffix}; 0 restricted ETL/GRID report leaks detected.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
