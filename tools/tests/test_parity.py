"""Run identical synthetic envelopes through both reducers."""
import json
import pathlib
import subprocess
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
from nexusforge_etl.event_reducer import reduce_series_envelopes


class TestParity(unittest.TestCase):
    def test_only_full_states_authorize_results(self):
        def envelope(uid, seq, full, valid, game):
            return dict(id=uid, sequenceNumber=seq, seriesId="0007", events=[{
                "type": "grid-started-feed" if seq == 1 else "series-ended-game",
                "includesFullState": full,
                "seriesState": {"valid": valid, "games": [{"id": game}]}
            }])

        a = envelope("a", 1, True, True, "0004")
        stream = [a, a, envelope("b", 2, False, False, "ghost"),
                  envelope("c", 1, False, True, "partial"), a,
                  envelope("d", 1, True, False, "invalid"),
                  envelope("e", 2, False, True, "ignored")]
        py = reduce_series_envelopes(stream)
        js = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", """
            import {readFileSync} from 'node:fs';
            import {parseGridJsonl} from './src/engines/grid-parser.js';
            console.log(JSON.stringify(parseGridJsonl(readFileSync(0,'utf8'))));
            """], input="\n".join(map(json.dumps,stream)), text=True, encoding="utf-8", cwd=ROOT))
        expected = [3, 2, 1, 1, ["lol:0007:1:0004"]]
        self.assertEqual([py[k] for k in ("sessions_total","duplicate_envelopes",
            "sessions_invalid","sessions_unknown","valid_game_keys")], expected)
        self.assertEqual([js["sessionsCount"],js["duplicateEnvelopes"],js["invalidSessionsFiltered"],
            js["unknownSessionsFiltered"],[g["gameKey"] for g in js["validGames"]]], expected)

    def test_missing_winner_and_reused_game_id(self):
        from nexusforge_etl.aggregates import summarize_rosters
        rows = [dict(series_id="01",session=s,game_id="07",team_id="a",character_name="X") for s in ("1","2")]
        games = {("01",s,"07"): dict(team1_id="a",team2_id="b",winner_team_id=w)
                 for s,w in [("1",""),("2","a")]}
        def rate(rs):
            return summarize_rosters(rs,games)["top_champions"][0]["win_rate_pct"]
        self.assertIsNone(rate(rows[:1]))
        self.assertEqual(rate(rows),100)

    def test_partial_null_merge_rollback_and_truncation_parity(self):
        from nexusforge_etl.event_reducer import merge_partial_state, reduce_jsonl_lines
        base = {"valid": True, "games": [{"id": "g1", "teams": [{"id": "t1", "score": 2}]}]}
        patch = {"valid": None, "games": [{"id": "g1", "teams": [{"id": "t1", "score": None}]}]}
        py_merged = merge_partial_state(base, patch)
        js_merged = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", """
            import {readFileSync} from 'node:fs';
            import {mergePartialState} from './src/engines/grid-parser.js';
            const [b, p] = JSON.parse(readFileSync(0,'utf8'));
            console.log(JSON.stringify(mergePartialState(b, p)));
            """], input=json.dumps([base, patch]), text=True, encoding="utf-8", cwd=ROOT))
        self.assertEqual(py_merged, js_merged)
        self.assertEqual(py_merged["games"][0]["teams"][0]["score"], 2)

        raw_lines = [
            '\ufeff' + json.dumps({"id": "1", "sequenceNumber": 1, "events": [{"type": "grid-started-feed"}]}),
            '{"truncated":',
            json.dumps({"id": "2", "sequenceNumber": 2, "events": [{"type": "series-!started-game", "target": {"id": "drop"}}]}),
            json.dumps({"id": "3", "sequenceNumber": 3, "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": "drop"}, {"id": "keep"}]}}]})
        ]
        py_r = reduce_jsonl_lines(raw_lines)
        js_r = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", """
            import {readFileSync} from 'node:fs';
            import {parseGridJsonl} from './src/engines/grid-parser.js';
            console.log(JSON.stringify(parseGridJsonl(readFileSync(0,'utf8'))));
            """], input="\n".join(raw_lines), text=True, encoding="utf-8", cwd=ROOT))
        self.assertEqual(py_r["truncated_lines"], 1)
        self.assertEqual(js_r["truncatedLines"], 1)
        self.assertEqual(py_r["rollbacks_handled"], 1)
        self.assertEqual(js_r["rollbacksDetected"], 1)
        self.assertEqual(py_r["valid_game_ids"], ["keep"])
        self.assertEqual([g["gameId"] for g in js_r["validGames"]], ["keep"])
        self.assertEqual(py_r["valid_game_keys"], [g["gameKey"] for g in js_r["validGames"]])

    def test_zero_target_id_rollback_and_zstd_positive_limits(self):
        from nexusforge_etl.event_reducer import reduce_jsonl_lines
        from nexusforge_etl.zstd_reader import iter_jsonl_zst
        raw_lines = [
            json.dumps({"id": "1", "sequenceNumber": 1, "seriesId": "s0", "events": [{"type": "grid-started-feed"}]}),
            json.dumps({"id": "2", "sequenceNumber": 2, "seriesId": "s0", "events": [{"type": "series-!started-game", "target": {"id": 0}}]}),
            json.dumps({"id": "3", "sequenceNumber": 3, "seriesId": "s0", "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": 0}, {"id": "keep"}]}}]})
        ]
        py_r = reduce_jsonl_lines(raw_lines)
        js_r = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", """
            import {readFileSync} from 'node:fs';
            import {parseGridJsonl} from './src/engines/grid-parser.js';
            console.log(JSON.stringify(parseGridJsonl(readFileSync(0,'utf8'))));
            """], input="\n".join(raw_lines), text=True, encoding="utf-8", cwd=ROOT))
        self.assertEqual(py_r["valid_game_ids"], ["keep"])
        self.assertEqual([g["gameId"] for g in js_r["validGames"]], ["keep"])
        self.assertEqual(py_r["rolled_back_games"], js_r["rolledBackGameIds"])
        with self.assertRaises(ValueError):
            next(iter_jsonl_zst(ROOT / "nonexistent.zst", max_bytes=0))
        with self.assertRaises(ValueError):
            next(iter_jsonl_zst(ROOT / "nonexistent.zst", max_line_bytes=-1))

    def test_adversarial_zero_series_null_games_bad_seq_and_multisession_parity(self):
        from nexusforge_etl.event_reducer import merge_partial_state, reduce_jsonl_lines
        from nexusforge_etl.aggregates import summarize_rosters

        # Self-match exclusion parity in aggregates.py
        rows = [dict(series_id="01", session="1", game_id="07", team_id="a", character_name="Azir")]
        self_games = {("01", "1", "07"): dict(team1_id="a", team2_id="a", winner_team_id="a")}
        self.assertIsNone(summarize_rosters(rows, self_games)["top_champions"][0]["win_rate_pct"])

        # Partial merge: null/empty IDs skipped, omitted fields preserved, null overwrites blocked
        base = {
            "valid": True,
            "games": [
                {"id": 0, "finished": False, "teams": [{"id": "t1", "name": "Alpha", "score": 1}]},
                {"id": "", "teams": []},
            ],
        }
        patch = {
            "valid": None,
            "games": [
                None,
                {"id": 0, "teams": [{"id": "t1", "score": None, "extra": "Míster Café — 東京"}]},
                {"id": None, "teams": []},
            ],
        }
        py_m = merge_partial_state(base, patch)
        js_m = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", """
            import {readFileSync} from 'node:fs';
            import {mergePartialState} from './src/engines/grid-parser.js';
            const [b, p] = JSON.parse(readFileSync(0,'utf8'));
            console.log(JSON.stringify(mergePartialState(b, p)));
            """], input=json.dumps([base, patch]), text=True, encoding="utf-8", cwd=ROOT))
        self.assertEqual(py_m, js_m)
        self.assertEqual(py_m["games"][0]["teams"][0]["score"], 1)
        self.assertEqual(py_m["games"][0]["teams"][0]["extra"], "Míster Café — 東京")

        # Adversarial multi-session stream: seriesId=0, bool/string seq, non-dict seriesState,
        # games:null, game.id:null, BOM + multibyte UTF-8 truncation, rollback of 0 + post-rollback partial,
        # replayed env.id across reset, and valid true/false/unknown/missing
        raw_lines = [
            '\ufeff' + json.dumps({"id": "s1e1", "seriesId": 0, "sequenceNumber": 1, "occurredAt": "2026-01-01T00:00:00Z", "events": [{"type": "grid-started-feed"}]}),
            json.dumps({"id": "s1bad_bool", "seriesId": 0, "sequenceNumber": True, "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": False, "games": [{"id": "poison"}]}}]}),
            json.dumps({"id": "s1bad_str", "seriesId": 0, "sequenceNumber": "oops", "events": [{"type": "custom-bad", "includesFullState": True, "seriesState": ["not-a-dict"]}]}),
            json.dumps({"id": "s1e2", "seriesId": 0, "sequenceNumber": 2, "events": [{"type": "series-!started-game", "target": {"id": 0}}]}),
            '{"id":"trunc","events":[{"type":"player-killed-player","actor":{"state":{"name":"Míster Café — 東',
            json.dumps({"id": "s1e4", "seriesId": 0, "sequenceNumber": 3, "events": [
                {"type": "partial-after-rollback", "includesFullState": False, "seriesState": {"games": [{"id": 0, "teams": [{"id": "t1", "score": 9}]}]}},
                {"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": 0}, {"id": None}, {"id": "gOk", "teams": [{"id": "t1", "name": "Café 東京"}]}]}},
            ]}),
            # Replayed env.id from session 1 must NOT start session 2
            json.dumps({"id": "s1e1", "seriesId": 0, "sequenceNumber": 1, "events": [{"type": "grid-started-feed"}]}),
            # Legit session 2 with valid=false and same seq=2 as session 1 (allowed in session 2!)
            json.dumps({"id": "s2e1", "seriesId": 0, "sequenceNumber": 1, "events": [{"type": "grid-started-feed"}]}),
            json.dumps({"id": "s2e2", "seriesId": 0, "sequenceNumber": 2, "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": False, "games": [{"id": "bad2"}]}}]}),
            # Legit session 3 with games=None and valid=None (unknown validity)
            json.dumps({"id": "s3e1", "seriesId": 0, "sequenceNumber": 1, "events": [{"type": "grid-started-feed"}]}),
            json.dumps({"id": "s3e2", "seriesId": 0, "sequenceNumber": 2, "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": None, "games": None}}]}),
            # Legit session 4 with valid=True and games=None (must NOT crash!)
            json.dumps({"id": "s4e1", "seriesId": 0, "sequenceNumber": 1, "events": [{"type": "grid-started-feed"}]}),
            json.dumps({"id": "s4e2", "seriesId": 0, "sequenceNumber": 2, "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": True, "games": None}}]}),
        ]
        py_r = reduce_jsonl_lines(raw_lines)
        js_r = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", """
            import {readFileSync} from 'node:fs';
            import {parseGridJsonl} from './src/engines/grid-parser.js';
            console.log(JSON.stringify(parseGridJsonl(readFileSync(0,'utf8'))));
            """], input="\n".join(raw_lines), text=True, encoding="utf-8", cwd=ROOT))

        self.assertEqual(py_r["sessions_total"], js_r["sessionsCount"])
        self.assertEqual(py_r["sessions_invalid"], js_r["invalidSessionsFiltered"])
        self.assertEqual(py_r["sessions_unknown"], js_r["unknownSessionsFiltered"])
        self.assertEqual(py_r["duplicate_envelopes"], js_r["duplicateEnvelopes"])
        self.assertEqual(py_r["invalid_envelopes"], 2)
        self.assertEqual(py_r["invalid_envelopes"], js_r["invalidEnvelopes"])
        self.assertEqual(py_r["invalid_envelope_reasons"], {"invalid_sequence_number": 2})
        self.assertEqual(py_r["invalid_envelope_reasons"], js_r["invalidEnvelopeReasons"])
        self.assertEqual(py_r["truncated_lines"], js_r["truncatedLines"])
        self.assertEqual(py_r["rollbacks_handled"], js_r["rollbacksDetected"])
        self.assertEqual(py_r["sequence_gaps"], js_r["sequenceGaps"])
        self.assertEqual(py_r["out_of_order"], js_r["outOfOrderCount"])
        self.assertEqual(py_r["missing_timestamps"], js_r["missingTimestamps"])
        self.assertEqual(py_r["rolled_back_games"], ["lol:0:1:0"])
        self.assertEqual(py_r["rolled_back_games"], js_r["rolledBackGameIds"])
        self.assertEqual(py_r["valid_game_keys"], ["lol:0:1:unknown", "lol:0:1:gOk"])
        self.assertEqual(py_r["valid_game_keys"], [g["gameKey"] for g in js_r["validGames"]])

    def test_zstd_stream_utf8_bom_multibyte_and_truncation_parity(self):
        import base64
        import tempfile
        try:
            import zstandard
        except ImportError:
            self.skipTest("zstandard not installed")
        from nexusforge_etl.zstd_reader import iter_jsonl_zst

        payload_lines = [
            '\ufeff' + json.dumps({"id": "z1", "seriesId": 0, "sequenceNumber": 1, "note": "Míster Café — 東京"}, ensure_ascii=False),
            json.dumps({"id": "z2", "seriesId": 0, "sequenceNumber": 2, "note": "🔥🚀"}, ensure_ascii=False),
        ]
        raw_bytes = ("\n".join(payload_lines) + "\n").encode("utf-8")
        cctx = zstandard.ZstdCompressor()
        compressed = cctx.compress(raw_bytes)
        with tempfile.TemporaryDirectory() as td:
            p_ok = pathlib.Path(td) / "ok.zst"
            p_ok.write_bytes(compressed)
            py_notes = [rec["note"] for rec in iter_jsonl_zst(p_ok)]

            js_notes = json.loads(subprocess.check_output([
                "node", "--input-type=module", "-e", """
                import {readFileSync} from 'node:fs';
                import {streamZstJsonl} from './src/engines/grid-zstd.js';
                const bytes = Buffer.from(readFileSync(0, 'utf8').trim(), 'base64');
                const notes = [];
                await streamZstJsonl(new Blob([bytes]), (line) => {
                  const clean = line.charCodeAt(0) === 0xFEFF ? line.slice(1) : line;
                  notes.push(JSON.parse(clean).note);
                });
                console.log(JSON.stringify(notes));
                """], input=base64.b64encode(compressed).decode("ascii"), text=True, encoding="utf-8", cwd=ROOT))
            self.assertEqual(py_notes, ["Míster Café — 東京", "🔥🚀"])
            self.assertEqual(py_notes, js_notes)

            # Truncated .zst stream must raise explicitly in both Python and JS
            trunc = compressed[:-5]
            p_trunc = pathlib.Path(td) / "trunc.zst"
            p_trunc.write_bytes(trunc)
            with self.assertRaises(Exception):
                list(iter_jsonl_zst(p_trunc))
            js_trunc = subprocess.run([
                "node", "--input-type=module", "-e", """
                import {readFileSync} from 'node:fs';
                import {streamZstJsonl} from './src/engines/grid-zstd.js';
                const bytes = Buffer.from(readFileSync(0, 'utf8').trim(), 'base64');
                await streamZstJsonl(new Blob([bytes]), () => {});
                """], input=base64.b64encode(trunc).decode("ascii"), text=True, encoding="utf-8", cwd=ROOT, capture_output=True)
            self.assertNotEqual(js_trunc.returncode, 0, "JS streamZstJsonl must reject truncated .zst frame")

    def test_qa_invalid_envelope_types_and_recovery_parity(self):
        from nexusforge_etl.event_reducer import reduce_jsonl_lines

        def run_both(lines):
            raw = [json.dumps(x) if isinstance(x, (dict, list)) else x for x in lines]
            py_r = reduce_jsonl_lines(raw)
            js_r = json.loads(subprocess.check_output([
                "node", "--input-type=module", "-e", """
                import {readFileSync} from 'node:fs';
                import {parseGridJsonl} from './src/engines/grid-parser.js';
                console.log(JSON.stringify(parseGridJsonl(readFileSync(0,'utf8'))));
                """], input="\n".join(raw), text=True, encoding="utf-8", cwd=ROOT))
            return py_r, js_r

        def env_start(uid, seq, game="001", valid=True, events_override=None, extra=None):
            d = {
                "id": uid,
                "seriesId": "001",
                "sequenceNumber": seq,
                "occurredAt": "2026-01-01T00:00:00Z",
                "events": [{"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": valid, "games": [{"id": game}]}}],
            }
            if events_override is not None:
                d["events"] = events_override
            if extra:
                d.update(extra)
            return d

        env_a = env_start("A", 1, "001", True)
        # 1) Control: A seq 1, B seq 1 -> 2 valid sessions, 0 invalid envelopes
        py_ctrl, js_ctrl = run_both([env_a, env_start("B", 1, "001", True)])
        self.assertEqual(py_ctrl["sessions_total"], 2)
        self.assertEqual(js_ctrl["sessionsCount"], 2)
        self.assertEqual(py_ctrl["invalid_envelopes"], 0)
        self.assertEqual(js_ctrl["invalidEnvelopes"], 0)
        self.assertEqual(py_ctrl["valid_game_keys"], ["lol:001:1:001", "lol:001:2:001"])
        self.assertEqual([g["gameKey"] for g in js_ctrl["validGames"]], py_ctrl["valid_game_keys"])

        # 2) Invalid B variants (seq=True, seq="1", seq=1.5, seq=-1, events=42) must NOT open a ghost session,
        #    MUST preserve A's valid state, and MUST allow valid C recovery (both seq=2 continuation and seq=1 reset)!
        cases = [
            ("bool_seq", env_start("B", True, "ghost", False), "invalid_sequence_number"),
            ("str_seq", env_start("B", "1", "ghost", False), "invalid_sequence_number"),
            ("float_seq", env_start("B", 1.5, "ghost", False), "invalid_sequence_number"),
            ("neg_seq", env_start("B", -1, "ghost", False), "invalid_sequence_number"),
            ("int_events", env_start("B", 2, "ghost", False, events_override=42), "invalid_events"),
            ("dict_id", env_start("B", 2, "ghost", False, extra={"id": {"bad": 1}}), "invalid_id"),
            ("bool_series", env_start("B", 2, "ghost", False, extra={"seriesId": False}), "invalid_series_id"),
        ]
        for label, bad_b, expected_reason in cases:
            with self.subTest(case=label):
                # Recovery C as seq=2 inside session 1 (proves bad B did NOT poison seenEnvelopeIds/seenSessionSeq/lastSeq)
                env_c_cont = {
                    "id": "C", "seriesId": "001", "sequenceNumber": 2, "occurredAt": "2026-01-01T00:05:00Z",
                    "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": "001"}, {"id": "002"}]}}],
                }
                py_r, js_r = run_both([env_a, bad_b, env_c_cont])
                self.assertEqual(py_r["sessions_total"], 1)
                self.assertEqual(js_r["sessionsCount"], 1)
                self.assertEqual(py_r["invalid_envelopes"], 1)
                self.assertEqual(js_r["invalidEnvelopes"], 1)
                self.assertEqual(py_r["invalid_envelope_reasons"], {expected_reason: 1})
                self.assertEqual(js_r["invalidEnvelopeReasons"], {expected_reason: 1})
                self.assertEqual(py_r["sequence_gaps"], 0)
                self.assertEqual(js_r["sequenceGaps"], 0)
                self.assertEqual(py_r["valid_game_keys"], ["lol:001:1:001", "lol:001:1:002"])
                self.assertEqual([g["gameKey"] for g in js_r["validGames"]], py_r["valid_game_keys"])

                # Recovery C reusing ID "B" and starting session 2 cleanly
                py_r2, js_r2 = run_both([env_a, bad_b, env_start("B", 1, "003", True)])
                self.assertEqual(py_r2["sessions_total"], 2)
                self.assertEqual(js_r2["sessionsCount"], 2)
                self.assertEqual(py_r2["duplicate_envelopes"], 0)
                self.assertEqual(js_r2["duplicateEnvelopes"], 0)
                self.assertEqual(py_r2["invalid_envelopes"], 1)
                self.assertEqual(js_r2["invalidEnvelopes"], 1)
                self.assertEqual(py_r2["valid_game_keys"], ["lol:001:1:001", "lol:001:2:003"])
                self.assertEqual([g["gameKey"] for g in js_r2["validGames"]], py_r2["valid_game_keys"])

        # 3) Optional fields omitted/null remain compatible (0 invalid envelopes) + JSON array counts as truncated_lines
        py_opt, js_opt = run_both([
            {},
            {"id": None, "seriesId": None, "sequenceNumber": None, "events": None},
            {"id": "opt1", "events": [{"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": "optG"}]}}]},
            [1, 2, 3],
        ])
        self.assertEqual(py_opt["invalid_envelopes"], 0)
        self.assertEqual(js_opt["invalidEnvelopes"], 0)
        self.assertEqual(py_opt["truncated_lines"], js_opt["truncatedLines"])
        self.assertEqual(py_opt["valid_game_keys"], [g["gameKey"] for g in js_opt["validGames"]])

    def test_qa_cross_series_unsafe_int_and_float_id_parity(self):
        from nexusforge_etl.event_reducer import reduce_jsonl_lines

        def run_both_raw(raw_lines):
            py_r = reduce_jsonl_lines(raw_lines)
            js_r = json.loads(subprocess.check_output([
                "node", "--input-type=module", "-e", """
                import {readFileSync} from 'node:fs';
                import {parseGridJsonl} from './src/engines/grid-parser.js';
                console.log(JSON.stringify(parseGridJsonl(readFileSync(0,'utf8'))));
                """], input="\n".join(raw_lines), text=True, encoding="utf-8", cwd=ROOT))
            return py_r, js_r

        # 1) Cross-series mismatch: A(001, seq1, start) -> B(002, seq2, full valid "bad") -> C(001, seq3, events:[])
        #    MUST reject B (series_id_mismatch), MUST NOT produce lol:001:1:bad, C stays in session 1!
        env_a = json.dumps({"id": "A", "seriesId": "001", "sequenceNumber": 1, "events": [
            {"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": "001"}]}}
        ]})
        env_b_cross = json.dumps({"id": "B", "seriesId": "002", "sequenceNumber": 2, "events": [
            {"type": "series-ended-game", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": "bad"}]}}
        ]})
        env_c_cont = json.dumps({"id": "C", "seriesId": "001", "sequenceNumber": 3, "events": []})
        py_x, js_x = run_both_raw([env_a, env_b_cross, env_c_cont])
        self.assertEqual(py_x["sessions_total"], 1)
        self.assertEqual(js_x["sessionsCount"], 1)
        self.assertEqual(py_x["invalid_envelopes"], 1)
        self.assertEqual(js_x["invalidEnvelopes"], 1)
        self.assertEqual(py_x["invalid_envelope_reasons"], {"series_id_mismatch": 1})
        self.assertEqual(js_x["invalidEnvelopeReasons"], {"series_id_mismatch": 1})
        self.assertEqual(py_x["valid_game_keys"], ["lol:001:1:001"])
        self.assertEqual([g["gameKey"] for g in js_x["validGames"]], ["lol:001:1:001"])
        self.assertEqual(py_x["sequence_gaps"], 1)
        self.assertEqual(js_x["sequenceGaps"], 1)

        # 2) Legitimate reset to series 002 at seq=1 with grid-started-feed -> 2 clean sessions!
        env_b_reset = json.dumps({"id": "B", "seriesId": "002", "sequenceNumber": 1, "events": [
            {"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": "002"}]}}
        ]})
        py_rst, js_rst = run_both_raw([env_a, env_b_reset])
        self.assertEqual(py_rst["sessions_total"], 2)
        self.assertEqual(js_rst["sessionsCount"], 2)
        self.assertEqual(py_rst["invalid_envelopes"], 0)
        self.assertEqual(js_rst["invalidEnvelopes"], 0)
        self.assertEqual(py_rst["valid_game_keys"], ["lol:001:1:001", "lol:002:2:002"])
        self.assertEqual([g["gameKey"] for g in js_rst["validGames"]], ["lol:001:1:001", "lol:002:2:002"])

        # 3) Unsafe integer (> MAX_SAFE_INTEGER) & float 12.0 & scientific notation rejected IDENTICALLY across
        #    envelope id, seriesId, sequenceNumber, game id, team id, and rollback target id!
        unsafe_cases = [
            ("series_unsafe_int", '{"id":"U","seriesId":9007199254740993,"sequenceNumber":1,"events":[{"type":"grid-started-feed"}]}', "invalid_series_id"),
            ("series_float_12_0", '{"id":"U","seriesId":12.0,"sequenceNumber":1,"events":[{"type":"grid-started-feed"}]}', "invalid_series_id"),
            ("series_sci", '{"id":"U","seriesId":1e5,"sequenceNumber":1,"events":[{"type":"grid-started-feed"}]}', "invalid_series_id"),
            ("env_unsafe_int", '{"id":9007199254740993,"seriesId":"002","sequenceNumber":1,"events":[{"type":"grid-started-feed"}]}', "invalid_id"),
            ("env_float_12_0", '{"id":12.0,"seriesId":"002","sequenceNumber":1,"events":[{"type":"grid-started-feed"}]}', "invalid_id"),
            ("seq_float_12_0", '{"id":"U","seriesId":"002","sequenceNumber":12.0,"events":[{"type":"grid-started-feed"}]}', "invalid_sequence_number"),
            ("seq_unsafe_int", '{"id":"U","seriesId":"002","sequenceNumber":9007199254740993,"events":[{"type":"grid-started-feed"}]}', "invalid_sequence_number"),
            ("game_unsafe_int", '{"id":"U","seriesId":"002","sequenceNumber":1,"events":[{"type":"grid-started-feed","includesFullState":true,"seriesState":{"valid":true,"games":[{"id":9007199254740993}]}}]}', "invalid_nested_id"),
            ("team_float_12_0", '{"id":"U","seriesId":"002","sequenceNumber":1,"events":[{"type":"grid-started-feed","includesFullState":true,"seriesState":{"valid":true,"games":[{"id":"g1","teams":[{"id":12.0,"name":"T"}]}]}}]}', "invalid_nested_id"),
            ("rollback_unsafe_int", '{"id":"U","seriesId":"001","sequenceNumber":2,"events":[{"type":"series-!started-game","target":{"id":9007199254740993}}]}', "invalid_nested_id"),
        ]
        for label, bad_raw, reason in unsafe_cases:
            with self.subTest(case=label):
                py_u, js_u = run_both_raw([env_a, bad_raw])
                self.assertEqual(py_u["sessions_total"], 1)
                self.assertEqual(js_u["sessionsCount"], 1)
                self.assertEqual(py_u["invalid_envelopes"], 1)
                self.assertEqual(js_u["invalidEnvelopes"], 1)
                self.assertEqual(py_u["invalid_envelope_reasons"], {reason: 1})
                self.assertEqual(js_u["invalidEnvelopeReasons"], {reason: 1})
                self.assertEqual(py_u["valid_game_keys"], ["lol:001:1:001"])
                self.assertEqual([g["gameKey"] for g in js_u["validGames"]], ["lol:001:1:001"])

        # 4) Controls: numeric 0, max safe int 9007199254740991, long string, leading zeros, and float inside string/position!
        long_sid = "9" * 40
        ctrl_lines = [
            json.dumps({"id": 0, "seriesId": 0, "sequenceNumber": 1, "events": [
                {"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": 0, "teams": [{"id": "0007", "name": '{"seriesId":12.0}', "score": 12.0}]}]}}
            ]}),
            json.dumps({"id": "s2", "seriesId": "000123", "sequenceNumber": 1, "events": [
                {"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": "000456"}]}}
            ]}),
            json.dumps({"id": "s3", "seriesId": "9007199254740993", "sequenceNumber": 1, "events": [
                {"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": long_sid}]}}
            ]}),
            json.dumps({"id": 9007199254740991, "seriesId": 9007199254740991, "sequenceNumber": 1, "events": [
                {"type": "grid-started-feed", "includesFullState": True, "seriesState": {"valid": True, "games": [{"id": 9007199254740991}]}}
            ]}),
        ]
        py_c, js_c = run_both_raw(ctrl_lines)
        self.assertEqual(py_c["invalid_envelopes"], 0)
        self.assertEqual(js_c["invalidEnvelopes"], 0)
        self.assertEqual(py_c["sessions_total"], 4)
        self.assertEqual(js_c["sessionsCount"], 4)
        expected_keys = [
            "lol:0:1:0",
            "lol:000123:2:000456",
            f"lol:9007199254740993:3:{long_sid}",
            "lol:9007199254740991:4:9007199254740991",
        ]
        self.assertEqual(py_c["valid_game_keys"], expected_keys)
        self.assertEqual([g["gameKey"] for g in js_c["validGames"]], expected_keys)

    def test_character_id_string_role_partial_and_same_name_parity(self):
        from nexusforge_etl.event_reducer import reduce_jsonl_lines
        raw_lines = [
            json.dumps({"id": "e1", "seriesId": "s61", "sequenceNumber": 1, "occurredAt": "2026-12-01T12:00:00Z",
                        "events": [{"type": "grid-started-feed", "includesFullState": False}]}),
            json.dumps({"id": "e2", "seriesId": "s61", "sequenceNumber": 2, "occurredAt": "2026-12-01T12:30:00Z",
                        "events": [{
                            "type": "series-ended-game", "includesFullState": True,
                            "seriesState": {
                                "title": {"nameShortened": "lol"}, "valid": True,
                                "games": [{
                                    "id": "g1", "sequenceNumber": 1,
                                    "teams": [{
                                        "id": "tA", "name": "Alpha", "side": "blue", "won": True,
                                        "players": [
                                            {"id": "p1", "name": "P1", "role": "TOP", "character": {"id": "90071992547409930"}},
                                            {"id": "p2", "name": "P2", "character": {"id": "90071992547409931", "name": "Sion"}},
                                            {"id": "p3", "name": "P3", "character": {"id": "90071992547409932", "name": "Sion"}},
                                            {"id": "p4", "name": "P4", "character": {"id": "uuid-char-opaque-99"}},
                                            {"id": "p5", "name": "P5", "character": {}},
                                        ]
                                    }]
                                }]
                            }
                        }]}),
            json.dumps({"id": "e3", "seriesId": "s61", "sequenceNumber": 3, "occurredAt": "2026-12-01T12:31:00Z",
                        "events": [{
                            "type": "player-metadata-patch", "includesFullState": False,
                            "seriesState": {
                                "valid": False,
                                "games": [
                                    {"id": "g1", "teams": [{"id": "tA", "players": [
                                        {"id": "p2", "role": "MID"},
                                        {"id": "p4", "character": {"name": "OpaqueHero"}},
                                    ]}]},
                                    {"id": "ghost", "teams": []}
                                ]
                            }
                        }]}),
        ]
        py_r = reduce_jsonl_lines(raw_lines)
        js_r = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", """
            import {readFileSync} from 'node:fs';
            import {parseGridJsonl} from './src/engines/grid-parser.js';
            console.log(JSON.stringify(parseGridJsonl(readFileSync(0,'utf8'))));
            """], input="\n".join(raw_lines), text=True, encoding="utf-8", cwd=ROOT))

        self.assertEqual(py_r["valid_game_ids"], ["g1"])
        self.assertEqual([g["gameId"] for g in js_r["validGames"]], ["g1"])
        py_players = py_r["valid_games"][0]["teams"][0]["players"]
        js_players = [
            {k: p[k] for k in ("id", "name", "role", "characterId", "characterName", "champion")}
            for p in js_r["validGames"][0]["teams"][0]["players"]
        ]
        self.assertEqual(py_players, js_players)
        by_id = {p["id"]: p for p in py_players}
        self.assertEqual(by_id["p1"]["characterId"], "90071992547409930")
        self.assertIsNone(by_id["p1"]["characterName"])
        self.assertEqual(by_id["p1"]["champion"], "Unknown")
        self.assertEqual(by_id["p1"]["role"], "TOP")
        self.assertEqual(by_id["p2"]["characterId"], "90071992547409931")
        self.assertEqual(by_id["p2"]["characterName"], "Sion")
        self.assertEqual(by_id["p2"]["role"], "MID")
        self.assertEqual(by_id["p3"]["characterId"], "90071992547409932")
        self.assertEqual(by_id["p4"]["characterId"], "uuid-char-opaque-99")
        self.assertEqual(by_id["p4"]["characterName"], "OpaqueHero")
        self.assertIsNone(by_id["p5"]["characterId"])
        self.assertIsNone(by_id["p5"]["characterName"])

    def test_character_id_change_replaces_object_parity(self):
        from nexusforge_etl.event_reducer import merge_partial_state, reduce_jsonl_lines

        id_a = "90071992547409930"
        id_b = "90071992547409931"

        def mk_base():
            return {
                "valid": True,
                "games": [{
                    "id": "42",
                    "teams": [{
                        "id": "1", "name": "One", "side": "blue", "won": True,
                        "players": [{
                            "id": "p", "name": "P", "role": "TOP", "kills": 1,
                            "character": {"id": id_a, "name": "Sion", "skin": "Mecha"},
                            "meta": {"id": "m1", "note": "unrelated-keep"},
                        }],
                    }],
                }],
            }

        def js_merge(base, patch):
            return json.loads(subprocess.check_output([
                "node", "--input-type=module", "-e", """
                import {readFileSync} from 'node:fs';
                import {mergePartialState} from './src/engines/grid-parser.js';
                const [b, p] = JSON.parse(readFileSync(0,'utf8'));
                console.log(JSON.stringify(mergePartialState(b, p)));
                """], input=json.dumps([base, patch]), text=True, encoding="utf-8", cwd=ROOT))

        def run_stream_both(patches):
            raw = [
                json.dumps({"id": "e1", "seriesId": "s64", "sequenceNumber": 1, "events": [{"type": "grid-started-feed", "includesFullState": False}]}),
                json.dumps({"id": "e2", "seriesId": "s64", "sequenceNumber": 2, "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": mk_base()}]}),
            ]
            for i, pt in enumerate(patches):
                raw.append(json.dumps({"id": f"e{i+3}", "seriesId": "s64", "sequenceNumber": i + 3, "events": [{"type": "player-patch", "includesFullState": False, "seriesState": pt}]}))
            py_r = reduce_jsonl_lines(raw)
            js_r = json.loads(subprocess.check_output([
                "node", "--input-type=module", "-e", """
                import {readFileSync} from 'node:fs';
                import {parseGridJsonl} from './src/engines/grid-parser.js';
                console.log(JSON.stringify(parseGridJsonl(readFileSync(0,'utf8'))));
                """], input="\n".join(raw), text=True, encoding="utf-8", cwd=ROOT))
            return py_r, js_r

        # 1) Direct merge: A(Sion) -> B replaces character cleanly; role, kills & unrelated meta untouched
        p_b = {"games": [{"id": "42", "teams": [{"id": "1", "players": [{"id": "p", "character": {"id": id_b}, "meta": {"id": "m2"}}]}]}]}
        py_b = merge_partial_state(mk_base(), p_b)
        js_b = js_merge(mk_base(), p_b)
        self.assertEqual(py_b, js_b)
        pl_b = py_b["games"][0]["teams"][0]["players"][0]
        self.assertEqual(pl_b["character"], {"id": id_b})
        self.assertEqual(pl_b["role"], "TOP")
        self.assertEqual(pl_b["kills"], 1)
        self.assertEqual(pl_b["meta"], {"id": "m2", "note": "unrelated-keep"})

        # 2) Same ID, kills-only, character:None & character:{id:None} preserve Sion identically in both
        for patch in (
            {"games": [{"id": "42", "teams": [{"id": "1", "players": [{"id": "p", "character": {"id": id_a, "name": None, "tag": "ok"}}]}]}]},
            {"games": [{"id": "42", "teams": [{"id": "1", "players": [{"id": "p", "kills": 5}]}]}]},
            {"games": [{"id": "42", "teams": [{"id": "1", "players": [{"id": "p", "character": None}]}]}]},
            {"games": [{"id": "42", "teams": [{"id": "1", "players": [{"id": "p", "character": {"id": None, "patchNote": "x"}}]}]}]},
        ):
            py_m = merge_partial_state(mk_base(), patch)
            js_m = js_merge(mk_base(), patch)
            self.assertEqual(py_m, js_m)
            self.assertEqual(py_m["games"][0]["teams"][0]["players"][0]["character"]["name"], "Sion")

        # 3) A -> B -> A direct & full stream parity: MUST NOT resurrect stale Sion!
        p_a = {"games": [{"id": "42", "teams": [{"id": "1", "players": [{"id": "p", "character": {"id": id_a}}]}]}]}
        py_aba = merge_partial_state(py_b, p_a)
        js_aba = js_merge(js_b, p_a)
        self.assertEqual(py_aba, js_aba)
        self.assertEqual(py_aba["games"][0]["teams"][0]["players"][0]["character"], {"id": id_a})

        for label, patches, expected_id in (
            ("A_to_B", [p_b], id_b),
            ("A_to_B_to_A", [p_b, p_a], id_a),
        ):
            with self.subTest(case=label):
                py_s, js_s = run_stream_both(patches)
                py_p = py_s["valid_games"][0]["teams"][0]["players"][0]
                js_raw_p = js_s["validGames"][0]["teams"][0]["players"][0]
                js_p = {k: js_raw_p[k] for k in ("id", "name", "role", "characterId", "characterName", "champion")}
                self.assertEqual(py_p, js_p)
                self.assertEqual(py_p["characterId"], expected_id)
                self.assertIsNone(py_p["characterName"])
                self.assertEqual(py_p["champion"], "Unknown")
                self.assertEqual(py_p["role"], "TOP")



