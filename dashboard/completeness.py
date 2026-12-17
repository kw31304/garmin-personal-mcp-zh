"""Local vs Garmin & Strava data completeness auditing and remote comparison."""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from garmin_personal_mcp.config import read_json
from garmin_personal_mcp.garmin_client import collect_active_garmin_dates, get_garmin_client, retry
from garmin_personal_mcp.strava_client import StravaClient, StravaRateLimiter, slim_strava_activity


def _parse_chunk_dates(filename: str) -> tuple[str | None, str | None]:
    stem = filename[:-5] if filename.endswith(".json") else filename
    if "_" in stem:
        a, _, b = stem.partition("_")
        if len(a) == 10 and len(b) == 10:
            return a, b
    if len(stem) == 10:
        return stem, stem
    return None, None


def audit_garmin_raw(data_dir: Path, today: date) -> dict[str, Any]:
    """Inspect local Garmin raw chunks and calculate per-category date completeness."""
    raw_dir = data_dir / "garmin" / "raw"
    endpoints_meta = [
        ("sleep_summaries", "睡眠紀錄", "daily"),
        ("hrv_summaries", "HRV 夜間均值", "daily"),
        ("body_battery", "Body Battery", "daily"),
        ("daily_summaries", "每日摘要（靜止心率/壓力）", "daily"),
        ("steps", "每日步數", "daily"),
        ("stress", "每日壓力明細", "daily"),
        ("weight", "體重與體脂", "sparse"),
        ("vo2_max", "VO2 Max", "sparse"),
        ("hydration", "飲水與補水紀錄", "sparse"),
        ("wellness_activity_summaries", "健康活動摘要", "sparse"),
        ("activities", "運動負荷 EPOC 摘要", "sparse"),
        ("effective_weight_goals", "體重目標", "sparse"),
        ("fitness_age", "體能年齡", "snapshot"),
        ("heart_rate_zones", "心率區間設定", "snapshot"),
        ("user_profile_settings", "個人設定檔", "snapshot"),
        ("activity_types", "運動類型代碼表", "snapshot"),
        ("daily_sleep", "逐晚睡眠時間軸明細", "detail"),
        ("daily_hrv", "夜間 5 分鐘 HRV 曲線", "detail"),
        ("daily_spo2", "全天 SpO2 血氧明細", "detail"),
        ("daily_heart_rate", "全天心率時間軸明細", "detail"),
    ]

    dates_map: dict[str, set[str]] = {k: set() for k, _, _ in endpoints_meta}
    file_counts: dict[str, int] = {}
    error_chunks: list[dict[str, Any]] = []

    for ep, _, _ in endpoints_meta:
        folder = raw_dir / ep
        if not folder.is_dir():
            file_counts[ep] = 0
            continue
        files = sorted(folder.glob("*.json"))
        file_counts[ep] = len(files)
        sentinel = object()
        for p in files:
            payload = read_json(p, default=sentinel)
            if payload is sentinel or (isinstance(payload, dict) and "error" in payload):
                cs, ce = _parse_chunk_dates(p.name)
                error_chunks.append({
                    "endpoint": ep,
                    "file": p.name,
                    "start": cs,
                    "end": ce,
                    "error": payload.get("error") if isinstance(payload, dict) else "invalid_json",
                })
                continue
            if payload is None:
                continue

            if ep == "sleep_summaries" and isinstance(payload, list):
                for r in payload:
                    if r.get("calendarDate") and r.get("sleepTimeSeconds"):
                        dates_map[ep].add(r["calendarDate"])
            elif ep == "hrv_summaries" and isinstance(payload, dict):
                for r in payload.get("hrvSummaries", []):
                    if r.get("calendarDate") and (r.get("lastNightAvg") is not None or r.get("weeklyAvg") is not None):
                        dates_map[ep].add(r["calendarDate"])
            elif ep == "body_battery" and isinstance(payload, list):
                for r in payload:
                    vals = [v[1] for v in (r.get("bodyBatteryValuesArray") or []) if len(v) > 1 and v[1] is not None]
                    if r.get("date") and vals:
                        dates_map[ep].add(r["date"])
            elif ep == "daily_summaries" and isinstance(payload, dict):
                for r in payload.get("data", []):
                    if r.get("calendarDate"):
                        dates_map[ep].add(r["calendarDate"])
            elif ep == "steps" and isinstance(payload, list):
                for r in payload:
                    if r.get("calendarDate") and r.get("totalSteps") is not None:
                        dates_map[ep].add(r["calendarDate"])
            elif ep == "stress" and isinstance(payload, list):
                for r in payload:
                    vals = r.get("values") or {}
                    lvl = vals.get("overallStressLevel")
                    if r.get("calendarDate") and lvl is not None and lvl >= 0:
                        dates_map[ep].add(r["calendarDate"])
            elif ep == "weight" and isinstance(payload, dict):
                for r in payload.get("dailyWeightSummaries", []):
                    if r.get("summaryDate") and (r.get("latestWeight") or {}).get("weight"):
                        dates_map[ep].add(r["summaryDate"])
            elif ep == "vo2_max" and isinstance(payload, list):
                for item in payload:
                    if not isinstance(item, dict):
                        continue
                    for k in ("cycling", "running", "generic"):
                        sub = item.get(k)
                        if isinstance(sub, dict) and sub.get("calendarDate") and sub.get("vo2MaxPreciseValue"):
                            dates_map[ep].add(sub["calendarDate"])
            elif ep == "fitness_age" and isinstance(payload, dict) and "fitnessAge" in payload:
                cs, _ = _parse_chunk_dates(p.name)
                if cs:
                    dates_map[ep].add(cs)
            elif ep == "hydration" and isinstance(payload, list):
                for r in payload:
                    if r.get("calendarDate") and r.get("valueInML") is not None:
                        dates_map[ep].add(r["calendarDate"])
            elif ep == "wellness_activity_summaries" and isinstance(payload, list):
                for r in payload:
                    d = (r.get("startTimeLocal") or r.get("calendarDate") or "")[:10]
                    if d:
                        dates_map[ep].add(d)
            elif ep == "activities" and isinstance(payload, dict):
                for r in (payload.get("activities") or {}).values():
                    if isinstance(r, dict):
                        d = str(r.get("startTimeLocal") or r.get("startTimeGMT") or "")[:10]
                        if d:
                            dates_map[ep].add(d)
            elif ep in ("heart_rate_zones", "user_profile_settings", "activity_types"):
                dates_map[ep].add(today.isoformat())
            elif ep in ("daily_sleep", "daily_hrv", "daily_spo2", "daily_heart_rate"):
                cs, _ = _parse_chunk_dates(p.name)
                if cs and payload:
                    dates_map[ep].add(cs)

    all_daily_dates: set[str] = set()
    for ep, _, kind in endpoints_meta:
        if kind == "daily":
            all_daily_dates.update(dates_map[ep])

    earliest = min(all_daily_dates) if all_daily_dates else None
    latest = max(all_daily_dates) if all_daily_dates else None
    span_days = ((today - date.fromisoformat(earliest)).days + 1) if earliest else 0
    recent_30_dates = [(today - timedelta(days=i)).isoformat() for i in range(29, -1, -1)]
    recent_30_set = set(recent_30_dates)

    err_count_by_ep = Counter(e["endpoint"] for e in error_chunks)
    categories = []
    for ep, label, kind in endpoints_meta:
        ds = sorted(dates_map[ep])
        ep_earliest = ds[0] if ds else None
        ep_latest = ds[-1] if ds else None
        lag = (today - date.fromisoformat(ep_latest)).days if ep_latest else None
        r30_valid = len(dates_map[ep] & recent_30_set)
        r30_missing = [d for d in recent_30_dates if d not in dates_map[ep]] if kind == "daily" else []
        categories.append({
            "endpoint": ep,
            "label": label,
            "kind": kind,
            "valid_days": len(ds),
            "span_days": span_days if kind == "daily" else None,
            "pct_span": round(len(ds) / span_days * 100, 1) if (kind == "daily" and span_days > 0) else None,
            "recent_30_valid": r30_valid if kind == "daily" else None,
            "pct_30d": round(r30_valid / 30 * 100, 1) if kind == "daily" else None,
            "recent_30_missing": r30_missing[-10:],
            "earliest": ep_earliest,
            "latest": ep_latest,
            "lag_days": lag,
            "chunk_files": file_counts.get(ep, 0),
            "error_chunks": err_count_by_ep.get(ep, 0),
        })

    active_detail_map = collect_active_garmin_dates(raw_dir)
    daily_details_missing = sum(
        1
        for ep, d_list in active_detail_map.items()
        for d_iso in d_list
        if not (raw_dir / ep / f"{d_iso}.json").is_file()
    )

    return {
        "data_dir": str(data_dir / "garmin"),
        "earliest_date": earliest,
        "latest_date": latest,
        "span_days": span_days,
        "total_chunk_files": sum(file_counts.values()),
        "total_error_chunks": len(error_chunks),
        "daily_details_missing": daily_details_missing,
        "error_chunks": error_chunks[:20],
        "categories": categories,
    }


