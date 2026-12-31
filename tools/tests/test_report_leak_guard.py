"""Stage 67 & 70 — Content-based JSON report leak guard unit tests (any extension, safe limits, no symlinks)."""
from __future__ import annotations

import hashlib
import io
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

from check_report_leaks import inspect_json_payload, main as guard_main
from nexusforge_etl.event_reducer import reduce_series_envelopes


class TestReportLeakGuard(unittest.TestCase):
    def _run_guard_capture(self, argv: list[str]) -> tuple[int, str, str]:
        buf_out, buf_err = io.StringIO(), io.StringIO()
        with redirect_stdout(buf_out), redirect_stderr(buf_err):
            rc = guard_main(argv)
        return rc, buf_out.getvalue(), buf_err.getvalue()

    def test_detects_custom_out_etl_reports_across_arbitrary_extensions_and_case(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            (d / "meta").mkdir()
            (d / "lol").mkdir()
            (d / "meta" / "games.csv").write_text(
                "title,series_id,session,game_id,session_valid,team1_id,team1_name,team2_id,team2_name,winner_team_id\n"
                "lol,s1,1,g1,true,tA,SENTINEL_TEAM_FILTER,tB,SENTINEL_OPP_99,tA\n",
                encoding="utf-8",
            )
            (d / "meta" / "rosters.csv").write_text(
                "title,series_id,session,game_id,team_id,team_name,player_id,player_name,character_name\n"
                "lol,s1,1,g1,tA,SENTINEL_TEAM_FILTER,p1,P1,Ahri\n",
                encoding="utf-8",
            )

            # Test .json, .JSON, .report, no extension (`summary`), and uppercase nested dir
            upper_dir = d / "Reports" / "UPPER"
            upper_dir.mkdir(parents=True)
            targets = [
                d / "out.json",
                d / "custom.JSON",
                d / "custom.report",
                d / "summary",
                upper_dir / "audit.dat",
            ]
            for idx, target in enumerate(targets):
                if idx == 0:
                    proc = subprocess.run(
                        [sys.executable, "-X", "utf8=0", "-B", "-m", "nexusforge_etl.cli",
                         "--data-dir", str(d), "--team", "SENTINEL_TEAM_FILTER", "--out", str(target)],
                        cwd=ROOT / "tools", capture_output=True, text=True, encoding="utf-8",
                    )
                    self.assertEqual(proc.returncode, 0, proc.stderr)
                else:
                    target.write_bytes(targets[0].read_bytes())

            for target in targets:
                with self.subTest(target=target.name):
                    before_sha = hashlib.sha256(target.read_bytes()).hexdigest()
                    rc, out, err = self._run_guard_capture(["--paths", str(target)])
                    self.assertEqual(rc, 1, f"Expected exit 1 for {target}")
                    self.assertIn("nexusforge_etl_cli_report", err)
                    # Never print report contents or sentinel values!
                    self.assertNotIn("SENTINEL_TEAM_FILTER", out + err)
                    self.assertNotIn("SENTINEL_OPP_99", out + err)
                    self.assertNotIn("Ahri", out + err)
                    # Strictly read-only
                    self.assertEqual(hashlib.sha256(target.read_bytes()).hexdigest(), before_sha)

            # Directory scan catches ALL 5 files even inside uppercase nested dirs
            rc_dir, _, err_dir = self._run_guard_capture(["--paths", str(upper_dir)])
            self.assertEqual(rc_dir, 1)
            self.assertIn("audit.dat", err_dir)

            # Legacy grid_etl.py shape, raw reducer dump, protected draft export & GRID envelope
            legacy = d / "alt_legacy.rpt"
            legacy.write_text(json.dumps({
                "meta": {"team_filter": "Alpha", "valid_lol_games": 1, "invalid_filtered": 0, "unknown_filtered": 0, "unique_series": 1, "top_champions": [["Ahri", 1]]},
                "feed_audit": {"file": "x.zst", "sessions_total": 1, "sessions_valid": 1, "rollbacks_handled": 0},
            }), encoding="utf-8")
            self.assertEqual(self._run_guard_capture(["--paths", str(legacy)])[0], 1)

            raw_dump = reduce_series_envelopes([{
                "id": "e1", "seriesId": "s1", "sequenceNumber": 1,
                "events": [{"type": "series-ended-game", "includesFullState": True, "seriesState": {
                    "valid": True, "games": [{"id": "g1", "teams": [{"id": "t1", "players": [{"id": "p1", "character": {"id": "90071992547409930"}}]}]}]
                }}],
            }])
            dump_p = d / "raw_dump_no_ext"
            dump_p.write_text(json.dumps(raw_dump), encoding="utf-8")
            reasons = inspect_json_payload(raw_dump)
            self.assertIn("raw_event_reducer_dump", reasons)
            self.assertIn("raw_valid_games_player_rows", reasons)
            self.assertEqual(self._run_guard_capture(["--paths", str(dump_p)])[0], 1)

            prot_draft = d / "draft_export.bak"
            prot_draft.write_text(json.dumps({
                "schema": "nexusforge-draft/v2", "dataset_mode": "LOCAL GRID DATA", "protected_local_data": True,
            }), encoding="utf-8")
            self.assertEqual(self._run_guard_capture(["--paths", str(prot_draft)])[0], 1)

            raw_env = d / "single_env.txt"
            raw_env.write_text("\ufeff  " + json.dumps({
                "id": "e1", "seriesId": "100", "sequenceNumber": 1,
                "events": [{"type": "grid-started-feed", "includesFullState": False}],
            }), encoding="utf-8")
            self.assertEqual(self._run_guard_capture(["--paths", str(raw_env)])[0], 1)

    def test_allows_legitimate_files_skips_binaries_oversized_and_symlinks(self):
        with tempfile.TemporaryDirectory() as td, tempfile.TemporaryDirectory() as outside_td:
            d = pathlib.Path(td)
            outside = pathlib.Path(outside_td)

            # Legitimate JSON & non-JSON files
            legit = {
                "package.json": {"name": "nexusforge-lol", "version": "5.0.0", "scripts": {"test": "echo ok"}},
                "tsconfig.json": {"compilerOptions": {"target": "ES2022", "strict": True}},
                "manifest.json": {"name": "NexusForge", "description": "Tracks valid_games and sessions_total metrics locally."},
                "demo_draft.json": {"schema": "nexusforge-draft/v2", "dataset_mode": "SYNTHETIC DEMO", "protected_local_data": False, "mode": "hard"},
                "notes.json": {"valid_games": "text mention only", "events": [{"type": "ui-click"}]},
            }
            for fname, payload in legit.items():
                (d / fname).write_text(json.dumps(payload), encoding="utf-8")
            (d / "notes.report").write_text("plain text mentioning valid_games and sessions_total", encoding="utf-8")
            (d / "broken.report").write_text("{not valid json", encoding="utf-8")
            (d / "binary.bin").write_bytes(b"{\x00\x01\x02" + b"A" * 128)
            (d / "oversized.report").write_text(
                json.dumps({"valid_games": 1, "invalid_filtered": 0, "unknown_filtered": 0, "aggregates": {"top_champions": []}, "pad": "x" * 2048}),
                encoding="utf-8",
            )

            # Outside leaking report linked via symlink (must NOT be followed!)
            secret_out = outside / "secret.report"
            secret_out.write_text(json.dumps({
                "valid_games": 1, "invalid_filtered": 0, "unknown_filtered": 0, "aggregates": {"top_champions": []},
            }), encoding="utf-8")
            created_link = False
            try:
                os.symlink(secret_out, d / "link_to_outside.report")
                created_link = True
            except (OSError, NotImplementedError):
                pass

            rc, out, _ = self._run_guard_capture(["--paths", str(d), "--max-bytes", "512"])
            self.assertEqual(rc, 0, out)
            self.assertIn("skipped_oversized=1", out)
            if created_link:
                self.assertIn("skipped_links=1", out)

            # Check invalid --max-bytes rejected cleanly
            self.assertEqual(self._run_guard_capture(["--paths", str(d), "--max-bytes", "0"])[0], 2)

    def test_git_mode_detects_extensionless_and_uppercase_tracked_reports(self):
        with tempfile.TemporaryDirectory() as td:
            repo = pathlib.Path(td)
            subprocess.check_call(["git", "init", "-q"], cwd=repo)
            upper = repo / "Reports" / "OUT"
            upper.mkdir(parents=True)
            (repo / "package.json").write_text(json.dumps({"name": "ok"}), encoding="utf-8")
            leak = upper / "summary"
            leak.write_text(json.dumps({
                "valid_games": 1, "invalid_filtered": 0, "unknown_filtered": 0,
                "aggregates": {"unique_champions": 1, "top_champions": []},
            }), encoding="utf-8")
            subprocess.check_call(["git", "add", "package.json", "Reports/OUT/summary"], cwd=repo)
            rc, _, err = self._run_guard_capture(["--git", "--repo-root", str(repo)])
            self.assertEqual(rc, 1)
            self.assertIn("summary", err)
            self.assertIn("nexusforge_etl_cli_report", err)


if __name__ == "__main__":
    unittest.main()
