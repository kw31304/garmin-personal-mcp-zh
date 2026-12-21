"""Garmin Connect Personal API client and health-data MCP tools."""
from __future__ import annotations

import os
import re
import statistics
import tempfile
import time
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from garmin_personal_api import GarminPersonalApiClient
from garmin_personal_api.auth import PersonalApiAuthenticator

from .config import chunks, get_data_dir, load_dotenv, parse_range, read_json, write_json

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
    "hydration": ("get_daily_hydration", 28),
    "wellness_activity_summaries": ("get_wellness_activity_summaries", 28),
    "effective_weight_goals": ("get_effective_weight_goals", 180),
}

SNAPSHOT_ENDPOINTS: dict[str, str] = {
    "user_profile_settings": "get_user_profile_settings",
    "heart_rate_zones": "get_heart_rate_zones",
    "activity_types": "get_activity_types",
}

DAILY_DETAIL_ENDPOINTS: dict[str, str] = {
    "daily_sleep": "get_daily_sleep",
    "daily_hrv": "get_daily_hrv",
    "daily_spo2": "get_daily_spo2",
    "daily_heart_rate": "get_daily_heart_rate",
}


_DEFAULT_RECENT_TTL_SEC = 600.0
_DEFAULT_DETAIL_RECENT_TTL_SEC = 900.0
_DEFAULT_SNAPSHOT_TTL_SEC = 43200.0


def _is_fresh_json(path: Path, ttl_sec: float) -> bool:
    """Return True when `path` exists, is non-error JSON, and was modified within `ttl_sec`."""
    if not path.is_file() or ttl_sec <= 0:
        return False
    try:
        st = path.stat()
        if st.st_size <= 2:
            return False
        age = time.time() - st.st_mtime
        if age < 0 or age > ttl_sec:
            return False
    except OSError:
        return False
    existing = read_json(path)
    return existing is not None and not (isinstance(existing, dict) and "error" in existing)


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
        auth_kwargs: dict[str, Any] = {"timeout": 60}
        if os.environ.get("FITNESS_DATA_DIR") or os.environ.get("GARMIN_DATA_DIR"):
            auth_kwargs["bearer_token_cache_file"] = get_data_dir() / "garmin" / ".token_cache.json"
        elif os.environ.get("VERCEL") or not os.access(Path.home(), os.W_OK):
            auth_kwargs["bearer_token_cache_file"] = Path(tempfile.gettempdir()) / "garmin-personal-api" / "bearer_token.json"
        token = PersonalApiAuthenticator(**auth_kwargs).obtain_token(key)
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


def collect_active_garmin_dates(raw_dir: Path) -> dict[str, list[str]]:
    """Derive exact active dates per single-day detail endpoint from synced range chunks."""
    sleep_dates: set[str] = set()
    for p in (raw_dir / "sleep_summaries").glob("*.json") if (raw_dir / "sleep_summaries").is_dir() else []:
        payload = read_json(p)
        if isinstance(payload, list):
            for r in payload:
                if r.get("calendarDate") and r.get("sleepTimeSeconds"):
                    sleep_dates.add(r["calendarDate"])

    hrv_dates: set[str] = set()
    for p in (raw_dir / "hrv_summaries").glob("*.json") if (raw_dir / "hrv_summaries").is_dir() else []:
        payload = read_json(p)
        if isinstance(payload, dict):
            for r in payload.get("hrvSummaries", []):
                if r.get("calendarDate") and (r.get("lastNightAvg") is not None or r.get("weeklyAvg") is not None):
                    hrv_dates.add(r["calendarDate"])

    stress_dates: set[str] = set()
    for p in (raw_dir / "stress").glob("*.json") if (raw_dir / "stress").is_dir() else []:
        payload = read_json(p)
        if isinstance(payload, list):
            for r in payload:
                lvl = (r.get("values") or {}).get("overallStressLevel")
                if r.get("calendarDate") and lvl is not None and lvl >= 0:
                    stress_dates.add(r["calendarDate"])

    hr_dates: set[str] = set()
    for p in (raw_dir / "daily_summaries").glob("*.json") if (raw_dir / "daily_summaries").is_dir() else []:
        payload = read_json(p)
        if isinstance(payload, dict):
            for r in payload.get("data", []):
                if r.get("calendarDate") and (r.get("heartRate") or {}).get("restingValue") is not None:
                    hr_dates.add(r["calendarDate"])

    spo2_dates = sleep_dates | hrv_dates | stress_dates
    return {
        "daily_sleep": sorted(sleep_dates, reverse=True),
        "daily_hrv": sorted(hrv_dates, reverse=True),
        "daily_spo2": sorted(spo2_dates, reverse=True),
        "daily_heart_rate": sorted(hr_dates, reverse=True),
    }


