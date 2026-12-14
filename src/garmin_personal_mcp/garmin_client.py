"""Garmin Connect Personal API client and health-data MCP tools."""
from __future__ import annotations

import os
import re
import statistics
import time
from datetime import date, timedelta
from typing import Any

from garmin_personal_api import GarminPersonalApiClient
from garmin_personal_api.auth import PersonalApiAuthenticator

from .config import chunks, get_data_dir, load_dotenv, parse_range, write_json

_client: GarminPersonalApiClient | None = None

HEALTH_RANGE_ENDPOINTS: dict[str, tuple[str, int]] = {
    "daily_summaries": ("get_daily_summaries", 180),
    "steps": ("get_daily_steps", 28),
    "stress": ("get_daily_stress", 28),
    "sleep_summaries": ("get_daily_sleep_summaries", 28),
    "body_battery": ("get_daily_body_battery", 28),
    "hrv_summaries": ("get_daily_hrv_summaries", 28),
    "vo2_max": ("get_daily_vo2_max", 180),
    "weight": ("get_weight_measurements", 180),
}


def get_garmin_client() -> GarminPersonalApiClient:
    """Return a cached GarminPersonalApiClient authenticated via GARMIN_PERSONAL_API_KEY."""
    global _client
    if _client is None:
        load_dotenv()
        key = os.environ.get("GARMIN_PERSONAL_API_KEY", "").strip()
        if key.lower().startswith("apikey "):
            key = key[7:].strip()
        if not key:
            raise RuntimeError(
                "找不到 GARMIN_PERSONAL_API_KEY。請先到 Garmin Connect 網頁版"
                "「設定 -> 個人 API 金鑰」建立一把金鑰（建議選一年期，"
                "金鑰只顯示一次），再把金鑰填進 MCP 設定檔的 env 或 .env 裡。"
            )
        token = PersonalApiAuthenticator(timeout=60).obtain_token(key)
        _client = GarminPersonalApiClient(token.access_token, timeout=90)
    return _client


def retry(fn, *args, attempts: int = 6):
    """Execute a Garmin API call with backoff on 429 / transient errors."""
    last: Exception | None = None
    for i in range(attempts):
        try:
            return fn(*args)
        except (TypeError, ValueError, KeyError, AttributeError):
            raise
        except Exception as exc:
            msg = str(exc)
            if any(code in msg for code in ("IllegalArgumentException", "HTTP 400", "HTTP 401", "HTTP 403", "HTTP 404")):
                raise
            last = exc
            match = re.search(r'"retryInSeconds"\s*:\s*(\d+)', msg)
            time.sleep(int(match.group(1)) + 2 if match else 5 * (i + 1))
    assert last is not None
    raise last


def tool_garmin_profile(args: dict[str, Any]) -> dict[str, Any]:
    """Fetch Garmin user profile settings and current weight goals."""
    c = get_garmin_client()
    profile = retry(c.get_user_profile_settings)
    today_iso = date.today().isoformat()
    weight_goals = None
    try:
        weight_goals = retry(c.get_effective_weight_goals, today_iso, today_iso)
    except Exception:
        weight_goals = None
    return {"profile": profile, "weight_goals": weight_goals}


