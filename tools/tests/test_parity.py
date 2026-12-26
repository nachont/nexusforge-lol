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
            """], input="\n".join(map(json.dumps,stream)), text=True, cwd=ROOT))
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
