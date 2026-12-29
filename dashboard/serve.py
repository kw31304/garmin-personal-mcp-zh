#!/usr/bin/env python3
"""Garmin + Strava 本機互動 HTTP 伺服器（提供即時完整度稽核、智慧補檔與偏好設定 API）。"""
from __future__ import annotations

import argparse
import json
import socket
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

_DASH_DIR = Path(__file__).resolve().parent
_SRC_DIR = _DASH_DIR.parent / "src"
for _p in (str(_DASH_DIR), str(_SRC_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from auto_sync import AutoBackfillManager, smart_sync
from completeness import audit_garmin_raw, compare_with_remote, compute_completeness
from garmin_personal_mcp.config import get_data_dir, load_dotenv, write_json
from garmin_personal_mcp.garmin_client import (
    HEALTH_RANGE_ENDPOINTS,
    get_garmin_client,
    retry,
    tool_garmin_sync_health,
)
from garmin_personal_mcp.strava_client import StravaClient, tool_strava_sync_all
from generate_dashboard import (
    build_dashboard_payload,
    generate_dashboard,
    generate_dashboard_bundle,
)
from qr_terminal import render_qr_terminal
from omron_body import merge_omron_records, parse_omron_csv, save_target_weight
from sport_goals import load_sport_goals, save_sport_goals
from starred_prefs import load_starred_prefs, save_starred_prefs

_SYNC_LOCK = threading.Lock()


def _repair_garmin_errors(data_dir: Path) -> dict[str, Any]:
    """Re-fetch any errored Garmin raw chunks and refresh recent 14 days."""
    from datetime import date

    audit = audit_garmin_raw(data_dir, date.today())
    repaired = 0
    still_error = 0
    raw_dir = data_dir / "garmin" / "raw"
    error_chunks = audit.get("error_chunks", [])
    if error_chunks:
        client = get_garmin_client()

        for item in error_chunks:
            ep = item["endpoint"]
            cs, ce = item.get("start"), item.get("end")
            target = raw_dir / ep / item["file"]
            try:
                if ep in HEALTH_RANGE_ENDPOINTS and cs and ce:
                    method = HEALTH_RANGE_ENDPOINTS[ep][0]
                    payload = retry(getattr(client, method), cs, ce)
                elif ep == "fitness_age" and cs:
                    payload = retry(client.get_fitness_age, cs)
                else:
                    continue
                write_json(target, payload)
                repaired += 1
            except Exception as exc:
                write_json(target, {"error": str(exc)[:300]})
                still_error += 1
            time.sleep(0.4)

    recent_res = tool_garmin_sync_health({
        "days": 14,
        "output_dir": str(data_dir),
        "daily_detail_budget": 40,
    })
    return {
        "repaired_chunks": repaired,
        "still_error": still_error,
        "recent_sync": recent_res,
    }


def make_handler(
    data_dir: Path,
    html_path: Path,
    auto_mgr: AutoBackfillManager | None = None,
):
    """Build an HTTP request handler bound to `data_dir` and `html_path`."""
    payload_cache: dict[str, Any] = {"data": None}

    def _rebuild_bundle() -> dict[str, Any]:
        _, payload = generate_dashboard_bundle(output_path=html_path, data_dir=data_dir)
        payload_cache["data"] = payload
        return payload

    mgr = auto_mgr or AutoBackfillManager(
        data_dir=data_dir,
        on_rebuild=_rebuild_bundle,
        on_repair_garmin=lambda: _repair_garmin_errors(data_dir),
        sync_lock=_SYNC_LOCK,
    )

    class DashboardHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stderr.write(f"[dashboard] {self.address_string()} - {fmt % args}\n")

        def _send_json(self, code: int, obj: Any) -> None:
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length).decode("utf-8")
            return json.loads(raw) if raw.strip() else {}

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            if path == "/api/status":
                self._send_json(200, {
                    "ok": True,
                    "server_mode": True,
                    "completeness": compute_completeness(data_dir),
                    "auto_sync": mgr.status(),
                })
                return

            if path == "/api/payload":
                self._send_json(200, {
                    "ok": True,
                    "payload": build_dashboard_payload(data_dir=data_dir),
                    "auto_sync": mgr.status(),
                })
                return

            if path == "/api/starred-prefs":
                self._send_json(200, {
                    "ok": True,
                    "prefs": load_starred_prefs(data_dir),
                })
                return

            if path == "/api/sport-goals":
                self._send_json(200, {
                    "ok": True,
                    "goals": load_sport_goals(data_dir),
                })
                return

            base_dir = html_path.parent.resolve()
            data_js_path = base_dir / "assets" / "data.js"
            if not html_path.is_file() or not data_js_path.is_file():
                generate_dashboard(output_path=html_path, data_dir=data_dir)

            rel = "index.html" if path == "/" else path.lstrip("/")
            if rel and not rel.startswith("api/"):
                try:
                    target = (base_dir / rel).resolve()
                except OSError:
                    target = None
                if target is not None and target.is_relative_to(base_dir) and target.is_file():
                    mime_map = {
                        ".html": "text/html; charset=utf-8",
                        ".css": "text/css; charset=utf-8",
                        ".js": "application/javascript; charset=utf-8",
                        ".svg": "image/svg+xml",
                        ".json": "application/json; charset=utf-8",
                        ".webmanifest": "application/manifest+json; charset=utf-8",
                    }
                    ctype = mime_map.get(target.suffix.lower())
                    if ctype:
                        content = target.read_bytes()
                        self.send_response(200)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Length", str(len(content)))
                        self.send_header("Cache-Control", "no-store")
                        self.end_headers()
                        self.wfile.write(content)
                        return

            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            try:
                body = self._read_json_body()
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": f"Invalid JSON: {exc}"})
                return

            if path == "/api/auto_sync/start":
                started = mgr.start()
                self._send_json(200, {
                    "ok": True,
                    "started": started,
                    "auto_sync": mgr.status(),
                    "message": "已啟動智慧自動補齊排程（將依 Strava 15 分鐘額度自動跨視窗補完）。" if started else "自動補齊排程已在執行中。",
                })
                return

            if path == "/api/auto_sync/stop":
                mgr.stop()
                self._send_json(200, {
                    "ok": True,
                    "auto_sync": mgr.status(),
                    "message": "已送出停止指令，排程將於當前單筆完成後暫停。",
                })
                return

            if path == "/api/sync/smart":
                try:
                    res = smart_sync(
                        data_dir=data_dir,
                        mgr=mgr,
                        sync_lock=_SYNC_LOCK,
                        on_repair_garmin=lambda: _repair_garmin_errors(data_dir),
                        on_rebuild=_rebuild_bundle,
                    )
                    if payload_cache["data"] is None:
                        payload_cache["data"] = build_dashboard_payload(data_dir=data_dir)
                    self._send_json(200, {
                        "ok": True,
                        "mode": res["mode"],
                        "rebuilt": res.get("rebuilt", True),
                        "auto_sync": res.get("auto_sync", mgr.status()),
                        "payload": payload_cache["data"],
                        "message": res["message"],
                    })
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            with _SYNC_LOCK:
                try:
                    if path == "/api/rebuild":
                        payload = _rebuild_bundle()
                        self._send_json(200, {
                            "ok": True,
                            "payload": payload,
                            "message": "已重新計算本機資料完整度並更新儀錶板。",
                        })
                        return

                    if path == "/api/starred-prefs":
                        raw_prefs = body.get("prefs") if isinstance(body, dict) and "prefs" in body else body
                        saved = save_starred_prefs(data_dir, raw_prefs)
                        payload = _rebuild_bundle()
                        self._send_json(200, {
                            "ok": True,
                            "prefs": saved,
                            "payload": payload,
                            "message": "已儲存星號路段管理設定。",
                        })
                        return

                    if path == "/api/body/import-omron":
                        csv_text = body.get("csv_text", "") if isinstance(body, dict) else ""
                        parsed = parse_omron_csv(str(csv_text))
                        if not parsed:
                            self._send_json(400, {"ok": False, "error": "CSV 中找不到有效的歐姆龍體組成紀錄，請確認欄位格式。"})
                            return
                        merged = merge_omron_records(data_dir, parsed)
                        payload = _rebuild_bundle()
                        self._send_json(200, {
                            "ok": True,
                            "added": merged["added"],
                            "updated": merged["updated"],
                            "total": merged["total"],
                            "payload": payload,
                            "message": f"歐姆龍體組成匯入完成：新增 {merged['added']} 筆、更新 {merged['updated']} 筆（總計 {merged['total']} 筆）。",
                        })
                        return

                    if path == "/api/body/target-weight":
                        raw_tw = body.get("target_weight_kg") if isinstance(body, dict) else None
                        saved = save_target_weight(data_dir, raw_tw)
                        payload = _rebuild_bundle()
                        self._send_json(200, {
                            "ok": True,
                            "target_weight_kg": saved,
                            "payload": payload,
                            "message": f"已設定目標體重 {saved} kg。" if saved is not None else "已清除目標體重設定。",
                        })
                        return

                    if path == "/api/sport-goals":
                        raw_goals = body.get("goals") if isinstance(body, dict) and "goals" in body else body
                        saved = save_sport_goals(data_dir, raw_goals)
                        payload = _rebuild_bundle()
                        self._send_json(200, {
                            "ok": True,
                            "goals": saved,
                            "payload": payload,
                            "message": f"已儲存 {len(saved)} 項運動目標。" if saved else "已清除全部運動目標設定。",
                        })
                        return

                    if path == "/api/compare_remote":
                        remote = compare_with_remote(data_dir)
                        self._send_json(200, {
                            "ok": True,
                            "remote": remote,
                            "completeness": compute_completeness(data_dir),
                            "message": "已完成 Garmin 與 Strava 遠端即時比對。",
                        })
                        return

                    if path == "/api/sync/strava_index":
                        sc = StravaClient(data_dir=data_dir)
                        full_backfill = bool(body.get("full_backfill", False))
                        acts, meta = sc.sync_activity_index(force_refresh=True, full_backfill=full_backfill)
                        try:
                            sc.sync_starred_segments(force_refresh=True)
                        except Exception:
                            pass
                        payload = _rebuild_bundle()
                        self._send_json(200, {
                            "ok": True,
                            "sync_meta": meta,
                            "payload": payload,
                            "message": f"Strava 清單同步完成：共 {len(acts)} 筆（本次 API 呼叫 {meta.get('api_calls', 0)} 次）。",
                        })
                        return

                    if path == "/api/sync/strava_details":
                        if body.get("activity_id"):
                            aid = str(body["activity_id"])
                            sc = StravaClient(data_dir=data_dir)
                            _, from_cache = sc.get_activity_detail(aid)
                            payload = _rebuild_bundle()
                            msg = f"活動 {aid} 詳情已{'從快取讀取' if from_cache else '補抓完成'}。"
                        else:
                            budget = max(1, min(int(body.get("detail_budget", 80)), 80))
                            res = tool_strava_sync_all({
                                "output_dir": str(data_dir),
                                "full_backfill": False,
                                "fetch_details": True,
                                "detail_budget": budget,
                            })
                            payload = _rebuild_bundle()
                            warn = f"（提醒：{res['detail_warning']}）" if res.get("detail_warning") else ""
                            msg = (
                                f"Strava 詳情補抓完成：本次新抓 {res['details_fetched']} 筆，"
                                f"累計已快取 {payload['completeness']['strava']['details_cached']} / "
                                f"{payload['completeness']['strava']['cached_activities']} 筆{warn}"
                            )
                        self._send_json(200, {"ok": True, "payload": payload, "message": msg})
                        return

                    if path == "/api/sync/garmin":
                        mode = body.get("mode", "recent")
                        if mode == "repair":
                            res = _repair_garmin_errors(data_dir)
                            msg = (
                                f"Garmin 修復與近 14 天補齊完成：修復 {res['repaired_chunks']} 個錯誤區塊，"
                                f"近期新抓 {res['recent_sync']['health_chunks_fetched']} 個區塊。"
                            )
                        elif mode == "range":
                            start = body.get("start")
                            if not start:
                                self._send_json(400, {"ok": False, "error": "缺少起始日期 start"})
                                return
                            res = tool_garmin_sync_health({"output_dir": str(data_dir), "start": start})
                            msg = (
                                f"Garmin 區間補齊完成（{start} 至今）：新抓 {res['health_chunks_fetched']} 個區塊，"
                                f"略過快取 {res['health_chunks_skipped_cached']} 個區塊。"
                            )
                        else:
                            days = max(1, min(int(body.get("days", 14)), 365))
                            res = tool_garmin_sync_health({"output_dir": str(data_dir), "days": days})
                            msg = (
                                f"Garmin 近 {days} 天健康補齊完成：新抓 {res['health_chunks_fetched']} 個區塊，"
                                f"略過快取 {res['health_chunks_skipped_cached']} 個區塊。"
                            )
                        payload = _rebuild_bundle()
                        self._send_json(200, {"ok": True, "payload": payload, "message": msg})
                        return

                    self._send_json(404, {"ok": False, "error": "Unknown API endpoint"})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})

    return DashboardHandler


