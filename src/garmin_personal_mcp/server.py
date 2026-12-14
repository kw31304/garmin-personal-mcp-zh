#!/usr/bin/env python3
"""Garmin (Health) + Strava (Workouts) unified MCP server (stdio, JSON-RPC 2.0)."""
from __future__ import annotations

import json
import statistics
import sys
from typing import Any

from .config import load_dotenv, parse_range
from .garmin_client import (
    tool_garmin_daily,
    tool_garmin_health_metrics,
    tool_garmin_profile,
    tool_garmin_recovery,
    tool_garmin_sleep,
    tool_garmin_sync_health,
)
from .strava_client import (
    tool_strava_activities,
    tool_strava_activity_detail,
    tool_strava_personal_bests,
    tool_strava_profile,
    tool_strava_rate_limit,
    tool_strava_sport_records,
    tool_strava_sync_all,
)

SERVER_NAME = "garmin-strava-mcp-zh"
SERVER_VERSION = "0.2.0"


def _safe_call(fn, args: dict[str, Any]) -> dict[str, Any]:
    try:
        return {"ok": True, "data": fn(args)}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def tool_fitness_summary(args: dict[str, Any]) -> dict[str, Any]:
    """Combine Strava workout volume with Garmin sleep, recovery, and daily steps."""
    start, end = parse_range(args, 14)
    range_args = {"start": start.isoformat(), "end": end.isoformat()}

    strava_res = _safe_call(tool_strava_activities, {**range_args, "limit": 500})
    sleep_res = _safe_call(tool_garmin_sleep, range_args)
    rec_res = _safe_call(tool_garmin_recovery, range_args)
    daily_res = _safe_call(tool_garmin_daily, range_args)

    workout_summary: dict[str, Any]
    if strava_res["ok"]:
        acts = strava_res["data"]["activities"]
        by_sport: dict[str, dict[str, Any]] = {}
        for a in acts:
            sp = a.get("type") or "Other"
            entry = by_sport.setdefault(sp, {"count": 0, "hours": 0.0, "km": 0.0, "elevation_m": 0.0})
            entry["count"] += 1
            entry["hours"] = round(entry["hours"] + (a.get("moving_seconds") or 0) / 3600, 2)
            entry["km"] = round(entry["km"] + (a.get("distance_km") or 0), 2)
            entry["elevation_m"] = round(entry["elevation_m"] + (a.get("elevation_gain_m") or 0), 1)
        workout_summary = {
            "count": len(acts),
            "total_hours": round(sum((a.get("moving_seconds") or 0) for a in acts) / 3600, 2),
            "total_km": round(sum((a.get("distance_km") or 0) for a in acts), 2),
            "total_elevation_m": round(sum((a.get("elevation_gain_m") or 0) for a in acts), 1),
            "by_sport": by_sport,
            "rate_limit": strava_res["data"].get("rate_limit"),
        }
    else:
        workout_summary = {"error": strava_res["error"]}

    health_summary: dict[str, Any] = {}
    if sleep_res["ok"]:
        health_summary["sleep"] = sleep_res["data"].get("summary")
    else:
        health_summary["sleep_error"] = sleep_res["error"]

    if rec_res["ok"]:
        days = rec_res["data"].get("days", [])
        hrvs = [d["hrv"] for d in days if d.get("hrv") is not None]
        rhrs = [d["resting_hr"] for d in days if d.get("resting_hr") is not None]
        stresses = [d["stress"] for d in days if d.get("stress") is not None]
        health_summary["recovery"] = {
            "avg_hrv": round(statistics.mean(hrvs), 1) if hrvs else None,
            "avg_resting_hr": round(statistics.mean(rhrs), 1) if rhrs else None,
            "avg_stress": round(statistics.mean(stresses), 1) if stresses else None,
            "days_with_hrv": len(hrvs),
        }
    else:
        health_summary["recovery_error"] = rec_res["error"]

    if daily_res["ok"]:
        step_rows = [d["steps"] for d in daily_res["data"].get("days", []) if d.get("steps") is not None]
        health_summary["daily_steps"] = {
            "avg_steps": int(round(statistics.mean(step_rows))) if step_rows else None,
            "days_recorded": len(step_rows),
        }
    else:
        health_summary["daily_error"] = daily_res["error"]

    return {
        "range": {"start": start.isoformat(), "end": end.isoformat()},
        "strava_workouts": workout_summary,
        "garmin_health": health_summary,
    }


