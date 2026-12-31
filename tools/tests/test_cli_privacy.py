"""ETL CLI report privacy minimization & valid_games memory tests (Stage 65)."""
from __future__ import annotations

import json
import pathlib
import subprocess
import sys
import tempfile
import tracemalloc
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

from nexusforge_etl.event_reducer import reduce_jsonl_lines, reduce_series_envelopes


class TestCliPrivacyAndMemory(unittest.TestCase):
    def test_include_valid_games_false_preserves_audit_parity_and_reduces_memory(self):
        # Build multi-session feed with valid games containing large padded player dicts
        envelopes = []
        pad = "P" * 2048
        for s in range(1, 21):
            envelopes.append({
                "id": f"s{s}-e1", "seriesId": f"ser-{s}", "sequenceNumber": 1,
                "occurredAt": "2026-12-01T12:00:00Z",
                "events": [{"type": "grid-started-feed", "includesFullState": False}],
            })
            envelopes.append({
                "id": f"s{s}-e2", "seriesId": f"ser-{s}", "sequenceNumber": 2,
                "occurredAt": "2026-12-01T12:30:00Z",
                "events": [{
                    "type": "series-ended-game", "includesFullState": True,
                    "seriesState": {
                        "valid": True,
                        "games": [{
                            "id": f"g-{s}",
                            "teams": [{
                                "id": "t1", "name": "Alpha",
                                "players": [
                                    {"id": f"p-{s}-{i}", "name": f"Player{i}", "role": "TOP",
                                     "character": {"id": f"900719925474099{s:02d}{i}", "name": "Sion"},
                                     "pad": pad}
                                    for i in range(10)
                                ],
                            }],
                        }],
                    },
                }],
            })
            envelopes.append({
                "id": f"s{s}-e3", "seriesId": f"ser-{s}", "sequenceNumber": 3,
                "occurredAt": "2026-12-01T12:31:00Z",
                "events": [{
                    "type": "player-patch", "includesFullState": False,
                    "seriesState": {
                        "games": [{"id": f"g-{s}", "teams": [{"id": "t1", "players": [{"id": f"p-{s}-0", "role": "MID"}]}]}]
                    },
                }],
            })

        # Warm up once
        reduce_series_envelopes(envelopes[:3], include_valid_games=True)

        tracemalloc.start()
        full = reduce_series_envelopes(envelopes, include_valid_games=True)
        _, peak_full = tracemalloc.get_traced_memory()
        tracemalloc.stop()

        tracemalloc.start()
        lean = reduce_series_envelopes(envelopes, include_valid_games=False)
        _, peak_lean = tracemalloc.get_traced_memory()
        tracemalloc.stop()

        self.assertIn("valid_games", full)
        self.assertEqual(len(full["valid_games"]), 20)
        self.assertNotIn("valid_games", lean)

        for k in (
            "sessions_total", "sessions_valid", "sessions_invalid", "sessions_unknown",
            "duplicate_envelopes", "invalid_envelopes", "invalid_envelope_reasons",
            "sequence_gaps", "out_of_order", "missing_timestamps",
            "rollbacks_handled", "rolled_back_games", "valid_game_ids", "valid_game_keys",
            "top_event_types",
        ):
            self.assertEqual(lean[k], full[k], f"Audit field mismatch for {k}")

        # Audit-only mode avoids deepcopying merged_state and retaining final_state / valid_games
        self.assertLess(peak_lean, peak_full / 4, f"Expected substantial savings: lean={peak_lean} vs full={peak_full}")

        # Also check reduce_jsonl_lines(..., include_valid_games=False) keeps truncated_lines
        raw = [json.dumps(e) for e in envelopes[:3]] + ['{"truncated":']
        jl_lean = reduce_jsonl_lines(raw, include_valid_games=False)
        self.assertNotIn("valid_games", jl_lean)
        self.assertEqual(jl_lean["truncated_lines"], 1)
        self.assertEqual(jl_lean["sessions_valid"], 1)

    def test_cli_omits_raw_player_team_character_and_match_id_sentinels(self):
        try:
            import zstandard
        except ImportError:
            self.skipTest("zstandard not installed")

        sentinels = {
            "player_id": "SENTINEL_PLAYER_ID_999",
            "player_name": "SENTINEL_PLAYER_NAME_888",
            "opp_team_id": "SENTINEL_TEAM_ID_777",
            "opp_team_name": "SENTINEL_TEAM_NAME_666",
            "char_id_num": "90071992547409930",
            "char_id_uuid": "SENTINEL_CHAR_UUID_555",
            "zst_char_name": "SENTINEL_ZST_CHAR_NAME_444",
            "series_id": "SENTINEL_SERIES_ID_333",
            "game_id": "SENTINEL_GAME_ID_222",
            "rb_game_id": "SENTINEL_RB_GAME_111",
        }

        with tempfile.TemporaryDirectory() as td:
            data_dir = pathlib.Path(td)
            (data_dir / "meta").mkdir()
            (data_dir / "lol").mkdir()
            out_path = data_dir / "out" / "summary.json"

            (data_dir / "meta" / "games.csv").write_text(
                "title,series_id,session,game_id,session_valid,team1_id,team1_name,team2_id,team2_name,winner_team_id\n"
                f"lol,{sentinels['series_id']},1,{sentinels['game_id']},true,tAlpha,SynthAlpha,{sentinels['opp_team_id']},{sentinels['opp_team_name']},tAlpha\n",
                encoding="utf-8",
            )
            (data_dir / "meta" / "rosters.csv").write_text(
                "title,series_id,session,game_id,team_id,team_name,player_id,player_name,character_name\n"
                f"lol,{sentinels['series_id']},1,{sentinels['game_id']},tAlpha,SynthAlpha,{sentinels['player_id']},{sentinels['player_name']},Ahri\n",
                encoding="utf-8",
            )

            events = [
                {"id": "e1", "seriesId": sentinels["series_id"], "sequenceNumber": 1, "occurredAt": "2026-12-01T12:00:00Z",
                 "events": [{"type": "grid-started-feed", "includesFullState": False}]},
                {"id": "e1", "seriesId": sentinels["series_id"], "sequenceNumber": 1, "occurredAt": "2026-12-01T12:00:00Z",
                 "events": [{"type": "grid-started-feed", "includesFullState": False}]},
                {"id": "e2", "seriesId": sentinels["series_id"], "sequenceNumber": 2, "occurredAt": "2026-12-01T12:02:00Z",
                 "events": [{"type": "series-!started-game", "target": {"id": sentinels["rb_game_id"]}}]},
                {"id": "e3", "seriesId": sentinels["series_id"], "sequenceNumber": 3, "occurredAt": "2026-12-01T12:30:00Z",
                 "events": [{
                     "type": "series-ended-game", "includesFullState": True,
                     "seriesState": {
                         "valid": True,
                         "games": [
                             {"id": sentinels["rb_game_id"], "teams": []},
                             {"id": sentinels["game_id"], "teams": [
                                 {"id": "tAlpha", "name": "SynthAlpha", "players": [
                                     {"id": sentinels["player_id"], "name": sentinels["player_name"], "role": "TOP",
                                      "character": {"id": sentinels["char_id_num"], "name": sentinels["zst_char_name"]}}
                                 ]},
                                 {"id": sentinels["opp_team_id"], "name": sentinels["opp_team_name"], "players": [
                                     {"id": "opp-p", "name": "OppHidden", "role": "MID",
                                      "character": {"id": sentinels["char_id_uuid"]}}
                                 ]},
                             ]},
                         ],
                     },
                 }]},
                {"id": "e4", "seriesId": sentinels["series_id"], "sequenceNumber": 1, "occurredAt": "2026-12-02T00:00:00Z",
                 "events": [{"type": "grid-started-feed", "includesFullState": True,
                             "seriesState": {"valid": False, "games": [{"id": "frag"}]}}]},
            ]
            raw = ("\n".join(json.dumps(e) for e in events) + "\n").encode("utf-8")
            (data_dir / "lol" / "events_synth_grid.jsonl.zst").write_bytes(zstandard.ZstdCompressor().compress(raw))

            proc = subprocess.run(
                [
                    sys.executable, "-X", "utf8=0", "-B", "-m", "nexusforge_etl.cli",
                    "--data-dir", str(data_dir),
                    "--team", "SynthAlpha",
                    "--feed", "lol/events_synth_grid.jsonl.zst",
                    "--out", str(out_path),
                ],
                cwd=ROOT / "tools",
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            raw_json = out_path.read_text(encoding="utf-8")
            report = json.loads(raw_json)

            # Confirm NO raw sentinel leaked anywhere in persisted summary.json
            for key, value in sentinels.items():
                self.assertNotIn(value, raw_json, f"CLI report leaked sentinel {key}={value}")
            self.assertNotIn("OppHidden", raw_json)

            fa = report["feed_audit"]
            self.assertNotIn("valid_games", fa)
            self.assertNotIn("valid_game_ids", fa)
            self.assertNotIn("valid_game_keys", fa)
            self.assertNotIn("rolled_back_games", fa)
            self.assertEqual(fa["sessions_total"], 2)
            self.assertEqual(fa["sessions_valid"], 1)
            self.assertEqual(fa["sessions_invalid"], 1)
            self.assertEqual(fa["sessions_unknown"], 0)
            self.assertEqual(fa["duplicate_envelopes"], 1)
            self.assertEqual(fa["rollbacks_handled"], 1)
            self.assertEqual(fa["rolled_back_games_count"], 1)
            self.assertEqual(fa["valid_games_count"], 1)
            self.assertEqual(report["valid_games"], 1)
            self.assertEqual(report["aggregates"]["unique_champions"], 1)
            self.assertEqual(report["aggregates"]["unique_players"], 1)


if __name__ == "__main__":
    unittest.main()
