"""Garmin（健康）＋ Strava（運動）MCP 伺服器與儀錶板模組單元測試套件。"""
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
                self.assertEqual(slim["export_original_url"], f"https://www.strava.com/activities/{slim['activity_id']}/export_original")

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


class DashboardCompletenessAndServeTests(unittest.TestCase):
    def test_completeness_audit_and_http_status(self):
        import json
        import sys
        import threading
        from http.server import ThreadingHTTPServer
        import requests

        dash_dir = Path(__file__).resolve().parents[1] / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import completeness
        import serve

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Seed fake Garmin sleep + 1 error chunk
            config.write_json(
                root / "garmin" / "raw" / "sleep_summaries" / "2026-12-10_2026-12-14.json",
                [{"calendarDate": "2026-12-13", "sleepTimeSeconds": 25200}],
            )
            config.write_json(
                root / "garmin" / "raw" / "daily_summaries" / "2026-12-10_2026-12-14.json",
                {"data": [{"calendarDate": "2026-12-13", "calories": {"burnedResting": 1900, "burnedActive": 520, "burnedTotal": 2420}}]},
            )
            config.write_json(
                root / "garmin" / "raw" / "activities" / "activities_index.json",
                {
                    "full_history_synced": True,
                    "activities": {
                        "9001": {
                            "activityId": "9001",
                            "startTimeLocal": "2026-12-13 08:00:00",
                            "activityTrainingLoad": 145.5,
                            "aerobicTrainingEffect": 3.8,
                            "anaerobicTrainingEffect": 0.7,
                            "trainingEffectLabel": "LACTATE_THRESHOLD",
                        }
                    },
                },
            )
            config.write_json(
                root / "garmin" / "raw" / "hrv_summaries" / "2026-12-10_2026-12-14.json",
                {"error": "HTTP 429"},
            )
            # Seed fake Strava index + 1 detail
            config.write_json(
                root / "strava" / "activities_index.json",
                {
                    "activities": {
                        "1": {"id": 1, "name": "R1", "sport_type": "Ride", "distance": 20000, "moving_time": 3600, "start_date_local": "2026-12-13T08:00:00Z"},
                        "2": {"id": 2, "name": "R2", "sport_type": "VirtualRide", "distance": 15000, "moving_time": 2400, "start_date_local": "2026-12-12T08:00:00Z"},
                    },
                    "full_history_synced": True,
                    "last_synced_at": 1700000000.0,
                },
            )
            config.write_json(
                root / "strava" / "activities" / "1" / "detail.json",
                {
                    "id": 1,
                    "segment_efforts": [
                        {
                            "elapsed_time": 1200,
                            "start_date_local": "2026-12-13T08:10:00Z",
                            "average_heartrate": 162,
                            "segment": {"id": 888, "name": "Test Climb"},
                        }
                    ],
                },
            )
            config.write_json(
                root / "strava" / "starred_segments.json",
                {
                    "segments": [
                        {
                            "id": 888,
                            "name": "Test Climb",
                            "activity_type": "Ride",
                            "climb_category": 3,
                            "distance": 4000.0,
                            "average_grade": 6.0,
                            "elevation_low": 100.0,
                            "elevation_high": 340.0,
                            "total_elevation_gain": 265.0,
                            "athlete_pr_effort": {
                                "elapsed_time": 1200,
                                "activity_id": 1,
                                "start_date_local": "2026-12-13T08:10:00Z",
                            },
                        }
                    ]
                },
            )
            config.write_json(
                root / "strava" / "segments" / "888.json",
                {
                    "id": 888,
                    "name": "Test Climb",
                    "maximum_grade": 14.2,
                    "total_elevation_gain": 265.0,
                    "start_latlng": [25.0, 121.5],
                    "end_latlng": [25.03, 121.52],
                    "map": {"id": "s888", "polyline": "_p~iF~ps|U_ulLnnqC_mqNvxq`@"},
                    "xoms": {"kom": "15:20", "qom": "18:45"},
                },
            )
            config.write_json(
                root / "strava" / "segments" / "888_streams.json",
                {
                    "distance": {"data": [0.0, 2000.0, 4000.0]},
                    "altitude": {"data": [100.0, 210.0, 340.0]},
                    "latlng": {"data": [[25.0, 121.5], [25.015, 121.51], [25.03, 121.52]]},
                },
            )

            comp = completeness.compute_completeness(root, date(2026, 12, 14))
            self.assertEqual(comp["garmin"]["total_error_chunks"], 1)
            self.assertEqual(comp["strava"]["cached_activities"], 2)
            self.assertEqual(comp["strava"]["details_cached"], 1)
            self.assertEqual(comp["strava"]["details_missing"], 1)
            self.assertEqual(comp["strava"]["details_pct"], 50.0)

            import generate_dashboard

            g_agg = generate_dashboard.aggregate_garmin(root, date(2026, 12, 14))
            cal_day = g_agg["calendar_health"]["2026-12-13"]
            self.assertEqual(cal_day["cal_rest"], 1900)
            self.assertEqual(cal_day["cal_act"], 520)
            self.assertEqual(cal_day["cal_tot"], 2420)
            self.assertEqual(cal_day["epoc"], 145.5)
            self.assertEqual(cal_day["aero_te"], 3.8)
            self.assertEqual(g_agg["epoc_summary"]["load_7d"], 145.5)

            s_agg = generate_dashboard.aggregate_strava(root, date(2026, 12, 14))
            self.assertEqual(len(s_agg["starred_segments"]), 1)
            seg_agg = s_agg["starred_segments"][0]
            self.assertEqual(seg_agg["attempt_count"], 1)
            self.assertEqual(seg_agg["total_elevation_gain"], 265.0)
            self.assertEqual(seg_agg["max_grade"], 14.2)
            self.assertEqual(seg_agg["kom"], "15:20")
            self.assertEqual(seg_agg["polyline"], "_p~iF~ps|U_ulLnnqC_mqNvxq`@")
            self.assertEqual(seg_agg["start_latlng"], [25.0, 121.5])
            self.assertEqual(seg_agg["elev_profile"], [[0.0, 100.0, 25.0, 121.5], [2.0, 210.0, 25.015, 121.51], [4.0, 340.0, 25.03, 121.52]])
            self.assertEqual(seg_agg["vam_best"], 720)  # 240m / (1200s/3600) = 720 m/h

            html_path = root / "index.html"
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), serve.make_handler(root, html_path))
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            try:
                r_page = requests.get(f"http://127.0.0.1:{port}/", timeout=5)
                self.assertEqual(r_page.status_code, 200)
                self.assertIn("資料完整度", r_page.text)
                self.assertIn('<nav class="bottom-nav"', r_page.text)
                self.assertIn('class="bottom-nav-item active" data-nav="calendar"', r_page.text)

                for route, expected_ct in [
                    ("/sport.html", "text/html"),
                    ("/health.html", "text/html"),
                    ("/sync.html", "text/html"),
                    ("/assets/styles.css", "text/css"),
                    ("/assets/app.js", "application/javascript"),
                    ("/assets/js/core.js", "application/javascript"),
                    ("/assets/js/page-sport.js", "application/javascript"),
                    ("/assets/data.js", "application/javascript"),
                    ("/icons/sun.svg", "image/svg+xml"),
                    ("/icons/sliders.svg", "image/svg+xml"),
                    ("/icons/rotate-ccw.svg", "image/svg+xml"),
                ]:
                    resp = requests.get(f"http://127.0.0.1:{port}{route}", timeout=5)
                    self.assertEqual(resp.status_code, 200, route)
                    self.assertIn(expected_ct, resp.headers.get("Content-Type", ""), route)

                r_status = requests.get(f"http://127.0.0.1:{port}/api/status", timeout=5)
                self.assertEqual(r_status.status_code, 200)
                j = r_status.json()
                self.assertTrue(j["server_mode"])
                self.assertEqual(j["completeness"]["strava"]["details_missing"], 1)
                self.assertIn("auto_sync", j)

                # Starred segment management API: create group + alias + target, then reset alias & delete group
                r_prefs_get = requests.get(f"http://127.0.0.1:{port}/api/starred-prefs", timeout=5)
                self.assertEqual(r_prefs_get.status_code, 200)
                self.assertEqual(r_prefs_get.json()["prefs"], {"version": 1, "groups": [], "segments": {}})

                r_prefs_post = requests.post(
                    f"http://127.0.0.1:{port}/api/starred-prefs",
                    json={
                        "prefs": {
                            "groups": [{"id": "g_climb", "name": "核心爬坡", "color": "#fc5200", "order": 0}],
                            "segments": {
                                "888": {
                                    "custom_name": "自訂測試坡",
                                    "group_id": "g_climb",
                                    "pinned": True,
                                    "hidden": False,
                                    "target_seconds": 1140,
                                    "note": "控制前半呼吸",
                                },
                                "999": {"group_id": "missing_grp"},
                            },
                        }
                    },
                    timeout=5,
                )
                self.assertEqual(r_prefs_post.status_code, 200)
                p_saved = r_prefs_post.json()["prefs"]
                self.assertEqual(len(p_saved["groups"]), 1)
                self.assertEqual(p_saved["segments"]["888"]["custom_name"], "自訂測試坡")
                self.assertEqual(p_saved["segments"]["888"]["target_seconds"], 1140)
                self.assertNotIn("999", p_saved["segments"])
                self.assertEqual(
                    r_prefs_post.json()["payload"]["strava"]["starred_prefs"]["segments"]["888"]["group_id"],
                    "g_climb",
                )

                # Delete group + clear custom_name -> group_id pruned, empty overrides dropped
                r_prefs_reset = requests.post(
                    f"http://127.0.0.1:{port}/api/starred-prefs",
                    json={"prefs": {"groups": [], "segments": {"888": {"custom_name": "", "group_id": "g_climb"}}}},
                    timeout=5,
                )
                self.assertEqual(r_prefs_reset.status_code, 200)
                self.assertEqual(r_prefs_reset.json()["prefs"], {"version": 1, "groups": [], "segments": {}})
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_auto_backfill_manager_completes_missing_details(self):
        import sys
        import time

        dash_dir = Path(__file__).resolve().parents[1] / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import auto_sync

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            config.write_json(
                root / "strava" / "activities_index.json",
                {
                    "activities": {
                        "1": {"id": 1, "name": "R1", "sport_type": "Ride", "distance": 20000, "moving_time": 3600, "start_date_local": "2026-12-13T08:00:00Z"},
                        "2": {"id": 2, "name": "R2", "sport_type": "Ride", "distance": 15000, "moving_time": 2400, "start_date_local": "2026-12-12T08:00:00Z"},
                    },
                    "full_history_synced": True,
                    "last_synced_at": time.time(),
                },
            )
            config.write_json(
                root / "strava" / "activities" / "1" / "detail.json",
                {
                    "id": 1,
                    "segment_efforts": [
                        {
                            "elapsed_time": 1200,
                            "start_date_local": "2026-12-13T08:10:00Z",
                            "average_heartrate": 162,
                            "segment": {"id": 888, "name": "Test Climb"},
                        }
                    ],
                },
            )
            config.write_json(
                root / "strava" / "starred_segments.json",
                {
                    "segments": [
                        {
                            "id": 888,
                            "name": "Test Climb",
                            "activity_type": "Ride",
                            "climb_category": 3,
                            "distance": 4000.0,
                            "average_grade": 6.0,
                            "elevation_low": 100.0,
                            "elevation_high": 340.0,
                            "total_elevation_gain": 265.0,
                            "athlete_pr_effort": {
                                "elapsed_time": 1200,
                                "activity_id": 1,
                                "start_date_local": "2026-12-13T08:10:00Z",
                            },
                        }
                    ]
                },
            )
            config.write_json(
                root / "strava" / "segments" / "888.json",
                {
                    "id": 888,
                    "name": "Test Climb",
                    "maximum_grade": 14.2,
                    "total_elevation_gain": 265.0,
                    "start_latlng": [25.0, 121.5],
                    "end_latlng": [25.03, 121.52],
                    "map": {"id": "s888", "polyline": "_p~iF~ps|U_ulLnnqC_mqNvxq`@"},
                    "xoms": {"kom": "15:20", "qom": "18:45"},
                },
            )
            config.write_json(
                root / "strava" / "segments" / "888_streams.json",
                {
                    "distance": {"data": [0.0, 2000.0, 4000.0]},
                    "altitude": {"data": [100.0, 210.0, 340.0]},
                    "latlng": {"data": [[25.0, 121.5], [25.015, 121.51], [25.03, 121.52]]},
                },
            )

            rebuilt = []

            def fake_get_detail(self_sc, aid, force_refresh=False):
                config.write_json(self_sc.data_dir / "activities" / str(aid) / "detail.json", {"id": int(aid)})
                return {"id": int(aid)}, False

            with (
                patch.object(strava_client.StravaClient, "sync_activity_index", return_value=([], {"api_calls": 0})),
                patch.object(strava_client.StravaClient, "get_activity_detail", fake_get_detail),
            ):
                mgr = auto_sync.AutoBackfillManager(
                    data_dir=root,
                    on_rebuild=lambda: rebuilt.append(1),
                )
                self.assertTrue(mgr.start())
                for _ in range(40):
                    if mgr.status()["state"] == "completed":
                        break
                    time.sleep(0.1)
                st = mgr.status()
                self.assertEqual(st["state"], "completed")
                self.assertEqual(st["fetched_this_session"], 1)
                self.assertGreaterEqual(len(rebuilt), 1)
                self.assertTrue((root / "strava" / "activities" / "2" / "detail.json").is_file())

    def test_smart_sync_immediate_vs_auto_scheduled(self):
        import sys
        import threading
        import time

        dash_dir = Path(__file__).resolve().parents[1] / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import auto_sync

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            acts = {
                str(i): {
                    "id": i,
                    "name": f"R{i}",
                    "sport_type": "Ride",
                    "distance": 10000,
                    "moving_time": 1800,
                    "start_date_local": f"2026-12-0{i}T08:00:00Z",
                }
                for i in range(1, 5)
            }
            config.write_json(
                root / "strava" / "activities_index.json",
                {"activities": acts, "full_history_synced": True, "last_synced_at": time.time()},
            )
            # 3 missing details, batch_cap=2 -> exceeds safe_now (2) -> auto-starts scheduler
            config.write_json(
                root / "strava" / "activities" / "1" / "detail.json",
                {
                    "id": 1,
                    "segment_efforts": [
                        {
                            "elapsed_time": 1200,
                            "start_date_local": "2026-12-13T08:10:00Z",
                            "average_heartrate": 162,
                            "segment": {"id": 888, "name": "Test Climb"},
                        }
                    ],
                },
            )
            config.write_json(
                root / "strava" / "starred_segments.json",
                {
                    "segments": [
                        {
                            "id": 888,
                            "name": "Test Climb",
                            "activity_type": "Ride",
                            "climb_category": 3,
                            "distance": 4000.0,
                            "average_grade": 6.0,
                            "elevation_low": 100.0,
                            "elevation_high": 340.0,
                            "total_elevation_gain": 265.0,
                            "athlete_pr_effort": {
                                "elapsed_time": 1200,
                                "activity_id": 1,
                                "start_date_local": "2026-12-13T08:10:00Z",
                            },
                        }
                    ]
                },
            )
            config.write_json(
                root / "strava" / "segments" / "888.json",
                {
                    "id": 888,
                    "name": "Test Climb",
                    "maximum_grade": 14.2,
                    "total_elevation_gain": 265.0,
                    "start_latlng": [25.0, 121.5],
                    "end_latlng": [25.03, 121.52],
                    "map": {"id": "s888", "polyline": "_p~iF~ps|U_ulLnnqC_mqNvxq`@"},
                    "xoms": {"kom": "15:20", "qom": "18:45"},
                },
            )
            config.write_json(
                root / "strava" / "segments" / "888_streams.json",
                {
                    "distance": {"data": [0.0, 2000.0, 4000.0]},
                    "altitude": {"data": [100.0, 210.0, 340.0]},
                    "latlng": {"data": [[25.0, 121.5], [25.015, 121.51], [25.03, 121.52]]},
                },
            )

            def fake_get_detail(self_sc, aid, force_refresh=False):
                config.write_json(self_sc.data_dir / "activities" / str(aid) / "detail.json", {"id": int(aid)})
                return {"id": int(aid)}, False

            lock = threading.Lock()
            mgr = auto_sync.AutoBackfillManager(data_dir=root, sync_lock=lock, batch_cap=2)
            with (
                patch.object(strava_client.StravaClient, "sync_activity_index", return_value=(list(acts.values()), {"api_calls": 0})),
                patch.object(strava_client.StravaClient, "sync_starred_segments", return_value=([], {"api_calls": 0})),
                patch.object(strava_client.StravaClient, "get_activity_detail", fake_get_detail),
            ):
                res = auto_sync.smart_sync(
                    data_dir=root,
                    mgr=mgr,
                    sync_lock=lock,
                    on_repair_garmin=lambda: {"repaired_chunks": 0},
                    on_rebuild=lambda: None,
                )
                self.assertEqual(res["mode"], "scheduled")
                for _ in range(40):
                    if mgr.status()["state"] == "completed":
                        break
                    time.sleep(0.1)
                self.assertEqual(mgr.status()["state"], "completed")

                # Re-running smart_sync when 0 missing finishes immediately with mode='done'
                res2 = auto_sync.smart_sync(
                    data_dir=root,
                    mgr=mgr,
                    sync_lock=lock,
                    on_repair_garmin=lambda: {"repaired_chunks": 0},
                    on_rebuild=lambda: None,
                )
                self.assertEqual(res2["mode"], "done")
                self.assertEqual(res2["fetched"], 0)

    def test_qr_terminal_encode_and_render(self):
        import sys

        dash_dir = Path(__file__).resolve().parents[1] / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import qr_terminal

        url = "http://192.168.0.178:8765/"
        mat = qr_terminal.encode_qr_matrix(url)
        n = len(mat)
        self.assertEqual(n, 25)  # Version 2 (25x25) for 26-byte URL
        # Verify top-left finder outer ring (7x7) and dark module
        for i in range(7):
            self.assertEqual(mat[0][i], 1)
            self.assertEqual(mat[6][i], 1)
            self.assertEqual(mat[i][0], 1)
            self.assertEqual(mat[i][6], 1)
        self.assertEqual(mat[n - 8][8], 1)

        rendered = qr_terminal.render_qr_terminal(url)
        lines = rendered.splitlines()
        self.assertEqual(len(lines), 15)  # (25 + 4) / 2 rounded up
        self.assertTrue(all(len(line) == 29 for line in lines))
        self.assertIn("█", rendered)

        rendered_ascii = qr_terminal.render_qr_terminal(url, ascii_only=True)
        self.assertEqual(len(rendered_ascii.splitlines()), 29)
        self.assertIn("##", rendered_ascii)


