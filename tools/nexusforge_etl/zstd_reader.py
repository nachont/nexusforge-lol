"""Streaming Zstandard JSONL reader supporting Python 3.14 stdlib compression.zstd or `zstandard`."""
from __future__ import annotations

import io
import json
import pathlib
from typing import Iterator


def open_zst_text(path: pathlib.Path):
    try:
        from compression import zstd  # type: ignore
        return zstd.open(path, "rt", encoding="utf-8")
    except ImportError:
        import zstandard  # type: ignore
        return zstandard.open(path, "rt", encoding="utf-8")


def iter_jsonl_zst(path: pathlib.Path, *, max_bytes: int = 1024**3,
                   max_line_bytes: int = 16 * 1024**2) -> Iterator[dict]:
    """Limit decompressed bytes before decoding or parsing a record."""
    if min(max_bytes, max_line_bytes) <= 0:
        raise ValueError("Expected positive byte limits")
    try:
        from compression import zstd
    except ImportError:
        import zstandard as zstd
    with zstd.open(path, "rb") as stream, io.BufferedReader(stream) as fh:
        remaining = max_bytes
        while True:
            limit = min(remaining, max_line_bytes)
            line = fh.readline(limit + 1)
            if not line:
                return
            if len(line) > limit:
                raise ValueError("Decompressed byte or record limit exceeded")
            remaining -= len(line)
            if line.strip():
                yield json.loads(line.decode("utf-8"))
