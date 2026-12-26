import pathlib, tempfile, unittest, sys, json
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from nexusforge_etl.zstd_reader import iter_jsonl_zst
import zstandard

class TestStream(unittest.TestCase):
    def test_caps_and_incomplete_json(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / "fixture.zst"
            raw = b'{"id":"001"}\n{"id":"002"}'
            p.write_bytes(zstandard.ZstdCompressor().compress(raw))
            self.assertEqual([e["id"] for e in iter_jsonl_zst(p, max_bytes=len(raw))], ["001", "002"])
            for limits in (dict(max_bytes=len(raw)-1), dict(max_line_bytes=5)):
                with self.assertRaises(ValueError):
                    list(iter_jsonl_zst(p, **limits))
            p.write_bytes(zstandard.ZstdCompressor().compress(raw[:-1]))
            with self.assertRaises(json.JSONDecodeError):
                list(iter_jsonl_zst(p))