class SyncEfficiencyTests(unittest.TestCase):
    def test_garmin_freshness_ttl_skips_recent_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            raw_dir = tmp_path / "garmin" / "raw"
            today_iso = date.today().isoformat()
            config.write_json(
                raw_dir / "daily_summaries" / "recent.json",
                {
                    "data": [
                        {
                            "calendarDate": today_iso,
                            "heartRate": {"restingValue": 52},
                        }
                    ]
                },
            )
            hr_file = raw_dir / "daily_heart_rate" / f"{today_iso}.json"
            config.write_json(hr_file, {"heartRateValues": [[1, 60]]})
            self.assertTrue(garmin_client._is_fresh_json(hr_file, 600.0))
            self.assertFalse(garmin_client._is_fresh_json(hr_file, 0.0))

            empty_list_file = tmp_path / "garmin" / "raw" / "sleep_summaries" / "2023-01-01_2023-01-28.json"
            config.write_json(empty_list_file, [])
            self.assertTrue(garmin_client._is_fresh_json(empty_list_file, float("inf")))

            err_file = raw_dir / "daily_heart_rate" / "1999-01-01.json"
            config.write_json(err_file, {"error": "timeout"})
            self.assertFalse(garmin_client._is_fresh_json(err_file, 600.0))

            mock_client = MagicMock()
            mock_client.get_daily_heart_rate.return_value = {"heartRateValues": [[1, 62]]}
            with patch.object(garmin_client, "get_garmin_client", return_value=mock_client):
                res_cached = garmin_client.sync_garmin_daily_details(
                    raw_dir,
                    pause=0.0,
                    recent_ttl=900.0,
                )
                self.assertEqual(res_cached["fetched"], 0)
                self.assertEqual(res_cached["skipped"], 1)
                mock_client.get_daily_heart_rate.assert_not_called()

                res_force = garmin_client.sync_garmin_daily_details(
                    raw_dir,
                    pause=0.0,
                    recent_ttl=0.0,
                )
                self.assertEqual(res_force["fetched"], 1)
                mock_client.get_daily_heart_rate.assert_called_once()

    def test_smart_sync_skips_rebuild_when_nothing_changed(self):
        import sys
        import threading

        dash_dir = Path(__file__).resolve().parents[1] / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import auto_sync

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            config.write_json(
                data_dir / "strava" / "activities_index.json",
                {
                    "full_history_synced": True,
                    "activities": {
                        "999": {
                            "id": 999,
                            "name": "Morning Ride",
                            "distance": 10000.0,
                            "moving_time": 1800,
                            "total_elevation_gain": 120.0,
                            "start_date_local": "2026-12-18T07:00:00Z",
                        }
                    },
                },
            )
            config.write_json(data_dir / "strava" / "activities" / "999" / "detail.json", {"id": 999})
            config.write_json(data_dir / "strava" / "starred_segments.json", {"last_synced_at": 9999999999.0, "segments": []})

            rebuilds = []
            mgr = auto_sync.AutoBackfillManager(
                data_dir=data_dir,
                on_rebuild=lambda: rebuilds.append(1),
                on_repair_garmin=lambda: {"repaired_chunks": 0, "recent_sync": {"health_chunks_fetched": 0}},
                sync_lock=threading.Lock(),
            )

            with patch.object(
                strava_client.StravaClient,
                "sync_activity_index",
                return_value=([{"id": 999}], {"api_calls": 1, "new_activities": 0, "changed_activities": 0}),
            ), patch.object(
                strava_client.StravaClient,
                "sync_starred_segments",
                return_value=([], {"from_cache": True, "api_calls": 0}),
            ) as mock_seg:
                res = auto_sync.smart_sync(
                    data_dir=data_dir,
                    mgr=mgr,
                    sync_lock=threading.Lock(),
                    on_repair_garmin=lambda: {"repaired_chunks": 0, "recent_sync": {"health_chunks_fetched": 0}},
                    on_rebuild=lambda: rebuilds.append(1),
                )
                self.assertEqual(res["mode"], "done")
                self.assertFalse(res["rebuilt"])
                self.assertEqual(len(rebuilds), 0)
                mock_seg.assert_called_once()
                self.assertFalse(mock_seg.call_args.kwargs["force_refresh"])

            with patch.object(
                strava_client.StravaClient,
                "sync_activity_index",
                return_value=([{"id": 999}], {"api_calls": 1, "new_activities": 1, "changed_activities": 0}),
            ), patch.object(
                strava_client.StravaClient,
                "sync_starred_segments",
                return_value=([], {"from_cache": False, "api_calls": 1}),
            ) as mock_seg2:
                res2 = auto_sync.smart_sync(
                    data_dir=data_dir,
                    mgr=mgr,
                    sync_lock=threading.Lock(),
                    on_repair_garmin=lambda: {"repaired_chunks": 0, "recent_sync": {"health_chunks_fetched": 0}},
                    on_rebuild=lambda: rebuilds.append(1),
                )
                self.assertTrue(res2["rebuilt"])
                self.assertEqual(len(rebuilds), 1)
                self.assertTrue(mock_seg2.call_args.kwargs["force_refresh"])

    def test_generate_dashboard_bundle_returns_payload(self):
        import sys

        dash_dir = Path(__file__).resolve().parents[1] / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import generate_dashboard

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data_dir = tmp_path / "data"
            data_dir.mkdir(parents=True, exist_ok=True)
            out_html = tmp_path / "dash" / "index.html"
            target, payload = generate_dashboard.generate_dashboard_bundle(
                output_path=out_html,
                data_dir=data_dir,
            )
            self.assertEqual(target, out_html)
            self.assertTrue(out_html.is_file())
            self.assertTrue((out_html.parent / "assets" / "data.js").is_file())
            self.assertIn("completeness", payload)


