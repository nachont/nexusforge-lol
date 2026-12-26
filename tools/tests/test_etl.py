"""Unit tests for NexusForge v5 GRID streaming ETL package (JS↔Python parity)."""
from __future__ import annotations

import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from nexusforge_etl.event_reducer import reduce_series_envelopes


class TestEventReducerV5(unittest.TestCase):
    def test_multisession_rollback_dedup_partial_merge(self):
        envelopes = [
            {"id": "e1", "seriesId": "2885343", "sequenceNumber": 1, "occurredAt": "2026-01-01T00:00:00Z",
             "events": [{"type": "grid-started-feed"}]},
            {"id": "e1", "seriesId": "2885343", "sequenceNumber": 1, "occurredAt": "2026-01-01T00:00:00Z",
             "events": [{"type": "grid-started-feed"}]},  # duplicate!
            {"id": "e2", "seriesId": "2885343", "sequenceNumber": 2, "occurredAt": "2026-01-01T00:01:00Z",
             "events": [{"type": "series-!started-game", "target": {"id": "aborted-1"}}]},
            {"id": "e3", "seriesId": "2885343", "sequenceNumber": 3, "occurredAt": "2026-01-01T00:25:00Z",
             "events": [{"type": "series-ended-game", "includesFullState": True,
                         "seriesState": {"valid": True, "games": [{"id": "aborted-1"}, {"id": "real-1", "teams": [{"id": "t1", "score": 0}]}]}}]},
            # Partial merge updates score without wiping other games!
            {"id": "e4", "seriesId": "2885343", "sequenceNumber": 5, "occurredAt": None,
             "events": [{"type": "team-won-game", "includesFullState": False,
                         "seriesState": {"games": [{"id": "real-1", "teams": [{"id": "t1", "score": 1}]}]}}]},
            # Second session (invalid fragment)
            {"id": "e5", "seriesId": "2885343", "sequenceNumber": 1, "occurredAt": "2026-01-03T00:00:00Z",
             "events": [{"type": "grid-started-feed"}]},
            {"id": "e6", "seriesId": "2885343", "sequenceNumber": 2, "occurredAt": "2026-01-03T00:05:00Z",
             "events": [{"type": "grid-ended-feed", "includesFullState": True,
                         "seriesState": {"valid": False, "games": [{"id": "frag-1"}]}}]},
            # Third session (unknown validity)
            {"id": "e7", "seriesId": "2885343", "sequenceNumber": 1, "occurredAt": "2026-01-04T00:00:00Z",
             "events": [{"type": "grid-started-feed"}]},
        ]
        res = reduce_series_envelopes(envelopes)
        self.assertEqual(res["sessions_total"], 3)
        self.assertEqual(res["sessions_valid"], 1)
        self.assertEqual(res["sessions_invalid"], 1)
        self.assertEqual(res["sessions_unknown"], 1)
        self.assertEqual(res["duplicate_envelopes"], 1)
        self.assertEqual(res["sequence_gaps"], 1)
        self.assertEqual(res["missing_timestamps"], 1)
        self.assertEqual(res["rollbacks_handled"], 1)
        self.assertEqual(res["valid_game_ids"], ["real-1"])


if __name__ == "__main__":
    unittest.main()