def _lan_ip() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        return None


def main() -> None:
    """Start the local dashboard HTTP server."""
    load_dotenv()
    parser = argparse.ArgumentParser(description="Garmin + Strava 整合儀錶板本機伺服器")
    parser.add_argument("--host", default="127.0.0.1", help="監聽位址（預設 127.0.0.1）")
    parser.add_argument("--lan", action="store_true", help="監聽區域網路 (0.0.0.0)，方便手機瀏覽操作")
    parser.add_argument("--port", type=int, default=8765, help="連接埠（預設 8765）")
    parser.add_argument("--no-open", action="store_true", help="啟動後不自動開啟瀏覽器")
    parser.add_argument("--auto-sync", action="store_true", help="啟動時若偵測到缺漏資料，自動排程補齊")
    args = parser.parse_args()

    host = "0.0.0.0" if args.lan else args.host
    data_dir = get_data_dir()
    html_path = _DASH_DIR / "index.html"
    generate_dashboard(output_path=html_path, data_dir=data_dir)

    auto_mgr = AutoBackfillManager(
        data_dir=data_dir,
        on_rebuild=lambda: generate_dashboard(output_path=html_path, data_dir=data_dir),
        on_repair_garmin=lambda: _repair_garmin_errors(data_dir),
        sync_lock=_SYNC_LOCK,
    )
    if args.auto_sync:
        comp = compute_completeness(data_dir)
        if comp["strava"]["details_missing"] > 0 or comp["garmin"]["total_error_chunks"] > 0 or not comp["strava"]["full_history_synced"]:
            auto_mgr.start()
            print(f"已自動啟動智慧補齊排程（尚缺 {comp['strava']['details_missing']} 筆 Strava detail.json）。")

    server = ThreadingHTTPServer((host, args.port), make_handler(data_dir, html_path, auto_mgr=auto_mgr))
    local_url = f"http://127.0.0.1:{args.port}/"
    print(f"儀錶板伺服器已啟動：{local_url}")
    qr_url = None
    if host == "0.0.0.0":
        ip = _lan_ip()
        if ip:
            qr_url = f"http://{ip}:{args.port}/"
            print(f"手機同 Wi-Fi 可開啟：{qr_url}")
    elif host not in ("127.0.0.1", "localhost"):
        qr_url = f"http://{host}:{args.port}/"
        print(f"區網可開啟：{qr_url}")

    if qr_url:
        try:
            print("\n掃描 QR Code 快速開啟手機版儀錶板：")
            print(render_qr_terminal(qr_url))
        except UnicodeEncodeError:
            print(render_qr_terminal(qr_url, ascii_only=True))
        except Exception:
            pass
    print("按 Ctrl+C 停止伺服器。")

    if not args.no_open:
        threading.Timer(0.6, lambda: webbrowser.open(local_url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在關閉儀錶板伺服器...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
