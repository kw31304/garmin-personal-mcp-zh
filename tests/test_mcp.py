"""Unit tests for Garmin (health) + Strava (workouts) MCP server."""
from __future__ import annotations

import os
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import MagicMock, patch

from garmin_personal_mcp import config, garmin_client, server, strava_client


class ConfigTests(unittest.TestCase):
    def test_load_dotenv_respects_existing_env(self):
        with tempfile.TemporaryDirectory() as tmp:
            env_file = Path(tmp) / ".env"
            env_file.write_text(
                "TEST_GARMIN_KEY=from_file\nTEST_STRAVA_ID=file_id\n",
                encoding="utf-8",
            )
            with patch.dict(os.environ, {"TEST_GARMIN_KEY": "from_env"}, clear=False):
                os.environ.pop("TEST_STRAVA_ID", None)
                config.load_dotenv(env_file)
                self.assertEqual(os.environ["TEST_GARMIN_KEY"], "from_env")
                self.assertEqual(os.environ["TEST_STRAVA_ID"], "file_id")
                os.environ.pop("TEST_STRAVA_ID", None)

    def test_chunks_and_fmt_duration(self):
        parts = list(config.chunks(date(2026, 1, 1), date(2026, 1, 10), 4))
        self.assertEqual(
            parts,
            [
                (date(2026, 1, 1), date(2026, 1, 4)),
                (date(2026, 1, 5), date(2026, 1, 8)),
                (date(2026, 1, 9), date(2026, 1, 10)),
            ],
        )
        self.assertEqual(config.fmt_duration(3665), "1:01:05")
        self.assertEqual(config.fmt_duration(250), "4:10")
        self.assertIsNone(config.fmt_duration(None))


class StravaRateLimiterTests(unittest.TestCase):
    def test_header_parsing_and_budget_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            limiter = strava_client.StravaRateLimiter(Path(tmp) / "rate_limit.json")
            snap = limiter.update_from_headers({
                "X-RateLimit-Limit": "200,2000",
                "X-RateLimit-Usage": "96,500",
                "X-ReadRateLimit-Limit": "100,1000",
                "X-ReadRateLimit-Usage": "96,500",
            })
            self.assertEqual(snap["read_15m_used"], 96)
            self.assertEqual(snap["read_15m_remaining"], 4)
            limiter.check_budget(reserve_15m=3, reserve_day=20)
            with self.assertRaises(strava_client.StravaRateLimitError):
                limiter.check_budget(reserve_15m=5, reserve_day=20)

    def test_daily_budget_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            limiter = strava_client.StravaRateLimiter(Path(tmp) / "rate_limit.json")
            limiter.update_from_headers({
                "X-ReadRateLimit-Limit": "100,1000",
                "X-ReadRateLimit-Usage": "10,985",
            })
            with self.assertRaises(strava_client.StravaRateLimitError):
                limiter.check_budget(reserve_15m=3, reserve_day=20)


class StravaClientCacheTests(unittest.TestCase):
    def test_incremental_sync_and_detail_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            sc = strava_client.StravaClient(data_dir=Path(tmp))
            sample_acts = [
                {
                    "id": 101,
                    "name": "Morning Run",
                    "sport_type": "Run",
                    "distance": 10000.0,
                    "moving_time": 2700,
                    "elapsed_time": 2750,
                    "total_elevation_gain": 45.0,
                    "start_date": "2026-12-10T00:00:00Z",
                    "start_date_local": "2026-12-10T08:00:00Z",
                    "average_speed": 3.7,
                    "average_heartrate": 152.0,
                },
                {
                    "id": 102,
                    "name": "Weekend Ride",
                    "sport_type": "Ride",
                    "distance": 52000.0,
                    "moving_time": 6000,
                    "elapsed_time": 6400,
                    "total_elevation_gain": 520.0,
                    "start_date": "2026-12-12T01:00:00Z",
                    "start_date_local": "2026-12-12T09:00:00Z",
                    "average_speed": 8.67,
                    "average_watts": 195.0,
                },
            ]
            with patch.object(sc, "get", return_value=sample_acts) as mock_get:
                acts, meta = sc.sync_activity_index()
                self.assertEqual(len(acts), 2)
                self.assertFalse(meta["from_cache"])
                self.assertTrue(meta["full_history_synced"])
                self.assertEqual(mock_get.call_count, 1)
                slim = strava_client.slim_strava_activity(acts[0])
                self.assertEqual(slim["url"], f"https://www.strava.com/activities/{slim['activity_id']}")

                # Second call within TTL hits local cache with 0 API calls
                acts2, meta2 = sc.sync_activity_index()
                self.assertEqual(len(acts2), 2)
                self.assertTrue(meta2["from_cache"])
                self.assertEqual(mock_get.call_count, 1)

            with patch.object(sc, "get", return_value={"id": 101, "calories": 650}) as mock_detail:
                d1, c1 = sc.get_activity_detail("101")
                self.assertFalse(c1)
                self.assertEqual(d1["calories"], 650)
                d2, c2 = sc.get_activity_detail("101")
                self.assertTrue(c2)
                self.assertEqual(mock_detail.call_count, 1)


class ServerDispatchTests(unittest.TestCase):
    def test_initialize_and_tools_list(self):
        init_resp = server.handle({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
        self.assertEqual(init_resp["result"]["serverInfo"]["name"], "garmin-strava-mcp-zh")

        list_resp = server.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        names = {t["name"] for t in list_resp["result"]["tools"]}
        self.assertIn("garmin_sleep", names)
        self.assertIn("garmin_recovery", names)
        self.assertIn("garmin_health_metrics", names)
        self.assertIn("strava_activities", names)
        self.assertIn("strava_rate_limit", names)
        self.assertIn("fitness_summary", names)
        self.assertNotIn("garmin_activities", names)

    def test_fitness_summary_combines_sources(self):
        fake_strava = {
            "activities": [
                {"type": "Run", "moving_seconds": 3600, "distance_km": 12.0, "elevation_gain_m": 80.0}
            ],
            "rate_limit": {"read_15m_used": 1},
        }
        fake_sleep = {"summary": {"nights": 7, "avg_hours": 7.2, "avg_score": 82}}
        fake_rec = {"days": [{"date": "2026-12-13", "hrv": 58, "resting_hr": 50, "stress": 24}]}
        fake_daily = {"days": [{"date": "2026-12-13", "steps": 9500}]}

        with (
            patch.object(server, "tool_strava_activities", return_value=fake_strava),
            patch.object(server, "tool_garmin_sleep", return_value=fake_sleep),
            patch.object(server, "tool_garmin_recovery", return_value=fake_rec),
            patch.object(server, "tool_garmin_daily", return_value=fake_daily),
        ):
            res = server.tool_fitness_summary({"days": 7})
            self.assertEqual(res["strava_workouts"]["count"], 1)
            self.assertEqual(res["strava_workouts"]["total_km"], 12.0)
            self.assertEqual(res["garmin_health"]["sleep"]["avg_hours"], 7.2)
            self.assertEqual(res["garmin_health"]["recovery"]["avg_hrv"], 58)
            self.assertEqual(res["garmin_health"]["daily_steps"]["avg_steps"], 9500)


if __name__ == "__main__":
    unittest.main()