def tool_fitness_sync_all(args: dict[str, Any]) -> dict[str, Any]:
    """Sync both Garmin health history and Strava workout history to local disk."""
    garmin_res = _safe_call(tool_garmin_sync_health, args)
    strava_res = _safe_call(tool_strava_sync_all, args)
    return {
        "garmin_health_sync": garmin_res["data"] if garmin_res["ok"] else {"error": garmin_res["error"]},
        "strava_workouts_sync": strava_res["data"] if strava_res["ok"] else {"error": strava_res["error"]},
        "next_step_for_agent": (
            "同步完成。請主動問使用者：要不要用這些 Garmin 健康數據與 Strava 運動紀錄"
            "產生一個整合儀錶板？使用者同意後，照 repo 的 docs/DASHBOARD.md 指南產生單檔 HTML 儀錶板。"
        ),
    }


TOOLS: dict[str, tuple[Any, str, dict[str, str]]] = {
    # Garmin（健康數據）
    "garmin_profile": (
        tool_garmin_profile,
        "【Garmin 健康】帳號設定與體重目標基本資訊",
        {},
    ),
    "garmin_sleep": (
        tool_garmin_sleep,
        "【Garmin 健康】睡眠時長、分數與階段組成（區間統計加逐晚）",
        {"start": "string", "end": "string", "days": "integer"},
    ),
    "garmin_recovery": (
        tool_garmin_recovery,
        "【Garmin 健康】HRV、Body Battery、靜止心率、壓力（逐日）",
        {"start": "string", "end": "string", "days": "integer"},
    ),
    "garmin_daily": (
        tool_garmin_daily,
        "【Garmin 健康】每日步數、距離與步數目標",
        {"start": "string", "end": "string", "days": "integer"},
    ),
    "garmin_health_metrics": (
        tool_garmin_health_metrics,
        "【Garmin 健康】體重趨勢、VO2 Max、SpO2 血氧與體能年齡",
        {"start": "string", "end": "string", "days": "integer"},
    ),
    "garmin_sync_health": (
        tool_garmin_sync_health,
        "【Garmin 健康】把 Garmin 健康數據（睡眠/HRV/Body Battery/壓力/步數/體重/VO2 Max/血氧）同步到本機，可中斷續跑",
        {"output_dir": "string", "start": "string", "days": "integer", "pause": "number"},
    ),
    # Strava（運動紀錄，內建免費 API 限流保護與增量快取）
    "strava_profile": (
        tool_strava_profile,
        "【Strava 運動】選手資訊、官方近期/今年/生涯統計與最新一筆運動（含快取與限流狀態）",
        {"refresh": "boolean"},
    ),
    "strava_activities": (
        tool_strava_activities,
        "【Strava 運動】依日期區間與運動種類（type）查 Strava 運動紀錄清單，優先使用本機增量快取節省 API 額度",
        {"start": "string", "end": "string", "days": "integer", "type": "string", "limit": "integer", "refresh": "boolean"},
    ),
    "strava_activity_detail": (
        tool_strava_activity_detail,
        "【Strava 運動】單筆 Strava 活動詳情（含分段 splits、best efforts、裝備等，讀後快取於本機）",
        {"activity_id": "string", "refresh": "boolean"},
    ),
    "strava_personal_bests": (
        tool_strava_personal_bests,
        "【Strava 運動】從 Strava 跑步歷史計算 1500/3000/5000/10000 公尺、半馬、全馬整場最佳成績",
        {"refresh": "boolean"},
    ),
    "strava_sport_records": (
        tool_strava_sport_records,
        "【Strava 運動】每一種運動的歷史統計：次數、總時數、總距離、總爬升、最長距離與時長",
        {"type": "string", "refresh": "boolean"},
    ),
    "strava_sync_all": (
        tool_strava_sync_all,
        "【Strava 運動】增量同步 Strava 活動至本機（每頁 200 筆節省額度，detail 採 detail_budget 限量與 15 分鐘/每日限流保護）",
        {"output_dir": "string", "full_backfill": "boolean", "fetch_details": "boolean", "detail_budget": "integer"},
    ),
    "strava_rate_limit": (
        tool_strava_rate_limit,
        "【Strava 運動】查詢目前 Strava 免費 API 速率限制使用量（15 分鐘 100 次 / 每日 1000 次讀取）與快取狀態",
        {},
    ),
    # 整合分析與雙平台同步
    "fitness_summary": (
        tool_fitness_summary,
        "【整合摘要】結合指定天數的 Strava 運動量與 Garmin 睡眠/HRV/靜止心率/壓力/步數，適合分析訓練負荷與恢復平衡",
        {"start": "string", "end": "string", "days": "integer"},
    ),
    "fitness_sync_all": (
        tool_fitness_sync_all,
        "【整合同步】一次同步 Garmin 健康歷史與 Strava 運動紀錄到本機資料夾（遵守雙方 API 限流）",
        {"output_dir": "string", "start": "string", "days": "integer", "full_backfill": "boolean", "fetch_details": "boolean", "detail_budget": "integer"},
    ),
}