def sync_garmin_daily_details(
    raw_dir: Path,
    pause: float = 0.8,
    budget: int | None = None,
    recent_ttl: float = _DEFAULT_DETAIL_RECENT_TTL_SEC,
    deadline_ts: float | None = None,
) -> dict[str, Any]:
    """Fetch per-day high-resolution Garmin details for active dates only (resumable)."""
    c = get_garmin_client()
    active_map = collect_active_garmin_dates(raw_dir)
    refresh_cutoff = (date.today() - timedelta(days=1)).isoformat()

    fetched = 0
    skipped = 0
    remaining = 0
    timed_out = False

    for ep, method in DAILY_DETAIL_ENDPOINTS.items():
        for d_iso in active_map.get(ep, []):
            target = raw_dir / ep / f"{d_iso}.json"
            if d_iso < refresh_cutoff and _is_fresh_json(target, float("inf")):
                skipped += 1
                continue
            if d_iso >= refresh_cutoff and _is_fresh_json(target, recent_ttl):
                skipped += 1
                continue
            if deadline_ts is not None and time.monotonic() >= deadline_ts:
                timed_out = True
                remaining += 1
                continue
            if budget is not None and fetched >= budget:
                remaining += 1
                continue
            try:
                payload = retry(getattr(c, method), d_iso)
            except Exception as exc:
                payload = {"error": str(exc)[:300]}
            write_json(target, payload)
            fetched += 1
            time.sleep(pause)

    return {"fetched": fetched, "skipped": skipped, "remaining": remaining, "partial": timed_out}


def _slim_garmin_activity(a: dict[str, Any]) -> dict[str, Any]:
    """Extract compact Garmin activity fields including EPOC training load."""
    at = a.get("activityType") or {}
    return {
        "activityId": str(a.get("activityId")) if a.get("activityId") is not None else None,
        "activityName": a.get("activityName"),
        "activityType": at.get("typeKey") if isinstance(at, dict) else at,
        "startTimeLocal": a.get("startTimeLocal"),
        "startTimeGMT": a.get("startTimeGMT"),
        "distance": a.get("distance"),
        "duration": a.get("duration"),
        "movingDuration": a.get("movingDuration"),
        "elevationGain": a.get("elevationGain"),
        "calories": a.get("calories"),
        "averageHR": a.get("averageHR"),
        "maxHR": a.get("maxHR"),
        "avgPower": a.get("avgPower"),
        "normPower": a.get("normPower"),
        "vO2MaxValue": a.get("vO2MaxValue"),
        "activityTrainingLoad": a.get("activityTrainingLoad"),
        "aerobicTrainingEffect": a.get("aerobicTrainingEffect"),
        "anaerobicTrainingEffect": a.get("anaerobicTrainingEffect"),
        "trainingEffectLabel": a.get("trainingEffectLabel"),
        "aerobicTrainingEffectMessage": a.get("aerobicTrainingEffectMessage"),
        "anaerobicTrainingEffectMessage": a.get("anaerobicTrainingEffectMessage"),
    }


def sync_garmin_activities(
    raw_dir: Path,
    pause: float = 0.6,
    full_backfill: bool = False,
    recent_ttl: float = _DEFAULT_RECENT_TTL_SEC,
    force: bool = False,
) -> dict[str, Any]:
    """Incrementally sync Garmin activity summaries (with EPOC training load) without .fit downloads."""
    idx_path = raw_dir / "activities" / "activities_index.json"
    idx = read_json(idx_path, {}) or {}
    acts_map: dict[str, dict[str, Any]] = idx.get("activities") or {}
    already_full = bool(idx.get("full_history_synced"))
    do_full = full_backfill or not already_full
    if not force and not do_full and _is_fresh_json(idx_path, recent_ttl):
        return {
            "pages": 0,
            "fetched_new": 0,
            "total_cached": len(acts_map),
            "full_history_synced": already_full,
            "from_cache": True,
        }

    c = get_garmin_client()

    limit = 100
    start = 0
    fetched_new = 0
    pages = 0
    reached_end = False

    while True:
        batch = retry(lambda s=start, lim=limit: c.search_activities(start=s, limit=lim))
        pages += 1
        if not isinstance(batch, list) or not batch:
            reached_end = True
            break

        page_new = 0
        for a in batch:
            if not isinstance(a, dict) or a.get("activityId") is None:
                continue
            aid = str(a["activityId"])
            if aid not in acts_map:
                page_new += 1
                fetched_new += 1
            acts_map[aid] = _slim_garmin_activity(a)

        if len(batch) < limit:
            reached_end = True
            break
        if not do_full and page_new == 0:
            break

        start += limit
        time.sleep(pause)

    write_json(
        idx_path,
        {
            "updated_at": date.today().isoformat(),
            "full_history_synced": already_full or (do_full and reached_end),
            "activities": acts_map,
        },
    )
    return {
        "pages": pages,
        "fetched_new": fetched_new,
        "total_cached": len(acts_map),
        "full_history_synced": already_full or (do_full and reached_end),
    }