def tool_garmin_sleep(args: dict[str, Any]) -> dict[str, Any]:
    """Fetch Garmin sleep summaries, scores, and sleep stage averages."""
    start, end = parse_range(args, 30)
    c = get_garmin_client()
    rows = []
    for cs, ce in chunks(start, end, 28):
        rows += retry(c.get_daily_sleep_summaries, cs.isoformat(), ce.isoformat()) or []
        time.sleep(0.8)
    rows = [r for r in rows if r.get("sleepTimeSeconds")]
    rows.sort(key=lambda r: r["calendarDate"])
    scores = [
        (r.get("sleepScores") or {}).get("overall", {}).get("value")
        for r in rows
    ]
    scores = [s for s in scores if s is not None]
    summary = None
    if rows:
        summary = {
            "nights": len(rows),
            "avg_hours": round(statistics.mean(r["sleepTimeSeconds"] for r in rows) / 3600, 2),
            "avg_score": round(statistics.mean(scores), 1) if scores else None,
            "deep_h": round(statistics.mean((r.get("deepSleepSeconds") or 0) for r in rows) / 3600, 2),
            "rem_h": round(statistics.mean((r.get("remSleepSeconds") or 0) for r in rows) / 3600, 2),
            "light_h": round(statistics.mean((r.get("lightSleepSeconds") or 0) for r in rows) / 3600, 2),
        }
    return {
        "range": {"start": start.isoformat(), "end": end.isoformat()},
        "summary": summary,
        "nights": [
            {
                "date": r["calendarDate"],
                "hours": round(r["sleepTimeSeconds"] / 3600, 2),
                "score": (r.get("sleepScores") or {}).get("overall", {}).get("value"),
            }
            for r in rows
        ],
    }


def tool_garmin_recovery(args: dict[str, Any]) -> dict[str, Any]:
    """Fetch daily HRV, Body Battery, resting heart rate, and stress levels."""
    start, end = parse_range(args, 30)
    c = get_garmin_client()
    hrv: dict[str, Any] = {}
    bb: dict[str, Any] = {}
    daily: dict[str, Any] = {}

    for cs, ce in chunks(start, end, 28):
        hrv_resp = retry(c.get_daily_hrv_summaries, cs.isoformat(), ce.isoformat()) or {}
        for r in hrv_resp.get("hrvSummaries", []):
            if r.get("calendarDate"):
                hrv[r["calendarDate"]] = r.get("lastNightAvg")
        bb_resp = retry(c.get_daily_body_battery, cs.isoformat(), ce.isoformat()) or []
        for r in bb_resp:
            vals = [
                v[1]
                for v in (r.get("bodyBatteryValuesArray") or [])
                if len(v) > 1 and v[1] is not None
            ]
            if r.get("date") and vals:
                bb[r["date"]] = {"high": max(vals), "low": min(vals)}
        time.sleep(0.8)

    for cs, ce in chunks(start, end, 180):
        daily_resp = retry(c.get_daily_summaries, cs.isoformat(), ce.isoformat()) or {}
        for r in daily_resp.get("data", []):
            if r.get("calendarDate"):
                daily[r["calendarDate"]] = {
                    "resting_hr": (r.get("heartRate") or {}).get("restingValue"),
                    "stress": (r.get("stress") or {}).get("avgLevel"),
                }
        time.sleep(0.8)

    days = []
    cur = start
    while cur <= end:
        d = cur.isoformat()
        days.append({
            "date": d,
            "hrv": hrv.get(d),
            "body_battery": bb.get(d),
            **daily.get(d, {}),
        })
        cur += timedelta(days=1)
    return {
        "range": {"start": start.isoformat(), "end": end.isoformat()},
        "days": days,
    }


def tool_garmin_daily(args: dict[str, Any]) -> dict[str, Any]:
    """Fetch daily steps, distance, and step goals."""
    start, end = parse_range(args, 30)
    c = get_garmin_client()
    steps: dict[str, Any] = {}
    for cs, ce in chunks(start, end, 28):
        for r in retry(c.get_daily_steps, cs.isoformat(), ce.isoformat()) or []:
            if r.get("calendarDate"):
                steps[r["calendarDate"]] = {
                    "steps": r.get("totalSteps"),
                    "distance_m": r.get("totalDistance"),
                    "goal": r.get("stepGoal"),
                }
        time.sleep(0.8)
    return {
        "range": {"start": start.isoformat(), "end": end.isoformat()},
        "days": [{"date": d, **steps[d]} for d in sorted(steps)],
    }