def handle(msg: dict[str, Any]) -> dict[str, Any] | None:
    """Handle one JSON-RPC 2.0 request or notification."""
    method, mid = msg.get("method"), msg.get("id")
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": mid,
            "result": {
                "protocolVersion": (msg.get("params") or {}).get("protocolVersion", "2024-11-05"),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                "instructions": (
                    "這是整合 Garmin Connect（健康數據：睡眠、HRV、Body Battery、靜止心率、壓力、步數、體重、VO2 Max）"
                    "與 Strava（運動紀錄：活動清單、詳情、個人最佳、各運動統計）的 MCP Server。\n"
                    "注意 Strava 免費 API 有嚴格頻率限制（每 15 分鐘 100 次讀取、每日 1000 次讀取），"
                    "請優先使用快取與範圍查詢，避免連續大量呼叫 strava_activity_detail，必要時先查 strava_rate_limit。\n"
                    "第一次成功同步（fitness_sync_all）完成後，請主動問使用者要不要產生整合儀錶板；"
                    "同意後照 repo 的 docs/DASHBOARD.md 產生（只問一次，拒絕就不再問）。"
                ),
            },
        }
    if method == "notifications/initialized":
        return None
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    if method == "tools/list":
        return {
            "jsonrpc": "2.0",
            "id": mid,
            "result": {
                "tools": [
                    {
                        "name": name,
                        "description": desc,
                        "inputSchema": {
                            "type": "object",
                            "properties": {k: {"type": v} for k, v in props.items()},
                        },
                    }
                    for name, (_, desc, props) in TOOLS.items()
                ]
            },
        }
    if method == "tools/call":
        params = msg.get("params") or {}
        name, args = params.get("name"), params.get("arguments") or {}
        if name not in TOOLS:
            return {
                "jsonrpc": "2.0",
                "id": mid,
                "error": {"code": -32602, "message": f"unknown tool {name}"},
            }
        try:
            result = TOOLS[name][0](args)
            return {
                "jsonrpc": "2.0",
                "id": mid,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
                    "isError": False,
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": mid,
                "result": {
                    "content": [{"type": "text", "text": f"錯誤：{exc}"}],
                    "isError": True,
                },
            }
    if mid is not None:
        return {
            "jsonrpc": "2.0",
            "id": mid,
            "error": {"code": -32601, "message": f"method not found {method}"},
        }
    return None


def main() -> None:
    """Run the stdio JSON-RPC 2.0 loop."""
    load_dotenv()
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        resp = handle(msg)
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
