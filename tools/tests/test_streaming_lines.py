"""Streaming laziness, tracemalloc memory, and .zst truncation-parity tests (Stage 63)."""
from __future__ import annotations

import base64
import json
import pathlib
import subprocess
import sys
import tempfile
import tracemalloc
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

from nexusforge_etl.event_reducer import (
    iter_jsonl_envelopes,
    reduce_jsonl_lines,
    reduce_series_envelopes,
)
from nexusforge_etl.zstd_reader import iter_jsonl_zst


class SinglePassLines:
    """Iterable that fails if iterated more than once and tracks lines yielded."""

    def __init__(self, items):
        self._items = items
        self._started = False
        self.yielded = 0

    def __iter__(self):
        if self._started:
            raise AssertionError("Input iterable must be consumed in a single pass")
        self._started = True
        for item in self._items:
            self.yielded += 1
            yield item


class TestStreamingLines(unittest.TestCase):
    def test_lazy_single_pass_bom_truncation_sessions_and_dedup(self):
        raw_items = [
            "",
            "\ufeff   ",
            "\ufeff" + json.dumps({"id": "a", "seriesId": "1", "sequenceNumber": 1, "events": [{"type": "grid-started-feed"}]}),
            json.dumps({"id": "a", "seriesId": "1", "sequenceNumber": 1, "events": [{"type": "grid-started-feed"}]}),
            "\ufeff{\"truncated\":",
            "[1, 2, 3]",
            "42",
            "null",
            "\"scalar\"",
            "true",
            "\ufeff" + json.dumps({"id": "b", "seriesId": "1", "sequenceNumber": 2, "events": [{"type": "series-!started-game", "target": {"id": "drop"}}]}),
            json.dumps({"id": "c", "seriesId": "1", "sequenceNumber": 3, "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": "drop"}, {"id": "keep"}]}}]}),
            json.dumps({"id": "d", "seriesId": "1", "sequenceNumber": 1, "events": [{"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": False, "games": [{"id": "frag"}]}}]}),
        ]

        # 1) Verify true laziness on iter_jsonl_envelopes (does not consume ahead!)
        src_lazy = SinglePassLines(raw_items)
        stats: dict[str, int] = {}
        gen = iter_jsonl_envelopes(src_lazy, stats)
        first = next(gen)
        self.assertEqual(first["id"], "a")
        self.assertEqual(src_lazy.yielded, 3)  # stopped right after first valid object
        rest = list(gen)
        self.assertEqual([e["id"] for e in rest], ["a", "b", "c", "d"])
        self.assertEqual(src_lazy.yielded, len(raw_items))
        self.assertEqual(stats["truncated_lines"], 6)

        # 2) Verify single-pass reduce_jsonl_lines preserves BOM, truncated, sessions, dedup & rollbacks
        src_full = SinglePassLines(raw_items)
        res = reduce_jsonl_lines(src_full)
        self.assertEqual(src_full.yielded, len(raw_items))
        self.assertEqual(res["truncated_lines"], 6)
        self.assertEqual(res["sessions_total"], 2)
        self.assertEqual(res["sessions_valid"], 1)
        self.assertEqual(res["sessions_invalid"], 1)
        self.assertEqual(res["duplicate_envelopes"], 1)
        self.assertEqual(res["rollbacks_handled"], 1)
        self.assertEqual(res["valid_game_ids"], ["keep"])
        self.assertEqual(res["valid_game_keys"], ["lol:1:1:keep"])

        # 3) Empty input initializes truncated_lines = 0 cleanly
        empty_stats: dict[str, int] = {}
        self.assertEqual(list(iter_jsonl_envelopes([], empty_stats)), [])
        self.assertEqual(empty_stats["truncated_lines"], 0)
        self.assertEqual(reduce_jsonl_lines([])["truncated_lines"], 0)

    def test_tracemalloc_repeated_duplicates_flat_vs_unique_ids_linear(self):
        def dup_lines(n: int):
            payload = json.dumps({"id": "a", "seriesId": "1", "sequenceNumber": 1, "events": [], "pad": "x" * 2048})
            for _ in range(n):
                yield payload

        def uniq_lines(n: int):
            pad = "x" * 2048
            for i in range(n):
                yield json.dumps({"id": f"u{i}", "seriesId": "1", "sequenceNumber": i + 1, "events": [], "pad": pad})

        dup_peaks = {}
        for n in (500, 4000):
            tracemalloc.start()
            res = reduce_jsonl_lines(dup_lines(n))
            _, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            dup_peaks[n] = peak
            self.assertEqual(res["sessions_total"], 1)
            self.assertEqual(res["duplicate_envelopes"], n - 1)
            self.assertEqual(res["truncated_lines"], 0)

        # Repeated duplicate IDs: 8x more lines stays well below raw payload (~8.4 MB) and near-flat
        self.assertLess(dup_peaks[4000], 200_000)
        self.assertLessEqual(dup_peaks[4000], max(dup_peaks[500] * 2, dup_peaks[500] + 16_384))

        # Unique IDs: 2,048-char pad is NOT retained (still << ~8.4 MB raw),
        # BUT peak grows with n because seen_env_ids / seen_seq legitimately retain unique IDs.
        uniq_peaks = {}
        for n in (500, 4000):
            tracemalloc.start()
            res = reduce_jsonl_lines(uniq_lines(n))
            _, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            uniq_peaks[n] = peak
            self.assertEqual(res["sessions_total"], 1)
            self.assertEqual(res["duplicate_envelopes"], 0)

        self.assertLess(uniq_peaks[4000], 2_000_000)
        self.assertGreater(uniq_peaks[4000], uniq_peaks[500] * 2)

    def test_zst_truncation_and_bom_contracts_vs_js_and_reduce_jsonl_lines(self):
        try:
            import zstandard
        except ImportError:
            self.skipTest("zstandard not installed")

        cctx = zstandard.ZstdCompressor()

        def run_js_zst(comp_bytes: bytes) -> dict:
            proc = subprocess.run(
                [
                    "node",
                    "--input-type=module",
                    "-e",
                    """
                    import {readFileSync} from 'node:fs';
                    import {streamZstJsonl} from './src/engines/grid-zstd.js';
                    import {createGridJsonlReducer} from './src/engines/grid-parser.js';
                    const bytes = Buffer.from(readFileSync(0, 'utf8').trim(), 'base64');
                    const reducer = createGridJsonlReducer();
                    await streamZstJsonl(new Blob([bytes]), (line) => reducer.ingestLine(line));
                    console.log(JSON.stringify(reducer.finalize()));
                    """,
                ],
                input=base64.b64encode(comp_bytes).decode("ascii"),
                text=True,
                encoding="utf-8",
                cwd=ROOT,
                capture_output=True,
            )
            return {"rc": proc.returncode, "stdout": proc.stdout, "stderr": proc.stderr}

        with tempfile.TemporaryDirectory() as td:
            # A) Truncated .zst frame: BOTH Python iter_jsonl_zst and JS streamZstJsonl fail loudly.
            good_raw = b'{"id":"001","seriesId":"1","sequenceNumber":1,"events":[]}\n{"id":"002","seriesId":"1","sequenceNumber":2,"events":[]}\n'
            trunc_frame = cctx.compress(good_raw)[:-5]
            p_frame = pathlib.Path(td) / "trunc_frame.zst"
            p_frame.write_bytes(trunc_frame)
            with self.assertRaises(Exception):
                list(iter_jsonl_zst(p_frame))
            self.assertNotEqual(run_js_zst(trunc_frame)["rc"], 0)

            # B) Valid .zst frame with truncated JSON line:
            #    - Existing iter_jsonl_zst contract stays strict (raises json.JSONDecodeError).
            #    - reduce_jsonl_lines and JS streamZstJsonl->ingestLine count truncated_lines=1.
            trunc_json_text = '{"id":"001","seriesId":"1","sequenceNumber":1,"events":[]}\n{"id":"002"'
            trunc_json_zst = cctx.compress(trunc_json_text.encode("utf-8"))
            p_json = pathlib.Path(td) / "trunc_json.zst"
            p_json.write_bytes(trunc_json_zst)
            with self.assertRaises(json.JSONDecodeError):
                list(iter_jsonl_zst(p_json))
            py_lines = reduce_jsonl_lines(trunc_json_text.splitlines())
            js_res = run_js_zst(trunc_json_zst)
            self.assertEqual(js_res["rc"], 0, js_res["stderr"])
            js_parsed = json.loads(js_res["stdout"])
            self.assertEqual(py_lines["truncated_lines"], 1)
            self.assertEqual(js_parsed["truncatedLines"], 1)

            # C) Valid .zst frame with non-object JSON line ([1,2,3]):
            #    - iter_jsonl_zst yields [1,2,3] and reduce_series_envelopes silently ignores it (no truncated_lines key).
            #    - reduce_jsonl_lines and JS streamZstJsonl->ingestLine both count truncated_lines=1.
            nondict_text = '{"id":"001","seriesId":"1","sequenceNumber":1,"events":[]}\n[1,2,3]\n{"id":"002","seriesId":"1","sequenceNumber":2,"events":[]}\n'
            nondict_zst = cctx.compress(nondict_text.encode("utf-8"))
            p_nd = pathlib.Path(td) / "nondict.zst"
            p_nd.write_bytes(nondict_zst)
            zst_res = reduce_series_envelopes(iter_jsonl_zst(p_nd))
            self.assertNotIn("truncated_lines", zst_res)
            self.assertEqual(zst_res["sessions_total"], 1)
            self.assertEqual(reduce_jsonl_lines(nondict_text.splitlines())["truncated_lines"], 1)
            js_nd = run_js_zst(nondict_zst)
            self.assertEqual(js_nd["rc"], 0, js_nd["stderr"])
            self.assertEqual(json.loads(js_nd["stdout"])["truncatedLines"], 1)

            # D) Blank line 1 followed by UTF-8 BOM on line 2:
            #    Documented current difference: iter_jsonl_zst sets first_line=False on empty line 1
            #    and raises JSONDecodeError on line 2, while reduce_jsonl_lines & JS ingestLine strip BOM per line.
            bom2_text = '\n\ufeff{"id":"001","seriesId":"1","sequenceNumber":1,"events":[]}\n'
            bom2_zst = cctx.compress(bom2_text.encode("utf-8"))
            p_bom2 = pathlib.Path(td) / "bom2.zst"
            p_bom2.write_bytes(bom2_zst)
            with self.assertRaises(json.JSONDecodeError):
                list(iter_jsonl_zst(p_bom2))
            self.assertEqual(reduce_jsonl_lines(bom2_text.splitlines())["sessions_total"], 1)
            js_bom2 = run_js_zst(bom2_zst)
            self.assertEqual(js_bom2["rc"], 0, js_bom2["stderr"])
            self.assertEqual(json.loads(js_bom2["stdout"])["sessionsCount"], 1)


if __name__ == "__main__":
    unittest.main()
