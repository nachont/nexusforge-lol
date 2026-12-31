"""Streaming Zstandard JSONL reader supporting Python 3.14 stdlib compression.zstd or `zstandard`."""
from __future__ import annotations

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
    with path.open("rb") as raw_fh:
        dctx = zstd.ZstdDecompressor()
        dobj = dctx.decompressobj()
        remaining = max_bytes
        first_line = True
        saw_frame_bytes = False
        pending = bytearray()

        def emit_line(raw_line: bytes):
            nonlocal first_line
            if not raw_line.strip():
                first_line = False
                return
            text = raw_line.decode("utf-8")
            if first_line and text.startswith("\ufeff"):
                text = text[1:]
            first_line = False
            if text.strip():
                yield json.loads(text)

        def feed_decompressed(chunk: bytes):
            nonlocal remaining, pending
            if not chunk:
                return
            if len(chunk) > remaining:
                raise ValueError("Decompressed byte limit exceeded")
            remaining -= len(chunk)
            start = 0
            while True:
                nl = chunk.find(b"\n", start)
                if nl == -1:
                    pending.extend(chunk[start:])
                    if len(pending) > max_line_bytes:
                        raise ValueError("Decompressed record limit exceeded")
                    return
                part = bytes(pending) + chunk[start : nl + 1]
                pending.clear()
                if len(part) > max_line_bytes:
                    raise ValueError("Decompressed record limit exceeded")
                yield from emit_line(part)
                start = nl + 1

        while True:
            raw_chunk = raw_fh.read(65536)
            if not raw_chunk:
                break
            data = raw_chunk
            while data:
                saw_frame_bytes = True
                out = dobj.decompress(data)
                if out:
                    yield from feed_decompressed(out)
                if dobj.eof:
                    data = dobj.unused_data
                    dobj = dctx.decompressobj()
                    saw_frame_bytes = False
                else:
                    data = b""

        if saw_frame_bytes and not dobj.eof:
            raise ValueError("Truncated Zstandard frame: unexpected EOF")
        if pending:
            yield from emit_line(bytes(pending))