def _extract_weight(c: GarminPersonalApiClient, start: date, end: date) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for cs, ce in chunks(start, end, 180):
        data = retry(c.get_weight_measurements, cs.isoformat(), ce.isoformat()) or {}
        summaries = data.get("dailyWeightSummaries", []) if isinstance(data, dict) else []
        for r in summaries:
            lw = r.get("latestWeight") or {}
            if lw.get("weight"):
                rows.append({
                    "date": r.get("summaryDate"),
                    "kg": round(lw["weight"] / 1000, 2),
                    "bmi": lw.get("bmi"),
                    "body_fat_pct": lw.get("bodyFat"),
                })
        time.sleep(0.8)
    return sorted(rows, key=lambda r: r.get("date") or "")


def tool_garmin_health_metrics(args: dict[str, Any]) -> dict[str, Any]:
    """Fetch weight measurements, VO2 Max, latest SpO2, and fitness age from Garmin."""
    start, end = parse_range(args, 90)
    c = get_garmin_client()

    weight = _extract_weight(c, start, end)

    vo2_max: list[Any] = []
    for cs, ce in chunks(start, end, 180):
        try:
            resp = retry(c.get_daily_vo2_max, cs.isoformat(), ce.isoformat())
            if isinstance(resp, list):
                vo2_max.extend(resp)
            elif isinstance(resp, dict) and resp:
                vo2_max.append(resp)
        except Exception:
            pass
        time.sleep(0.8)

    spo2_days = max(1, min(int(args.get("spo2_days", 3)), 14))
    spo2: list[Any] = []
    for offset in range(spo2_days):
        d = (end - timedelta(days=offset)).isoformat()
        if d < start.isoformat():
            break
        try:
            resp = retry(c.get_daily_spo2, d)
            if resp:
                spo2.append({"date": d, "data": resp})
        except Exception:
            pass
        time.sleep(0.5)

    fitness_age = None
    try:
        fitness_age = retry(c.get_fitness_age, end.isoformat())
    except Exception:
        fitness_age = None

    return {
        "range": {"start": start.isoformat(), "end": end.isoformat()},
        "weight": weight,
        "vo2_max": vo2_max,
        "spo2": list(reversed(spo2)),
        "fitness_age": fitness_age,
    }


def tool_garmin_sync_health(args: dict[str, Any]) -> dict[str, Any]:
    """Sync Garmin health history (resumable, skips completed historical chunks)."""
    root = get_data_dir(args.get("output_dir"))
    raw_dir = root / "garmin" / "raw"
    pause = float(args.get("pause", 0.8))
    c = get_garmin_client()

    if args.get("start"):
        start = date.fromisoformat(args["start"])
    elif args.get("days"):
        start = date.today() - timedelta(days=max(1, int(args["days"])) - 1)
    else:
        start = date.today() - timedelta(days=364)

    today = date.today()
    refresh_cutoff = today - timedelta(days=2)
    fetched = 0
    skipped = 0

    for name, (method, days) in HEALTH_RANGE_ENDPOINTS.items():
        for cs, ce in chunks(start, today, days):
            target = raw_dir / name / f"{cs.isoformat()}_{ce.isoformat()}.json"
            if target.exists() and target.stat().st_size > 2 and ce < refresh_cutoff:
                skipped += 1
                continue
            try:
                payload = retry(getattr(c, method), cs.isoformat(), ce.isoformat())
            except Exception as exc:
                payload = {"error": str(exc)[:300]}
            write_json(target, payload)
            fetched += 1
            time.sleep(pause)

    # Latest fitness age snapshot (single-date endpoint)
    fa_target = raw_dir / "fitness_age" / f"{today.isoformat()}.json"
    try:
        write_json(fa_target, retry(c.get_fitness_age, today.isoformat()))
        fetched += 1
    except Exception as exc:
        write_json(fa_target, {"error": str(exc)[:300]})

    return {
        "source": "garmin_health",
        "output_dir": str(root / "garmin"),
        "range": {"start": start.isoformat(), "end": today.isoformat()},
        "health_chunks_fetched": fetched,
        "health_chunks_skipped_cached": skipped,
    }