def audit_strava_local(data_dir: Path, today: date) -> dict[str, Any]:
    """Compare local Strava index & details against cached official athlete stats."""
    strava_dir = data_dir / "strava"
    idx = read_json(strava_dir / "activities_index.json", {}) or {}
    acts_map: dict[str, dict[str, Any]] = idx.get("activities") or {}
    acts = list(acts_map.values())
    acts.sort(key=lambda a: a.get("start_date_local") or a.get("start_date") or "", reverse=True)

    profile_doc = read_json(strava_dir / "athlete_profile.json", {}) or {}
    stats = profile_doc.get("stats") or {}

    sport_counts = Counter((a.get("sport_type") or a.get("type") or "Other") for a in acts)
    local_ride_only = sport_counts.get("Ride", 0)
    local_ride_all = local_ride_only + sport_counts.get("VirtualRide", 0) + sport_counts.get("GravelRide", 0)
    local_run = sport_counts.get("Run", 0) + sport_counts.get("TrailRun", 0) + sport_counts.get("VirtualRun", 0)
    local_swim = sport_counts.get("Swim", 0)

    off_ride = ((stats.get("all_ride_totals") or {}).get("count"))
    off_run = ((stats.get("all_run_totals") or {}).get("count"))
    off_swim = ((stats.get("all_swim_totals") or {}).get("count"))
    off_core_total = (
        (off_ride or 0) + (off_run or 0) + (off_swim or 0)
        if any(v is not None for v in (off_ride, off_run, off_swim))
        else None
    )

    detail_dir = strava_dir / "activities"
    cached_detail_ids: set[str] = set()
    if detail_dir.is_dir():
        for p in detail_dir.glob("*/detail.json"):
            if p.stat().st_size > 2:
                cached_detail_ids.add(p.parent.name)

    missing_details = [
        slim_strava_activity(a)
        for a in acts
        if str(a.get("id")) not in cached_detail_ids
    ]

    dates = [
        (a.get("start_date_local") or a.get("start_date") or "")[:10]
        for a in acts
        if (a.get("start_date_local") or a.get("start_date"))
    ]
    latest_act_date = max(dates) if dates else None
    earliest_act_date = min(dates) if dates else None
    last_synced_ts = float(idx.get("last_synced_at") or 0)
    last_synced_iso = (
        datetime.fromtimestamp(last_synced_ts, tz=timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")
        if last_synced_ts > 0
        else None
    )

    limiter = StravaRateLimiter(strava_dir / "rate_limit.json")
    total_acts = len(acts)
    details_cached = len(cached_detail_ids & set(acts_map.keys()))

    return {
        "data_dir": str(strava_dir),
        "cached_activities": total_acts,
        "full_history_synced": bool(idx.get("full_history_synced", False)),
        "last_synced_at": last_synced_iso,
        "earliest_date": earliest_act_date,
        "latest_date": latest_act_date,
        "lag_days": (today - date.fromisoformat(latest_act_date)).days if latest_act_date else None,
        "sport_counts": dict(sport_counts.most_common()),
        "official_stats_compare": {
            "official_ride": off_ride,
            "local_ride_only": local_ride_only,
            "local_ride_all": local_ride_all,
            "official_run": off_run,
            "local_run": local_run,
            "official_swim": off_swim,
            "local_swim": local_swim,
            "official_core_total": off_core_total,
            "local_all_sports_total": total_acts,
            "note": "Strava 官方 stats 僅合計 Ride / Run / Swim；本機活動清單另包含 VirtualRide 等細分運動種類。",
        },
        "details_cached": details_cached,
        "details_missing": max(0, total_acts - details_cached),
        "details_pct": round(details_cached / total_acts * 100, 1) if total_acts > 0 else 0.0,
        "missing_details_preview": missing_details[:15],
        "rate_limit": limiter.snapshot(),
    }


def compute_completeness(data_dir: Path, today: date | None = None) -> dict[str, Any]:
    """Compute unified Garmin + Strava local data completeness snapshot."""
    t = today or date.today()
    return {
        "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "garmin": audit_garmin_raw(data_dir, t),
        "strava": audit_strava_local(data_dir, t),
    }


def compare_with_remote(data_dir: Path) -> dict[str, Any]:
    """Perform a lightweight live check against Strava & Garmin remote APIs."""
    today = date.today()
    local = compute_completeness(data_dir, today)
    result: dict[str, Any] = {
        "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "strava_remote": {},
        "garmin_remote": {},
    }

    # Strava lightweight check (stats + page 1 top 30)
    try:
        sc = StravaClient(data_dir=data_dir)
        info = sc.get_athlete_and_stats(force_refresh=True)
        remote_top = sc.get("/athlete/activities", params={"per_page": 30, "page": 1})
        local_idx = (sc.load_index().get("activities") or {})
        missing_on_local = [
            slim_strava_activity(a)
            for a in (remote_top or [])
            if str(a.get("id")) not in local_idx
        ]
        stats = info.get("stats") or {}
        off_total = (
            ((stats.get("all_ride_totals") or {}).get("count") or 0)
            + ((stats.get("all_run_totals") or {}).get("count") or 0)
            + ((stats.get("all_swim_totals") or {}).get("count") or 0)
        )
        result["strava_remote"] = {
            "ok": True,
            "official_core_total": off_total,
            "local_total": len(local_idx),
            "new_activities_missing_locally": len(missing_on_local),
            "missing_preview": missing_on_local[:10],
            "remote_latest": slim_strava_activity(remote_top[0]) if remote_top else None,
            "rate_limit": sc.limiter.snapshot(),
        }
    except Exception as exc:
        result["strava_remote"] = {"ok": False, "error": str(exc)}

    # Garmin lightweight check (last 5 days sleep, steps, hrv)
    try:
        gc = get_garmin_client()
        start_5 = (today - timedelta(days=4)).isoformat()
        end_iso = today.isoformat()
        sleep_rows = retry(gc.get_daily_sleep_summaries, start_5, end_iso) or []
        step_rows = retry(gc.get_daily_steps, start_5, end_iso) or []
        hrv_resp = retry(gc.get_daily_hrv_summaries, start_5, end_iso) or {}

        remote_sleep_dates = sorted(r["calendarDate"] for r in sleep_rows if r.get("sleepTimeSeconds") and r.get("calendarDate"))
        remote_step_dates = sorted(r["calendarDate"] for r in step_rows if r.get("totalSteps") is not None and r.get("calendarDate"))
        remote_hrv_dates = sorted(r["calendarDate"] for r in hrv_resp.get("hrvSummaries", []) if r.get("calendarDate") and r.get("lastNightAvg") is not None)

        local_cats = {c["endpoint"]: c for c in local["garmin"]["categories"]}
        local_sleep_latest = local_cats["sleep_summaries"]["latest"]
        local_step_latest = local_cats["steps"]["latest"]
        local_hrv_latest = local_cats["hrv_summaries"]["latest"]

        unsynced = []
        if remote_sleep_dates and (not local_sleep_latest or remote_sleep_dates[-1] > local_sleep_latest):
            unsynced.append(f"睡眠最新遠端為 {remote_sleep_dates[-1]}（本機 {local_sleep_latest or '無'}）")
        if remote_step_dates and (not local_step_latest or remote_step_dates[-1] > local_step_latest):
            unsynced.append(f"步數最新遠端為 {remote_step_dates[-1]}（本機 {local_step_latest or '無'}）")
        if remote_hrv_dates and (not local_hrv_latest or remote_hrv_dates[-1] > local_hrv_latest):
            unsynced.append(f"HRV 最新遠端為 {remote_hrv_dates[-1]}（本機 {local_hrv_latest or '無'}）")

        result["garmin_remote"] = {
            "ok": True,
            "checked_range": f"{start_5} ~ {end_iso}",
            "remote_latest": {
                "sleep": remote_sleep_dates[-1] if remote_sleep_dates else None,
                "steps": remote_step_dates[-1] if remote_step_dates else None,
                "hrv": remote_hrv_dates[-1] if remote_hrv_dates else None,
            },
            "local_latest": {
                "sleep": local_sleep_latest,
                "steps": local_step_latest,
                "hrv": local_hrv_latest,
            },
            "unsynced_notices": unsynced,
            "in_sync": len(unsynced) == 0,
        }
    except Exception as exc:
        result["garmin_remote"] = {"ok": False, "error": str(exc)}

    return result