class VercelCloudTests(unittest.TestCase):
    def test_blob_store_pack_unpack_and_etag_cache(self):
        import io
        import sys
        import tarfile
        from types import SimpleNamespace

        dash_dir = Path(__file__).resolve().parents[1] / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import blob_store

        class FakeBlobNotFound(Exception):
            pass

        class FakeBlobSdk:
            def __init__(self):
                self.items = {}
                self.etags = {}
                self.get_calls = 0

            def put_blob(self, pathname, body, *, access, allow_overwrite=False, **_kw):
                assert access == "private"
                assert allow_overwrite is True
                self.items[pathname] = bytes(body)
                self.etags[pathname] = f"etag-{len(body)}-{len(self.etags) + 1}"
                return SimpleNamespace(pathname=pathname)

            def head_blob(self, pathname):
                if pathname not in self.items:
                    raise FakeBlobNotFound("404 not found")
                return SimpleNamespace(etag=self.etags[pathname], size=len(self.items[pathname]))

            def get_blob(self, pathname, *, access):
                assert access == "private"
                if pathname not in self.items:
                    raise FakeBlobNotFound("404 not found")
                self.get_calls += 1
                return SimpleNamespace(body=self.items[pathname], metadata=None)

        sdk = FakeBlobSdk()
        store = blob_store.BlobStateStore(blob_sync=sdk)

        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            dst = Path(tmp) / "dst"
            config.write_json(src / "strava" / "activities_index.json", {"activities": {"1": {"id": 1}}})
            config.write_json(src / "garmin" / "raw" / "daily_sleep" / "2026-12-20.json", {"ok": True})

            etag = store.save_archive(src)
            self.assertIsNotNone(etag)
            self.assertTrue(store.hydrate_data_dir(dst))
            self.assertEqual(sdk.get_calls, 1)
            self.assertTrue((dst / "strava" / "activities_index.json").is_file())
            self.assertTrue((dst / "garmin" / "raw" / "daily_sleep" / "2026-12-20.json").is_file())

            # Second hydrate with matching ETag skips download
            self.assertFalse(store.hydrate_data_dir(dst))
            self.assertEqual(sdk.get_calls, 1)

            # Payload & meta roundtrip
            store.save_payload({"generated_at": "2026-12-21", "strava": {}, "garmin": {}, "completeness": {}})
            store.save_meta({"garmin_history_seeded": True})
            self.assertEqual(store.get_payload()["generated_at"], "2026-12-21")
            self.assertTrue(store.get_meta()["garmin_history_seeded"])

            # Verify unpack rejects path traversal
            evil_buf = io.BytesIO()
            with tarfile.open(fileobj=evil_buf, mode="w:gz") as tf:
                info = tarfile.TarInfo("../escape.txt")
                data = b"nope"
                info.size = len(data)
                tf.addfile(info, io.BytesIO(data))
            blob_store.unpack_archive(evil_buf.getvalue(), dst / "safe_extract")
            self.assertFalse((dst / "escape.txt").exists())

    def test_cloud_fastapi_auth_routes_and_cron_sync(self):
        import sys
        from fastapi.testclient import TestClient

        root_dir = Path(__file__).resolve().parents[1]
        if str(root_dir) not in sys.path:
            sys.path.insert(0, str(root_dir))
        import app as cloud_app

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            env_vars = {
                "FITNESS_DATA_DIR": str(data_dir),
                "DASHBOARD_PASSCODE": "ride-fast-2026",
                "CRON_SECRET": "super-secret-cron-token-1234",
                "GOOGLE_MAPS_API_KEY": "test-maps-key-xyz",
            }
            cloud_app._LOCAL_PAYLOAD_CACHE["data"] = None
            cloud_app._LOCAL_META.clear()

            with patch.dict(os.environ, env_vars, clear=False), patch.object(
                cloud_app, "blob_configured", return_value=False
            ), patch.object(cloud_app, "github_storage_configured", return_value=False):
                client = TestClient(cloud_app.app)

                # Static styles and manifest are public; dashboard & data.js require auth
                self.assertEqual(client.get("/assets/styles.css").status_code, 200)
                self.assertEqual(client.get("/manifest.webmanifest").status_code, 200)

                r_unauth_html = client.get("/", follow_redirects=False)
                self.assertEqual(r_unauth_html.status_code, 302)
                self.assertIn("/login", r_unauth_html.headers["location"])

                self.assertEqual(client.get("/assets/data.js").status_code, 401)
                self.assertEqual(client.get("/api/status").status_code, 401)

                # Wrong passcode fails
                r_bad = client.post("/login", data={"passcode": "wrong", "next": "/index.html"}, follow_redirects=False)
                self.assertEqual(r_bad.status_code, 401)

                # Correct passcode sets cookie & unlocks everything
                r_ok = client.post("/login", data={"passcode": "ride-fast-2026", "next": "/sport.html"}, follow_redirects=False)
                self.assertEqual(r_ok.status_code, 303)
                self.assertEqual(r_ok.headers["location"], "/sport.html")

                r_page = client.get("/index.html")
                self.assertEqual(r_page.status_code, 200)
                self.assertIn("manifest.webmanifest", r_page.text)

                r_datajs = client.get("/assets/data.js")
                self.assertEqual(r_datajs.status_code, 200)
                self.assertIn("test-maps-key-xyz", r_datajs.text)
                etag = r_datajs.headers.get("etag")
                self.assertTrue(etag)
                r_datajs_304 = client.get("/assets/data.js", headers={"If-None-Match": etag})
                self.assertEqual(r_datajs_304.status_code, 304)

                r_sport = client.get("/sport.html")
                self.assertEqual(r_sport.status_code, 200)
                self.assertNotIn("unpkg.com/leaflet", r_sport.text)

                r_status = client.get("/api/status")
                self.assertEqual(r_status.status_code, 200)
                self.assertTrue(r_status.json()["cloud_mode"])

                # Cron requires Bearer CRON_SECRET
                self.assertEqual(client.get("/api/cron/sync").status_code, 401)
                with patch.object(
                    cloud_app,
                    "_run_cloud_sync_step",
                    return_value={"ok": True, "mode": "done", "message": "synced"},
                ) as mock_cron_sync:
                    r_cron = client.get(
                        "/api/cron/sync",
                        headers={"Authorization": "Bearer super-secret-cron-token-1234"},
                    )
                    self.assertEqual(r_cron.status_code, 200)
                    self.assertTrue(r_cron.json()["ok"])
                    mock_cron_sync.assert_called_once_with(reason="schedule")

    def test_garmin_client_uses_writable_token_cache_in_cloud(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            garmin_client._client = None
            mock_auth_inst = MagicMock()
            mock_auth_inst.obtain_token.return_value = MagicMock(access_token="tok")
            with patch.dict(
                os.environ,
                {"GARMIN_PERSONAL_API_KEY": "k123", "FITNESS_DATA_DIR": str(data_dir), "VERCEL": "1"},
                clear=False,
            ), patch.object(
                garmin_client, "PersonalApiAuthenticator", return_value=mock_auth_inst
            ) as mock_auth_cls, patch.object(garmin_client, "GarminPersonalApiClient"):
                garmin_client.get_garmin_client()
                kwargs = mock_auth_cls.call_args.kwargs
                self.assertEqual(kwargs["bearer_token_cache_file"], data_dir / "garmin" / ".token_cache.json")
            garmin_client._client = None

    def test_geocoder_resolves_township_skips_virtual_and_caches(self):
        from garmin_personal_mcp import geocoder

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            acts = [
                {
                    "id": 101,
                    "name": "華城夜騎",
                    "type": "Ride",
                    "sport_type": "Ride",
                    "trainer": False,
                    "start_latlng": [24.9593, 121.509874],
                },
                {
                    "id": 102,
                    "name": "順澤宮-台北",
                    "type": "Ride",
                    "sport_type": "Ride",
                    "trainer": False,
                    "start_latlng": [24.080793, 120.538412],
                },
                {
                    "id": 103,
                    "name": "Zwift - Watopia",
                    "type": "VirtualRide",
                    "sport_type": "VirtualRide",
                    "trainer": False,
                    "start_latlng": [-11.71196, 166.979223],
                },
                {
                    "id": 104,
                    "name": "室內訓練台",
                    "type": "Ride",
                    "sport_type": "Ride",
                    "trainer": True,
                    "start_latlng": [24.9593, 121.509874],
                },
                {
                    "id": 105,
                    "name": "傍晚跑步",
                    "type": "Run",
                    "sport_type": "Run",
                    "trainer": True,
                    "start_latlng": [],
                },
                {
                    "id": 106,
                    "name": "晚間重訓",
                    "type": "WeightTraining",
                    "sport_type": "WeightTraining",
                    "trainer": True,
                    "start_latlng": [],
                },
                {
                    "id": 107,
                    "name": "核心訓練",
                    "type": "Workout",
                    "sport_type": "Workout",
                    "trainer": False,
                    "start_latlng": [],
                },
            ]

            def fake_reverse(lat, lng, timeout=3.5):
                if abs(lat - 24.9593) < 0.01:
                    return geocoder.extract_location_label({
                        "principalSubdivision": "新北市",
                        "city": "新北市",
                        "locality": "新店區",
                    })
                return geocoder.extract_location_label({
                    "principalSubdivision": "彰化縣",
                    "city": "彰化市",
                    "locality": "彰化市",
                })

            with patch.object(geocoder, "reverse_geocode_coords", side_effect=fake_reverse) as mock_rev:
                loc_map = geocoder.resolve_activity_locations(acts, data_dir, allow_fetch=True)
                self.assertEqual(mock_rev.call_count, 2)
            self.assertEqual(loc_map.get("101"), "新北市．新店區")
            self.assertEqual(loc_map.get("102"), "彰化縣．彰化市")
            self.assertEqual(loc_map.get("103"), "訓練台")
            self.assertEqual(loc_map.get("104"), "訓練台")
            self.assertEqual(loc_map.get("105"), "跑步機")
            self.assertEqual(loc_map.get("106"), "重訓器材")
            self.assertEqual(loc_map.get("107"), "運動器材")

            # Second pass hits persisted geo_cache.json with zero HTTP requests
            cache_file = data_dir / "strava" / "geo_cache.json"
            self.assertTrue(cache_file.is_file())
            with patch.object(geocoder, "reverse_geocode_coords", side_effect=AssertionError("should use cache")):
                cached_map = geocoder.resolve_activity_locations(acts, data_dir, allow_fetch=True)
            self.assertEqual(cached_map, loc_map)

    def test_cloud_payload_auto_upgrades_stale_blob_without_geo(self):
        import json
        import sys
        from garmin_personal_mcp import geocoder

        root_dir = Path(__file__).resolve().parents[1]
        if str(root_dir) not in sys.path:
            sys.path.insert(0, str(root_dir))
        import app as cloud_app

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            strava_dir = data_dir / "strava"
            strava_dir.mkdir(parents=True, exist_ok=True)
            (strava_dir / "activities_index.json").write_text(
                json.dumps({
                    "activities": {
                        "21366189414": {
                            "id": 21366189414,
                            "name": "華城夜騎",
                            "type": "Ride",
                            "sport_type": "Ride",
                            "trainer": False,
                            "start_date": "2026-12-16T11:56:27Z",
                            "start_date_local": "2026-12-16T19:56:27Z",
                            "distance": 21910.0,
                            "moving_time": 3792,
                            "elapsed_time": 3900,
                            "total_elevation_gain": 488.0,
                            "start_latlng": [24.9593, 121.509874],
                        }
                    }
                }, ensure_ascii=False),
                encoding="utf-8",
            )

            stale_payload = {
                "strava": {"total_activities": 1, "calendar_by_date": {"2026-12-16": [{"activity_id": "21366189414", "name": "華城夜騎"}]}},
                "garmin": {},
                "completeness": {},
            }
            saved = {}
            fake_store = MagicMock()
            fake_store._head_etag.side_effect = ["etag-old", "etag-new"]
            fake_store.get_payload.return_value = stale_payload
            fake_store.save_archive.side_effect = lambda d: saved.setdefault("archived", str(d))
            fake_store.save_payload.side_effect = lambda p: saved.setdefault("payload", p)

            with cloud_app._WARM_LOCK:
                cloud_app._WARM_CACHE.update({
                    "etag": None,
                    "payload": None,
                    "data_js_bytes": None,
                    "data_js_etag": None,
                    "meta": None,
                    "checked_at": 0.0,
                })

            with patch.object(cloud_app, "blob_configured", return_value=True), patch.object(
                geocoder, "reverse_geocode_coords", return_value="新北市．新店區"
            ):
                out = cloud_app._load_or_init_payload(data_dir, fake_store)

            self.assertEqual(out["strava"].get("geo_enriched"), 2)
            self.assertEqual(out["strava"]["calendar_by_date"]["2026-12-16"][0].get("location"), "新北市．新店區")
            self.assertIn("payload", saved)
            self.assertEqual(cloud_app._WARM_CACHE["etag"], "etag-new")

    def test_omron_csv_import_dedup_and_garmin_aggregation(self):
        import sys
        from datetime import date

        dash_dir = Path(__file__).resolve().parents[1] / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import agg_garmin
        import omron_body

        sample_csv = (
            '\ufeff"測量日期","時區","體重(kg)","體脂肪(%)","體脂肪量(kg)","內臟脂肪程度","基礎代謝(kcal)","骨骼肌(%)","骨骼肌重量(kg)","BMI","身體年齡(歲)","型號"\n'
            '"2026/12/14 06:52","Asia/Taipei","70.60","21.4","15.1","6","1626","33.5","23.7","21.8","38","HBF-222T"\n'
            '"2026/12/17 06:51","Asia/Taipei","72.10","21.9","15.8","7","1651","33.8","24.4","22.3","39","HBF-222T"\n'
            '"bad-row","Asia/Taipei","0","","","7","1651","","","","","HBF-222T"\n'
        )
        parsed = omron_body.parse_omron_csv(sample_csv)
        self.assertEqual(len(parsed), 2)
        self.assertEqual(parsed[0]["measured_at"], "2026-12-14 06:52")
        self.assertEqual(parsed[1]["skeletal_muscle_kg"], 24.4)

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            first = omron_body.merge_omron_records(data_dir, parsed)
            self.assertEqual((first["added"], first["updated"], first["total"]), (2, 0, 2))
            second = omron_body.merge_omron_records(data_dir, parsed)
            self.assertEqual((second["added"], second["updated"], second["total"]), (0, 0, 2))

            garmin_agg = agg_garmin.aggregate_garmin(data_dir, date(2026, 12, 25))
            self.assertEqual(garmin_agg["body_comp"]["source"], "omron")
            self.assertEqual(garmin_agg["body_comp"]["count"], 2)
            self.assertEqual(garmin_agg["weight"][-1]["kg"], 72.1)
            ch = garmin_agg["calendar_health"]["2026-12-17"]
            self.assertEqual(ch["wt"], 72.1)
            self.assertEqual(ch["fat"], 21.9)
            self.assertEqual(ch["vfat"], 7)
            self.assertEqual(ch["bmr"], 1651)
            self.assertEqual(ch["mus_p"], 33.8)
            self.assertEqual(ch["mus_k"], 24.4)
            self.assertEqual(ch["bage"], 39)

    def test_cloud_import_omron_route_persists_blob(self):
        import os
        import sys
        from fastapi.testclient import TestClient

        root_dir = Path(__file__).resolve().parents[1]
        if str(root_dir) not in sys.path:
            sys.path.insert(0, str(root_dir))
        import app as cloud_app

        sample_csv = (
            '"測量日期","時區","體重(kg)","體脂肪(%)","體脂肪量(kg)","內臟脂肪程度","基礎代謝(kcal)","骨骼肌(%)","骨骼肌重量(kg)","BMI","身體年齡(歲)","型號"\n'
            '"2026/12/17 06:51","Asia/Taipei","72.10","21.9","15.8","7","1651","33.8","24.4","22.3","39","HBF-222T"\n'
        )
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            fake_store = MagicMock()
            fake_store.hydrate_data_dir.return_value = False
            fake_store.read_meta.return_value = {}
            fake_store.get_payload.return_value = None
            saved_flags = []
            fake_store.save_archive.side_effect = lambda d: saved_flags.append("archive") or "etag1"
            fake_store.save_payload.side_effect = lambda p: saved_flags.append("payload") or "etag2"
            with patch.dict(os.environ, {"DASHBOARD_PASSCODE": "pw123", "BLOB_READ_WRITE_TOKEN": "tok"}), patch.object(
                cloud_app, "get_store", return_value=fake_store
            ), patch.object(cloud_app, "cloud_data_dir", return_value=data_dir):
                client = TestClient(cloud_app.app)
                client.post("/login", data={"passcode": "pw123", "next": "/health.html"})
                r = client.post("/api/body/import-omron", json={"csv_text": sample_csv})
                self.assertEqual(r.status_code, 200)
                body = r.json()
                self.assertTrue(body["ok"])
                self.assertEqual(body["added"], 1)
                self.assertEqual(body["payload"]["garmin"]["body_comp"]["count"], 1)
                self.assertIn("archive", saved_flags)
                self.assertIn("payload", saved_flags)

                r2 = client.post("/api/body/target-weight", json={"target_weight_kg": 68.5})
                self.assertEqual(r2.status_code, 200)
                b2 = r2.json()
                self.assertEqual(b2["target_weight_kg"], 68.5)
                self.assertEqual(b2["payload"]["garmin"]["body_comp"]["target_weight_kg"], 68.5)

                # Re-importing CSV preserves previously saved target weight setting
                r3 = client.post("/api/body/import-omron", json={"csv_text": sample_csv})
                self.assertEqual(r3.status_code, 200)
                self.assertEqual(r3.json()["payload"]["garmin"]["body_comp"]["target_weight_kg"], 68.5)

    def test_cloud_blob_quota_403_degrades_gracefully(self):
        import os
        import sys
        from fastapi.testclient import TestClient

        root_dir = Path(__file__).resolve().parents[1]
        if str(root_dir) not in sys.path:
            sys.path.insert(0, str(root_dir))
        import app as cloud_app
        import cloud_sync

        class BlobAccessError(Exception):
            pass

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            fake_store = MagicMock()
            fake_store._head_etag.side_effect = BlobAccessError("Vercel Blob: Blob request failed with HTTP 403")
            fake_store.get_payload.side_effect = BlobAccessError("Vercel Blob: Blob request failed with HTTP 403")
            fake_store.get_meta.side_effect = BlobAccessError("Vercel Blob: Blob request failed with HTTP 403")
            fake_store.hydrate_data_dir.side_effect = BlobAccessError("Vercel Blob: Blob request failed with HTTP 403")

            with cloud_app._WARM_LOCK:
                cloud_app._WARM_CACHE.update({
                    "etag": None,
                    "payload": None,
                    "data_js_bytes": None,
                    "data_js_etag": None,
                    "meta": None,
                    "checked_at": 0.0,
                })

            with patch.dict(os.environ, {"DASHBOARD_PASSCODE": "pw123", "BLOB_READ_WRITE_TOKEN": "tok"}), patch.object(
                cloud_app, "get_store", return_value=fake_store
            ), patch.object(cloud_sync, "get_store", return_value=fake_store), patch.object(
                cloud_app, "cloud_data_dir", return_value=data_dir
            ), patch.object(cloud_sync, "cloud_data_dir", return_value=data_dir):
                client = TestClient(cloud_app.app)
                client.post("/login", data={"passcode": "pw123", "next": "/index.html"})

                r_js = client.get("/assets/data.js")
                self.assertEqual(r_js.status_code, 200)
                self.assertIn("window.DASHBOARD_DATA =", r_js.text)
                self.assertIn("cloud_error", r_js.text)

                r_st = client.get("/api/status")
                self.assertEqual(r_st.status_code, 200)
                st_json = r_st.json()
                self.assertTrue(st_json["ok"])
                self.assertTrue(st_json["cloud_error"])
                self.assertEqual(st_json["auto_sync"]["state"], "error")

                r_sync = client.post("/api/sync/smart")
                self.assertEqual(r_sync.status_code, 503)
                self.assertFalse(r_sync.json()["ok"])
                self.assertTrue(r_sync.json()["cloud_error"])

    def test_cloud_cron_sync_skips_blob_writes_when_data_unchanged(self):
        import json
        import sys
        import time

        root_dir = Path(__file__).resolve().parents[1]
        dash_dir = root_dir / "dashboard"
        for p in (str(root_dir), str(dash_dir)):
            if p not in sys.path:
                sys.path.insert(0, p)
        import blob_store
        import cloud_sync
        import generate_dashboard

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            (data_dir / "strava").mkdir(parents=True, exist_ok=True)
            (data_dir / "strava" / "activities_index.json").write_text(
                json.dumps({"activities": {}, "full_history_synced": True, "last_synced_at": time.time()}),
                encoding="utf-8",
            )
            payload = generate_dashboard.build_dashboard_payload(data_dir=data_dir)
            tree_hash = blob_store.compute_data_tree_hash(data_dir)
            payload_hash = cloud_sync._canonical_payload_hash(payload)
            meta = {
                "last_sync_at": "2026-12-28 10:00:00",
                "garmin_history_seeded": True,
                "garmin_partial": False,
                "pending_details": 0,
                "archive_hash": tree_hash,
                "payload_hash": payload_hash,
                "logs": [],
            }

            fake_store = MagicMock()
            fake_store.hydrate_data_dir.return_value = False
            fake_store._head_etag.return_value = "etag-1"
            fake_store.get_payload.return_value = payload
            fake_store.get_meta.return_value = dict(meta)

            with cloud_sync._WARM_LOCK:
                cloud_sync._WARM_CACHE.update({
                    "etag": None,
                    "payload": None,
                    "data_js_bytes": None,
                    "data_js_etag": None,
                    "meta": None,
                    "checked_at": 0.0,
                })

            with patch.object(cloud_sync, "get_store", return_value=fake_store), patch.object(
                cloud_sync, "cloud_data_dir", return_value=data_dir
            ), patch.object(cloud_sync, "repair_garmin_cloud", return_value=(0, 0)), patch.object(
                cloud_sync, "tool_garmin_sync_health", return_value={"health_chunks_fetched": 4, "daily_details_fetched": 0, "activities_fetched_new": 0, "partial": False}
            ), patch.object(
                cloud_sync.StravaClient, "sync_activity_index", return_value=({}, {"new_activities": 0, "changed_activities": 0})
            ), patch.object(
                cloud_sync.StravaClient, "sync_starred_segments", return_value=([], {"api_calls": 0})
            ):
                res = cloud_sync.run_cloud_sync_step(reason="schedule", is_blob_fn=lambda: True)

            self.assertTrue(res["ok"])
            self.assertFalse(res["rebuilt"])
            fake_store.save_archive.assert_not_called()
            fake_store.save_payload.assert_not_called()
            fake_store.save_meta.assert_not_called()

    def test_github_store_save_bundle_hydrate_and_read(self):
        import base64
        import gzip
        import hashlib
        import json
        import sys

        root_dir = Path(__file__).resolve().parents[1]
        dash_dir = root_dir / "dashboard"
        if str(dash_dir) not in sys.path:
            sys.path.insert(0, str(dash_dir))
        import blob_store
        import cloud_sync
        import github_store

        class FakeResp:
            def __init__(self, status_code: int, json_data=None, content: bytes = b""):
                self.status_code = status_code
                self._json = json_data
                self.content = content
                self.text = content.decode("utf-8", errors="ignore") if content else json.dumps(json_data or {})

            def json(self):
                return self._json

        class FakeGitHubSession:
            def __init__(self):
                self.blobs: dict[str, bytes] = {}
                self.trees: dict[str, dict[str, str]] = {}
                self.refs: dict[str, str] = {}
                self.last_commit_parents = None

            def request(self, method: str, url: str, headers=None, params=None, json=None, timeout=None):
                path = url.split("https://api.github.com/repos/u/r/", 1)[1]
                if method == "GET" and path.startswith("git/trees/"):
                    branch = path.split("git/trees/", 1)[1]
                    commit_sha = self.refs.get(branch)
                    if not commit_sha:
                        return FakeResp(404, {"message": "Not Found"})
                    tmap = self.trees[commit_sha]
                    return FakeResp(200, {"tree": [{"path": p, "sha": s, "type": "blob"} for p, s in tmap.items()]})
                if method == "GET" and path.startswith("git/blobs/"):
                    sha = path.split("git/blobs/", 1)[1]
                    raw = self.blobs.get(sha)
                    return FakeResp(200, content=raw) if raw is not None else FakeResp(404, {"message": "Not Found"})
                if method == "POST" and path == "git/blobs":
                    raw = base64.b64decode(json["content"])
                    sha = hashlib.sha1(raw).hexdigest()
                    self.blobs[sha] = raw
                    return FakeResp(201, {"sha": sha})
                if method == "POST" and path == "git/trees":
                    tmap = {item["path"]: item["sha"] for item in json["tree"]}
                    t_sha = hashlib.sha1(repr(sorted(tmap.items())).encode()).hexdigest()
                    self.trees[t_sha] = tmap
                    return FakeResp(201, {"sha": t_sha})
                if method == "POST" and path == "git/commits":
                    self.last_commit_parents = json["parents"]
                    c_sha = f"c_{json['tree']}"
                    self.trees[c_sha] = self.trees[json["tree"]]
                    return FakeResp(201, {"sha": c_sha})
                if method == "PATCH" and path == "git/refs/heads/main":
                    if "main" not in self.refs:
                        return FakeResp(404, {"message": "Not Found"})
                    self.refs["main"] = json["sha"]
                    return FakeResp(200, {"object": {"sha": json["sha"]}})
                if method == "POST" and path == "git/refs":
                    self.refs["main"] = json["sha"]
                    return FakeResp(201, {"object": {"sha": json["sha"]}})
                return FakeResp(500, {"message": f"Unexpected {method} {path}"})

        with tempfile.TemporaryDirectory() as tmp1, tempfile.TemporaryDirectory() as tmp2:
            src_dir = Path(tmp1)
            dst_dir = Path(tmp2)
            (src_dir / "garmin").mkdir(parents=True, exist_ok=True)
            (src_dir / "garmin" / "sample.json").write_text('{"ok":true}', encoding="utf-8")

            sess = FakeGitHubSession()
            store = github_store.GitHubStateStore(repo="u/r", token="pat", branch="main", session=sess)
            sample_payload = {"generated_at": "2026-12-28 12:00", "strava": {"total_activities": 1}, "garmin": {}, "completeness": {}}
            meta_in = {"last_sync_at": "2026-12-28 12:00", "logs": ["seeded"]}

            with cloud_sync._WARM_LOCK:
                cloud_sync._WARM_CACHE.update({
                    "etag": None, "payload": None, "data_js_bytes": None, "data_js_etag": None, "meta": None, "checked_at": 0.0
                })

            cloud_sync.persist_all(src_dir, store, sample_payload, meta_in, is_blob_fn=lambda: True)
            self.assertEqual(sess.last_commit_parents, [])  # Orphan commit avoids git history bloat

            # Fresh GitHubStateStore reads back archive, payload, and meta seamlessly
            reader = github_store.GitHubStateStore(repo="u/r", token="pat", branch="main", session=sess)
            self.assertTrue(reader.hydrate_data_dir(dst_dir))
            self.assertEqual((dst_dir / "garmin" / "sample.json").read_text(encoding="utf-8"), '{"ok":true}')
            self.assertFalse(reader.hydrate_data_dir(dst_dir))  # Skips when SHA marker matches
            self.assertEqual(reader.get_payload()["strava"]["total_activities"], 1)
            self.assertEqual(reader.get_meta()["logs"], ["seeded"])
            self.assertEqual(reader.get_meta()["archive_hash"], blob_store.compute_data_tree_hash(src_dir))

    def test_sport_goals_normalization_and_cloud_route(self):
        import os
        import sys
        from fastapi.testclient import TestClient

        root_dir = Path(__file__).resolve().parents[1]
        dash_dir = root_dir / "dashboard"
        for p in (str(root_dir), str(dash_dir)):
            if p not in sys.path:
                sys.path.insert(0, p)
        import agg_strava
        import app as cloud_app
        import cloud_sync
        import sport_goals

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            saved = sport_goals.save_sport_goals(
                data_dir,
                [
                    {"period": "month", "sport": "CYCLING", "metric": "distance_km", "target": 500.4},
                    {"period": "month", "sport": "CYCLING", "metric": "elevation_m", "target": 8000.2},
                    {"period": "week", "sport": "RUN", "metric": "distance_km", "target": 20},
                    {"period": "year", "sport": "WeightTraining", "metric": "count", "target": 60},
                    {"period": "week", "sport": "ALL", "metric": "hours", "target": 8},
                    {"period": "invalid", "sport": "Ride", "metric": "hours", "target": 5},
                    {"period": "month", "sport": "Run", "metric": "distance_km", "target": -10},
                ],
            )
            self.assertEqual(len(saved), 4)
            self.assertEqual(saved[1]["target"], 8000)
            self.assertEqual(saved[3]["sport"], "WeightTraining")

            strava_agg = agg_strava.aggregate_strava(data_dir, date(2026, 12, 29))
            self.assertEqual(len(strava_agg["sport_goals"]), 4)

            fake_store = MagicMock()
            fake_store.hydrate_data_dir.return_value = False
            fake_store.get_meta.return_value = {}
            fake_store.get_payload.return_value = None
            saved_flags = []
            fake_store.save_archive.side_effect = lambda d: saved_flags.append("archive") or "etag1"
            fake_store.save_payload.side_effect = lambda p: saved_flags.append("payload") or "etag2"

            with cloud_sync._WARM_LOCK:
                cloud_sync._WARM_CACHE.update({
                    "etag": None, "payload": None, "data_js_bytes": None, "data_js_etag": None, "meta": None, "checked_at": 0.0
                })

            with patch.dict(os.environ, {"DASHBOARD_PASSCODE": "pw123", "BLOB_READ_WRITE_TOKEN": "tok"}), patch.object(
                cloud_app, "get_store", return_value=fake_store
            ), patch.object(cloud_app, "cloud_data_dir", return_value=data_dir), patch.object(
                cloud_app, "github_storage_configured", return_value=False
            ):
                client = TestClient(cloud_app.app)
                client.post("/login", data={"passcode": "pw123", "next": "/sport.html"})
                r_get = client.get("/api/sport-goals")
                self.assertEqual(r_get.status_code, 200)
                self.assertEqual(len(r_get.json()["goals"]), 4)

                r_post = client.post(
                    "/api/sport-goals",
                    json={"goals": [{"id": "g1", "period": "month", "sport": "RUN", "metric": "distance_km", "target": 120}]},
                )
                self.assertEqual(r_post.status_code, 200)
                body = r_post.json()
                self.assertTrue(body["ok"])
                self.assertEqual(len(body["goals"]), 1)
                self.assertEqual(body["payload"]["strava"]["sport_goals"][0]["target"], 120.0)
                self.assertIn("archive", saved_flags)
                self.assertIn("payload", saved_flags)


if __name__ == "__main__":
    unittest.main()