def tool_garmin_sync_health(args: dict[str, Any]) -> dict[str, Any]:
    """Sync all Garmin health, wellness, profile, and targeted daily-detail data."""
    root = get_data_dir(args.get("output_dir"))
    raw_dir = root / "garmin" / "raw"
    pause = float(args.get("pause", 0.8))
    force = bool(args.get("force", False))
    max_seconds = args.get("max_seconds")
    deadline_ts = time.monotonic() + float(max_seconds) if max_seconds is not None and float(max_seconds) > 0 else None
    recent_ttl = 0.0 if force else float(args.get("recent_ttl", _DEFAULT_RECENT_TTL_SEC))
    detail_ttl = 0.0 if force else float(args.get("detail_recent_ttl", _DEFAULT_DETAIL_RECENT_TTL_SEC))
    snapshot_ttl = 0.0 if force else float(args.get("snapshot_ttl", _DEFAULT_SNAPSHOT_TTL_SEC))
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
    partial = False

    for name, (method, days) in HEALTH_RANGE_ENDPOINTS.items():
        for cs, ce in chunks(start, today, days):
            target = raw_dir / name / f"{cs.isoformat()}_{ce.isoformat()}.json"
            if ce < refresh_cutoff and _is_fresh_json(target, float("inf")):
                skipped += 1
                continue
            if ce >= refresh_cutoff and _is_fresh_json(target, recent_ttl):
                skipped += 1
                continue
            if deadline_ts is not None and time.monotonic() >= deadline_ts:
                partial = True
                break
            try:
                payload = retry(getattr(c, method), cs.isoformat(), ce.isoformat())
            except Exception as exc:
                payload = {"error": str(exc)[:300]}
            write_json(target, payload)
            fetched += 1
            time.sleep(pause)
        if partial:
            break

    # Profile / HR zones / activity types snapshots (cached up to snapshot_ttl)
    for snap_name, method in SNAPSHOT_ENDPOINTS.items():
        snap_target = raw_dir / snap_name / "latest.json"
        if _is_fresh_json(snap_target, snapshot_ttl):
            skipped += 1
            continue
        if deadline_ts is not None and time.monotonic() >= deadline_ts:
            partial = True
            break
        try:
            write_json(snap_target, retry(getattr(c, method)))
            fetched += 1
        except Exception as exc:
            write_json(snap_target, {"error": str(exc)[:300]})
        time.sleep(pause)

    # Latest fitness age snapshot (single-date endpoint)
    fa_target = raw_dir / "fitness_age" / f"{today.isoformat()}.json"
    if _is_fresh_json(fa_target, recent_ttl):
        skipped += 1
    elif deadline_ts is not None and time.monotonic() >= deadline_ts:
        partial = True
    else:
        try:
            write_json(fa_target, retry(c.get_fitness_age, today.isoformat()))
            fetched += 1
        except Exception as exc:
            write_json(fa_target, {"error": str(exc)[:300]})

    detail_res: dict[str, Any] = {"fetched": 0, "skipped": 0, "remaining": 0, "partial": False}
    if args.get("include_daily_details", True):
        budget_arg = args.get("daily_detail_budget")
        budget = int(budget_arg) if budget_arg is not None else None
        detail_res = sync_garmin_daily_details(
            raw_dir,
            pause=pause,
            budget=budget,
            recent_ttl=detail_ttl,
            deadline_ts=deadline_ts,
        )

    act_res = {"pages": 0, "fetched_new": 0, "total_cached": 0, "full_history_synced": False}
    if args.get("include_activities", True) and not (deadline_ts is not None and time.monotonic() >= deadline_ts):
        act_res = sync_garmin_activities(raw_dir, pause=pause, recent_ttl=recent_ttl, force=force)
    elif args.get("include_activities", True):
        partial = True

    return {
        "source": "garmin_health",
        "output_dir": str(root / "garmin"),
        "range": {"start": start.isoformat(), "end": today.isoformat()},
        "health_chunks_fetched": fetched,
        "health_chunks_skipped_cached": skipped,
        "daily_details_fetched": detail_res["fetched"],
        "daily_details_skipped_cached": detail_res["skipped"],
        "daily_details_remaining": detail_res["remaining"],
        "activities_fetched_new": act_res["fetched_new"],
        "activities_total_cached": act_res["total_cached"],
        "partial": bool(partial or detail_res.get("partial") or detail_res.get("remaining", 0) > 0),
    }
