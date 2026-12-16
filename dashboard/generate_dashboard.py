#!/usr/bin/env python3
"""Generate a mobile-friendly, single-file Garmin + Strava integrated HTML dashboard."""
from __future__ import annotations

import json
import statistics
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

_DASH_DIR = Path(__file__).resolve().parent
_SRC_DIR = _DASH_DIR.parent / "src"
for _p in (str(_DASH_DIR), str(_SRC_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from completeness import compute_completeness
from garmin_personal_mcp.config import fmt_duration, get_data_dir, read_json
from garmin_personal_mcp.strava_client import LABELS, RUN_SPORT_TYPES, TARGETS, slim_strava_activity


def _load_garmin_chunks(raw_dir: Path, subdir: str) -> list[Any]:
    folder = raw_dir / subdir
    if not folder.is_dir():
        return []
    out: list[Any] = []
    for p in sorted(folder.glob("*.json")):
        payload = read_json(p)
        if payload is not None:
            out.append(payload)
    return out


def aggregate_strava(data_dir: Path, today: date) -> dict[str, Any]:
    """Aggregate Strava activity summaries into compact dashboard payloads."""
    strava_dir = data_dir / "strava"
    idx = read_json(strava_dir / "activities_index.json", {}) or {}
    acts_map = idx.get("activities") or {}
    acts = list(acts_map.values())
    acts.sort(key=lambda a: a.get("start_date_local") or a.get("start_date") or "", reverse=True)

    profile_doc = read_json(strava_dir / "athlete_profile.json", {}) or {}
    athlete = profile_doc.get("athlete") or {}
    stats = profile_doc.get("stats") or {}

    def act_date(a: dict[str, Any]) -> str:
        return (a.get("start_date_local") or a.get("start_date") or "")[:10]

    def window_summary(days: int) -> dict[str, Any]:
        start_iso = (today - timedelta(days=days - 1)).isoformat()
        end_iso = today.isoformat()
        sub = [a for a in acts if start_iso <= act_date(a) <= end_iso]
        return {
            "days": days,
            "range": f"{start_iso} ~ {end_iso}",
            "count": len(sub),
            "hours": round(sum((a.get("moving_time") or 0) for a in sub) / 3600, 1),
            "km": round(sum((a.get("distance") or 0) for a in sub) / 1000, 1),
            "elevation_m": int(round(sum((a.get("total_elevation_gain") or 0) for a in sub))),
        }

    # 90-day sport share
    start_90 = (today - timedelta(days=89)).isoformat()
    end_iso = today.isoformat()
    sub_90 = [a for a in acts if start_90 <= act_date(a) <= end_iso]
    sec_by_sport: dict[str, float] = defaultdict(float)
    cnt_by_sport: dict[str, int] = defaultdict(int)
    for a in sub_90:
        sp = a.get("sport_type") or a.get("type") or "Other"
        sec_by_sport[sp] += float(a.get("moving_time") or 0)
        cnt_by_sport[sp] += 1
    total_90_sec = sum(sec_by_sport.values())
    sport_share_90 = [
        {
            "type": sp,
            "count": cnt_by_sport[sp],
            "hours": round(sec / 3600, 1),
            "pct": round(sec / total_90_sec * 100, 1) if total_90_sec > 0 else 0.0,
        }
        for sp, sec in sorted(sec_by_sport.items(), key=lambda kv: -kv[1])
    ]

    # Per-sport lifetime records
    by_type_all: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for a in acts:
        by_type_all[a.get("sport_type") or a.get("type") or "Other"].append(a)

    sport_records = []
    for sp, rows in sorted(by_type_all.items(), key=lambda kv: -len(kv[1])):
        longest_dist = max(rows, key=lambda a: a.get("distance") or 0)
        biggest_climb = max(rows, key=lambda a: a.get("total_elevation_gain") or 0)
        longest_time = max(rows, key=lambda a: a.get("moving_time") or 0)
        sport_records.append({
            "type": sp,
            "count": len(rows),
            "hours": round(sum((a.get("moving_time") or 0) for a in rows) / 3600, 1),
            "km": round(sum((a.get("distance") or 0) for a in rows) / 1000, 1),
            "elevation_m": int(round(sum((a.get("total_elevation_gain") or 0) for a in rows))),
            "longest_dist": slim_strava_activity(longest_dist),
            "biggest_climb": slim_strava_activity(biggest_climb),
            "longest_time": slim_strava_activity(longest_time),
        })

    # Cycling highlight (primary sport) & running personal bests
    rides = [a for a in acts if (a.get("sport_type") or a.get("type") or "") in {"Ride", "VirtualRide", "GravelRide"}]
    ride_highlights = None
    if rides:
        longest_ride = max(rides, key=lambda a: a.get("distance") or 0)
        biggest_ride_climb = max(rides, key=lambda a: a.get("total_elevation_gain") or 0)
        fastest_100k_cand = [a for a in rides if 95000 <= (a.get("distance") or 0) <= 108000 and (a.get("moving_time") or 0) > 0]
        fastest_100k = min(fastest_100k_cand, key=lambda a: a["moving_time"] / a["distance"]) if fastest_100k_cand else None
        ride_highlights = {
            "total_count": len(rides),
            "total_km": round(sum((a.get("distance") or 0) for a in rides) / 1000, 1),
            "total_hours": round(sum((a.get("moving_time") or 0) for a in rides) / 3600, 1),
            "total_elevation_m": int(round(sum((a.get("total_elevation_gain") or 0) for a in rides))),
            "longest_ride": slim_strava_activity(longest_ride),
            "biggest_climb": slim_strava_activity(biggest_ride_climb),
            "fastest_100k": slim_strava_activity(fastest_100k) if fastest_100k else None,
        }

    runs = [
        a for a in acts
        if (a.get("sport_type") or a.get("type") or "") in RUN_SPORT_TYPES
        and (a.get("distance") or 0) > 500
        and (a.get("moving_time") or 0) > 0
    ]
    run_pbs = []
    for target in TARGETS:
        tol = 0.04 if target >= 21097 else 0.03
        cand = [a for a in runs if abs((a.get("distance") or 0) - target) <= target * tol]
        cand.sort(key=lambda a: a["moving_time"] / a["distance"])
        run_pbs.append({
            "label": LABELS[target],
            "best": slim_strava_activity(cand[0]) if cand else None,
        })

    # Weekly volume (last 12 ISO weeks, Monday-start)
    cur_monday = today - timedelta(days=today.weekday())
    weekly_buckets = {}
    weekly_order = []
    for i in range(11, -1, -1):
        wk_start = cur_monday - timedelta(days=i * 7)
        key = wk_start.isoformat()
        weekly_order.append(key)
        weekly_buckets[key] = {"label": wk_start.strftime("%m/%d"), "week_start": key, "hours": 0.0, "km": 0.0, "count": 0}
    for a in acts:
        d_str = act_date(a)
        if not d_str:
            continue
        try:
            d_obj = date.fromisoformat(d_str)
        except ValueError:
            continue
        wk_key = (d_obj - timedelta(days=d_obj.weekday())).isoformat()
        if wk_key in weekly_buckets:
            b = weekly_buckets[wk_key]
            b["hours"] = round(b["hours"] + (a.get("moving_time") or 0) / 3600, 2)
            b["km"] = round(b["km"] + (a.get("distance") or 0) / 1000, 1)
            b["count"] += 1

    # Monthly volume (last 12 months)
    monthly_order = []
    monthly_buckets = {}
    y, m = today.year, today.month
    for _ in range(12):
        key = f"{y:04d}-{m:02d}"
        monthly_order.append(key)
        monthly_buckets[key] = {"label": f"{m}月", "month": key, "hours": 0.0, "km": 0.0, "count": 0}
        m -= 1
        if m == 0:
            m = 12
            y -= 1
    monthly_order.reverse()
    for a in acts:
        mk = act_date(a)[:7]
        if mk in monthly_buckets:
            b = monthly_buckets[mk]
            b["hours"] = round(b["hours"] + (a.get("moving_time") or 0) / 3600, 2)
            b["km"] = round(b["km"] + (a.get("distance") or 0) / 1000, 1)
            b["count"] += 1

    # Full-history daily calendar map for training calendar
    calendar_by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for a in acts:
        d_str = act_date(a)
        if d_str:
            calendar_by_date[d_str].append(slim_strava_activity(a))

    # Daily workout map for last 30 days
    daily_workouts: dict[str, dict[str, Any]] = defaultdict(lambda: {"hours": 0.0, "km": 0.0, "count": 0, "suffer": 0.0})
    start_30 = (today - timedelta(days=29)).isoformat()
    for a in acts:
        d_str = act_date(a)
        if start_30 <= d_str <= end_iso:
            dw = daily_workouts[d_str]
            dw["hours"] = round(dw["hours"] + (a.get("moving_time") or 0) / 3600, 2)
            dw["km"] = round(dw["km"] + (a.get("distance") or 0) / 1000, 1)
            dw["count"] += 1
            dw["suffer"] = round(dw["suffer"] + float(a.get("suffer_score") or 0), 1)

    return {
        "athlete": athlete,
        "official_stats": stats,
        "total_activities": len(acts),
        "earliest_date": act_date(acts[-1]) if acts else None,
        "latest_date": act_date(acts[0]) if acts else None,
        "windows": [window_summary(7), window_summary(30), window_summary(90)],
        "sport_share_90d": {"range": f"{start_90} ~ {end_iso}", "items": sport_share_90},
        "ride_highlights": ride_highlights,
        "run_pbs": run_pbs,
        "sport_records": sport_records,
        "weekly_12": [weekly_buckets[k] for k in weekly_order],
        "monthly_12": [monthly_buckets[k] for k in monthly_order],
        "recent_10": [slim_strava_activity(a) for a in acts[:10]],
        "daily_30": dict(daily_workouts),
        "calendar_by_date": dict(calendar_by_date),
    }


def aggregate_garmin(data_dir: Path, today: date) -> dict[str, Any]:
    """Aggregate Garmin health raw chunks into compact dashboard payloads."""
    raw_dir = data_dir / "garmin" / "raw"

    # Sleep
    sleep_by_date: dict[str, dict[str, Any]] = {}
    for chunk in _load_garmin_chunks(raw_dir, "sleep_summaries"):
        if not isinstance(chunk, list):
            continue
        for r in chunk:
            d = r.get("calendarDate")
            secs = r.get("sleepTimeSeconds")
            if d and secs:
                sleep_by_date[d] = {
                    "date": d,
                    "hours": round(secs / 3600, 2),
                    "score": (r.get("sleepScores") or {}).get("overall", {}).get("value"),
                    "deep_h": round((r.get("deepSleepSeconds") or 0) / 3600, 2),
                    "rem_h": round((r.get("remSleepSeconds") or 0) / 3600, 2),
                    "light_h": round((r.get("lightSleepSeconds") or 0) / 3600, 2),
                }

    this_month_prefix = today.strftime("%Y-%m")
    prev_m_last = today.replace(day=1) - timedelta(days=1)
    prev_month_prefix = prev_m_last.strftime("%Y-%m")

    def sleep_stats(rows: list[dict[str, Any]]) -> dict[str, Any] | None:
        if not rows:
            return None
        scores = [r["score"] for r in rows if r["score"] is not None]
        return {
            "nights": len(rows),
            "avg_hours": round(statistics.mean(r["hours"] for r in rows), 2),
            "avg_score": round(statistics.mean(scores), 1) if scores else None,
            "deep_h": round(statistics.mean(r["deep_h"] for r in rows), 2),
            "rem_h": round(statistics.mean(r["rem_h"] for r in rows), 2),
            "light_h": round(statistics.mean(r["light_h"] for r in rows), 2),
        }

    start_30 = (today - timedelta(days=29)).isoformat()
    end_iso = today.isoformat()
    sleep_30_rows = [sleep_by_date[d] for d in sorted(sleep_by_date) if start_30 <= d <= end_iso]
    sleep_this_m = [v for d, v in sleep_by_date.items() if d.startswith(this_month_prefix)]
    sleep_prev_m = [v for d, v in sleep_by_date.items() if d.startswith(prev_month_prefix)]

    # HRV
    hrv_by_date: dict[str, dict[str, Any]] = {}
    for chunk in _load_garmin_chunks(raw_dir, "hrv_summaries"):
        rows = chunk.get("hrvSummaries", []) if isinstance(chunk, dict) else []
        for r in rows:
            d = r.get("calendarDate")
            if d:
                hrv_by_date[d] = {
                    "last_night": r.get("lastNightAvg"),
                    "weekly_avg": r.get("weeklyAvg"),
                    "status": r.get("status"),
                }

    # Body Battery
    bb_by_date: dict[str, dict[str, Any]] = {}
    for chunk in _load_garmin_chunks(raw_dir, "body_battery"):
        if not isinstance(chunk, list):
            continue
        for r in chunk:
            d = r.get("date")
            vals = [v[1] for v in (r.get("bodyBatteryValuesArray") or []) if len(v) > 1 and v[1] is not None]
            if d and vals:
                bb_by_date[d] = {"high": max(vals), "low": min(vals)}

    # Daily summaries (resting HR + stress)
    rhr_by_date: dict[str, int] = {}
    stress_by_date: dict[str, int] = {}
    for chunk in _load_garmin_chunks(raw_dir, "daily_summaries"):
        rows = chunk.get("data", []) if isinstance(chunk, dict) else []
        for r in rows:
            d = r.get("calendarDate")
            if not d:
                continue
            rhr = (r.get("heartRate") or {}).get("restingValue")
            st = (r.get("stress") or {}).get("avgLevel")
            if rhr is not None:
                rhr_by_date[d] = rhr
            if st is not None and st >= 0:
                stress_by_date[d] = st

    # Steps
    steps_by_date: dict[str, dict[str, Any]] = {}
    for chunk in _load_garmin_chunks(raw_dir, "steps"):
        if not isinstance(chunk, list):
            continue
        for r in chunk:
            d = r.get("calendarDate")
            if d:
                steps_by_date[d] = {
                    "steps": r.get("totalSteps"),
                    "goal": r.get("stepGoal"),
                }

    # Build 30-day aligned series
    days_30 = []
    for i in range(29, -1, -1):
        d_iso = (today - timedelta(days=i)).isoformat()
        sl = sleep_by_date.get(d_iso) or {}
        hv = hrv_by_date.get(d_iso) or {}
        bb = bb_by_date.get(d_iso) or {}
        st = steps_by_date.get(d_iso) or {}
        days_30.append({
            "date": d_iso,
            "label": d_iso[5:],
            "sleep_h": sl.get("hours"),
            "sleep_score": sl.get("score"),
            "hrv": hv.get("last_night"),
            "hrv_status": hv.get("status"),
            "bb_high": bb.get("high"),
            "bb_low": bb.get("low"),
            "resting_hr": rhr_by_date.get(d_iso),
            "stress": stress_by_date.get(d_iso),
            "steps": st.get("steps"),
            "step_goal": st.get("goal"),
        })

    # Weight
    weight_by_date: dict[str, dict[str, Any]] = {}
    for chunk in _load_garmin_chunks(raw_dir, "weight"):
        rows = chunk.get("dailyWeightSummaries", []) if isinstance(chunk, dict) else []
        for r in rows:
            d = r.get("summaryDate")
            lw = r.get("latestWeight") or {}
            if d and lw.get("weight"):
                weight_by_date[d] = {
                    "date": d,
                    "kg": round(lw["weight"] / 1000, 1),
                    "bmi": round(lw["bmi"], 1) if lw.get("bmi") else None,
                    "body_fat_pct": round(lw["bodyFat"], 1) if lw.get("bodyFat") else None,
                }
    weight_list = [weight_by_date[d] for d in sorted(weight_by_date)]

    # VO2 Max
    vo2_entries: dict[tuple[str, str], dict[str, Any]] = {}
    for chunk in _load_garmin_chunks(raw_dir, "vo2_max"):
        if not isinstance(chunk, list):
            continue
        for item in chunk:
            if not isinstance(item, dict):
                continue
            for key in ("cycling", "running", "generic"):
                sub = item.get(key)
                if isinstance(sub, dict) and sub.get("calendarDate") and sub.get("vo2MaxPreciseValue"):
                    sport = sub.get("sport") or key.upper()
                    vo2_entries[(sub["calendarDate"], sport)] = {
                        "date": sub["calendarDate"],
                        "sport": sport,
                        "value": round(float(sub["vo2MaxPreciseValue"]), 1),
                    }
    vo2_list = sorted(vo2_entries.values(), key=lambda x: x["date"])

    # Hydration
    hydration_by_date: dict[str, int] = {}
    for chunk in _load_garmin_chunks(raw_dir, "hydration"):
        if not isinstance(chunk, list):
            continue
        for r in chunk:
            d = r.get("calendarDate")
            if d and r.get("valueInML") is not None:
                hydration_by_date[d] = int(round(float(r["valueInML"])))

    # Fitness Age
    fa_chunks = _load_garmin_chunks(raw_dir, "fitness_age")
    fitness_age = None
    if fa_chunks and isinstance(fa_chunks[-1], dict) and "fitnessAge" in fa_chunks[-1]:
        fa = fa_chunks[-1]
        fitness_age = {
            "chronological_age": fa.get("chronologicalAge"),
            "fitness_age": round(float(fa["fitnessAge"]), 1) if fa.get("fitnessAge") is not None else None,
            "achievable_age": round(float(fa["achievableFitnessAge"]), 1) if fa.get("achievableFitnessAge") is not None else None,
        }

    # Full-history per-date health map for Training Calendar
    vo2_by_date = {v["date"]: v["value"] for v in vo2_list}
    all_health_dates = (
        set(sleep_by_date)
        | set(hrv_by_date)
        | set(bb_by_date)
        | set(rhr_by_date)
        | set(stress_by_date)
        | set(steps_by_date)
        | set(weight_by_date)
        | set(vo2_by_date)
        | set(hydration_by_date)
    )
    calendar_health: dict[str, dict[str, Any]] = {}
    for d in sorted(all_health_dates):
        entry: dict[str, Any] = {}
        sl = sleep_by_date.get(d)
        if sl:
            entry["sl_h"] = sl["hours"]
            if sl["score"] is not None:
                entry["sl_sc"] = sl["score"]
            entry["deep"] = sl["deep_h"]
            entry["rem"] = sl["rem_h"]
            entry["light"] = sl["light_h"]
        hv = hrv_by_date.get(d)
        if hv:
            if hv.get("last_night") is not None:
                entry["hrv"] = hv["last_night"]
            if hv.get("status"):
                entry["hrv_st"] = hv["status"]
        bb = bb_by_date.get(d)
        if bb:
            entry["bb_h"] = bb["high"]
            entry["bb_l"] = bb["low"]
        if d in rhr_by_date:
            entry["rhr"] = rhr_by_date[d]
        if d in stress_by_date:
            entry["st"] = stress_by_date[d]
        stp = steps_by_date.get(d)
        if stp and stp.get("steps") is not None:
            entry["steps"] = stp["steps"]
            if stp.get("goal") is not None:
                entry["goal"] = stp["goal"]
        wt = weight_by_date.get(d)
        if wt:
            entry["wt"] = wt["kg"]
            if wt.get("body_fat_pct") is not None:
                entry["fat"] = wt["body_fat_pct"]
        if d in vo2_by_date:
            entry["vo2"] = vo2_by_date[d]
        if d in hydration_by_date:
            entry["hyd"] = hydration_by_date[d]
        if entry:
            calendar_health[d] = entry

    # Latest summary metrics (30d)
    hrv_vals = [d["hrv"] for d in days_30 if d["hrv"] is not None]
    rhr_vals = [d["resting_hr"] for d in days_30 if d["resting_hr"] is not None]
    stress_vals = [d["stress"] for d in days_30 if d["stress"] is not None]
    step_vals = [d["steps"] for d in days_30 if d["steps"] is not None]
    latest_hrv_status = next((d["hrv_status"] for d in reversed(days_30) if d.get("hrv_status")), None)

    return {
        "range_30d": f"{start_30} ~ {end_iso}",
        "sleep": {
            "summary_30d": sleep_stats(sleep_30_rows),
            "this_month": {"month": this_month_prefix, "stats": sleep_stats(sleep_this_m)},
            "prev_month": {"month": prev_month_prefix, "stats": sleep_stats(sleep_prev_m)},
        },
        "recovery_30d_summary": {
            "avg_hrv": round(statistics.mean(hrv_vals), 1) if hrv_vals else None,
            "latest_hrv": hrv_vals[-1] if hrv_vals else None,
            "latest_hrv_status": latest_hrv_status,
            "avg_resting_hr": round(statistics.mean(rhr_vals), 1) if rhr_vals else None,
            "latest_resting_hr": rhr_vals[-1] if rhr_vals else None,
            "avg_stress": round(statistics.mean(stress_vals), 1) if stress_vals else None,
            "avg_steps": int(round(statistics.mean(step_vals))) if step_vals else None,
        },
        "days_30": days_30,
        "weight": weight_list,
        "vo2_max": vo2_list,
        "fitness_age": fitness_age,
        "calendar_health": calendar_health,
    }


HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<title>Garmin 健康 ＋ Strava 運動整合儀錶板</title>
<style>
  :root {
    --bg: #0b0f17;
    --card: #121826;
    --card-2: #182032;
    --border: rgba(255, 255, 255, 0.08);
    --text: #f1f5f9;
    --muted: #94a3b8;
    --strava: #fc5200;
    --garmin: #00b4d8;
    --green: #10b981;
    --indigo: #818cf8;
    --amber: #f59e0b;
    --rose: #f43f5e;
    --radius: 16px;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif;
    line-height: 1.5;
    overflow-x: hidden;
    -webkit-font-smoothing: antialiased;
  }
  .wrap {
    max-width: 1180px;
    margin: 0 auto;
    padding: 16px 16px 56px;
  }
  .header {
    position: sticky;
    top: 0;
    z-index: 20;
    background: rgba(11, 15, 23, 0.88);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-bottom: 1px solid var(--border);
    padding: 12px 16px;
    margin: -16px -16px 20px;
  }
  .header-inner {
    max-width: 1180px;
    margin: 0 auto;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .brand h1 {
    margin: 0;
    font-size: clamp(1.05rem, 2.5vw, 1.35rem);
    font-weight: 700;
    letter-spacing: 0.01em;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .dot-strava { width: 10px; height: 10px; border-radius: 50%; background: var(--strava); display: inline-block; }
  .dot-garmin { width: 10px; height: 10px; border-radius: 50%; background: var(--garmin); display: inline-block; }
  .meta-line {
    font-size: 0.78rem;
    color: var(--muted);
    margin-top: 2px;
  }
  .nav-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .nav-pill {
    display: inline-flex;
    align-items: center;
    padding: 6px 11px;
    border-radius: 999px;
    background: var(--card);
    border: 1px solid var(--border);
    color: var(--muted);
    font-size: 0.8rem;
    font-weight: 600;
    text-decoration: none;
    min-height: 34px;
    transition: all 0.15s ease;
  }
  .nav-pill:hover { color: var(--text); border-color: rgba(255,255,255,0.22); }
  .nav-sync-btn {
    appearance: none;
    cursor: pointer;
    background: rgba(129, 140, 248, 0.22);
    border-color: rgba(129, 140, 248, 0.48);
    color: #a5b4fc;
  }
  .nav-sync-btn:hover { background: rgba(129, 140, 248, 0.34); color: #e0e7ff; border-color: #818cf8; }
  section[id^="sec-"] { scroll-margin-top: 92px; }

  /* Training Calendar */
  .cal-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 12px;
  }
  .cal-nav {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .cal-summary {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 16px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--card-2);
    border: 1px solid var(--border);
    font-size: 0.82rem;
    margin-bottom: 12px;
  }
  .cal-grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 6px;
  }
  .cal-dow {
    text-align: center;
    font-size: 0.74rem;
    font-weight: 700;
    color: var(--muted);
    padding: 4px 0;
  }
  .cal-cell {
    background: var(--card-2);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 6px;
    min-height: 88px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .cal-cell:hover { border-color: rgba(255,255,255,0.25); }
  .cal-cell.empty {
    background: transparent;
    border-color: transparent;
    cursor: default;
  }
  .cal-cell.selected {
    border-color: #38bdf8;
    background: rgba(56, 189, 248, 0.09);
    box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.35);
  }
  .cal-cell.today .cal-day-num {
    color: #38bdf8;
    font-weight: 800;
  }
  .cal-day-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 4px;
  }
  .cal-day-num {
    font-size: 0.78rem;
    font-weight: 700;
    color: var(--muted);
  }
  .cal-w-pill {
    font-size: 0.7rem;
    font-weight: 700;
    padding: 2px 5px;
    border-radius: 5px;
    color: #fff;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cal-h-row {
    margin-top: auto;
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    font-size: 0.68rem;
    color: var(--muted);
  }
  .cal-dots { display: none; gap: 3px; align-items: center; flex-wrap: wrap; margin-top: auto; }
  .cal-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; }
  .cal-detail {
    margin-top: 14px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
  }
  .health-chips {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: 8px;
    margin-top: 8px;
  }
  .health-chip {
    background: var(--card-2);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 10px;
    font-size: 0.76rem;
    color: var(--muted);
  }
  .health-chip strong {
    display: block;
    font-size: 0.96rem;
    color: var(--text);
    margin-top: 2px;
  }

  .section-title {
    font-size: 0.98rem;
    font-weight: 700;
    margin: 24px 0 12px;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .section-sub {
    font-size: 0.78rem;
    color: var(--muted);
    font-weight: 400;
  }
  .grid-kpi {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(165px, 1fr));
    gap: 12px;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }
  .grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px;
    min-width: 0;
  }
  .kpi-label {
    font-size: 0.78rem;
    color: var(--muted);
    margin-bottom: 6px;
  }
  .kpi-val {
    font-size: clamp(1.35rem, 3.2vw, 1.85rem);
    font-weight: 800;
    letter-spacing: -0.02em;
    line-height: 1.15;
  }
  .kpi-unit {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--muted);
    margin-left: 3px;
  }
  .kpi-foot {
    font-size: 0.76rem;
    color: var(--muted);
    margin-top: 6px;
    word-break: break-word;
  }
  .badge {
    display: inline-block;
    font-size: 0.72rem;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(255,255,255,0.08);
    color: var(--text);
  }
  .badge-strava { background: rgba(252, 82, 0, 0.2); color: #ff864d; }
  .badge-garmin { background: rgba(0, 180, 216, 0.2); color: #38bdf8; }
  .badge-green { background: rgba(16, 185, 129, 0.2); color: #34d399; }
  .badge-amber { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }
  .empty-note {
    color: var(--muted);
    font-size: 0.9rem;
    padding: 12px 0;
  }

  /* Stacked ratio bar */
  .ratio-bar {
    height: 16px;
    border-radius: 999px;
    overflow: hidden;
    display: flex;
    background: var(--card-2);
    margin: 10px 0 12px;
  }
  .legend-list {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 18px;
    font-size: 0.82rem;
  }
  .legend-item {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .legend-swatch {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    flex-shrink: 0;
  }

  /* SVG Chart container */
  .chart-wrap {
    position: relative;
    width: 100%;
  }
  .chart-svg {
    width: 100%;
    height: auto;
    display: block;
    overflow: visible;
  }
  .chart-tip {
    margin-top: 8px;
    min-height: 20px;
    font-size: 0.8rem;
    color: #cbd5e1;
    background: var(--card-2);
    border-radius: 8px;
    padding: 6px 10px;
  }

  /* Tables + mobile card fallback */
  .table-wrap { width: 100%; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 0.86rem; }
  th, td {
    text-align: left;
    padding: 10px 8px;
    border-bottom: 1px solid var(--border);
  }
  th { color: var(--muted); font-weight: 600; font-size: 0.78rem; white-space: nowrap; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .mobile-list { display: none; }
  .act-card {
    background: var(--card-2);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px;
    margin-bottom: 10px;
  }
  .act-card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }
  .act-card-name {
    font-weight: 700;
    font-size: 0.95rem;
    margin-bottom: 6px;
  }
  a.act-link {
    color: var(--text);
    text-decoration: none;
    border-bottom: 1px dashed rgba(252, 82, 0, 0.55);
    transition: color 0.15s ease, border-color 0.15s ease;
  }
  a.act-link:hover {
    color: #ff864d;
    border-bottom-color: #ff864d;
  }
  a.act-link::after {
    content: " ↗";
    font-size: 0.78em;
    color: var(--strava);
  }
  a.fit-link {
    display: inline-block;
    margin-left: 6px;
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 0.72rem;
    font-weight: 600;
    color: #38bdf8;
    border: 1px solid rgba(56, 189, 248, 0.38);
    background: rgba(56, 189, 248, 0.08);
    text-decoration: none;
    white-space: nowrap;
    vertical-align: middle;
    transition: all 0.15s ease;
  }
  a.fit-link:hover {
    background: rgba(56, 189, 248, 0.22);
    border-color: #38bdf8;
    color: #e0f2fe;
  }
  .act-card-metrics {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    font-size: 0.78rem;
    color: var(--muted);
  }
  .act-card-metrics strong {
    display: block;
    color: var(--text);
    font-size: 0.88rem;
  }
  .prog-track {
    width: 100%;
    height: 10px;
    background: var(--card-2);
    border-radius: 999px;
    overflow: hidden;
    margin: 8px 0;
  }
  .prog-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 0.3s ease;
  }
  .ctl-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    margin-top: 10px;
  }
  .btn {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--card-2);
    color: var(--text);
    font-size: 0.84rem;
    font-weight: 600;
    padding: 9px 14px;
    min-height: 40px;
    border-radius: 10px;
    cursor: pointer;
    transition: all 0.15s ease;
  }
  .btn:hover:not(:disabled) { filter: brightness(1.15); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-strava { background: rgba(252, 82, 0, 0.22); border-color: rgba(252, 82, 0, 0.45); color: #ff8c57; }
  .btn-garmin { background: rgba(0, 180, 216, 0.22); border-color: rgba(0, 180, 216, 0.45); color: #56ccf2; }
  .btn-indigo { background: rgba(129, 140, 248, 0.22); border-color: rgba(129, 140, 248, 0.45); color: #a5b4fc; }
  .btn-sm { padding: 5px 10px; min-height: 32px; font-size: 0.78rem; border-radius: 8px; }
  .pager {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 6px;
    margin-top: 14px;
  }
  .page-btn {
    appearance: none;
    min-width: 34px;
    height: 34px;
    padding: 0 9px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--card-2);
    color: var(--muted);
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;
  }
  .page-btn:hover:not(:disabled) { color: var(--text); border-color: rgba(255,255,255,0.25); }
  .page-btn.active { background: rgba(252, 82, 0, 0.22); border-color: rgba(252, 82, 0, 0.55); color: #ff8c57; }
  .page-btn:disabled { opacity: 0.4; cursor: not-allowed; }
  .page-ellipsis { color: var(--muted); font-size: 0.85rem; padding: 0 4px; }
  .input-ctl {
    background: var(--card-2);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 8px 10px;
    min-height: 40px;
    font-size: 0.84rem;
  }
  .status-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 12px;
    background: var(--card-2);
    border: 1px solid var(--border);
    font-size: 0.84rem;
    margin-bottom: 14px;
  }
  .sync-log {
    margin-top: 10px;
    padding: 10px 12px;
    border-radius: 10px;
    background: #0d131f;
    border: 1px solid var(--border);
    font-size: 0.8rem;
    color: #cbd5e1;
    white-space: pre-wrap;
    word-break: break-word;
  }

  @media (max-width: 820px) {
    .grid-3 { grid-template-columns: 1fr; }
    .grid-2 { grid-template-columns: 1fr; }
  }
  @media (max-width: 640px) {
    .wrap { padding: 12px 12px 48px; }
    .header { padding: 10px 12px; margin: -12px -12px 16px; }
    .card { padding: 14px; border-radius: 14px; }
    .desktop-table { display: none; }
    .mobile-list { display: block; }
    .cal-grid { gap: 4px; }
    .cal-cell { min-height: 54px; padding: 4px; border-radius: 8px; }
    .cal-w-pill, .cal-h-row { display: none; }
    .cal-dots { display: flex; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="header">
    <div class="header-inner">
      <div class="brand">
        <h1><span class="dot-strava"></span><span class="dot-garmin"></span> Garmin 健康 ＋ Strava 訓練日曆</h1>
        <div class="meta-line" id="meta-line"></div>
      </div>
      <nav class="nav-pills" aria-label="快速跳轉">
        <a class="nav-pill" href="#sec-calendar">訓練日曆</a>
        <a class="nav-pill" href="#sec-sport">運動統計</a>
        <a class="nav-pill" href="#sec-health">健康趨勢</a>
        <a class="nav-pill" href="#sec-sync">資料完整度</a>
        <button class="nav-pill nav-sync-btn" id="hdr-sync-btn" type="button">同步</button>
      </nav>
    </div>
  </header>

  <section id="sec-calendar"></section>
  <section id="sec-sport"></section>
  <section id="sec-health"></section>
  <section id="sec-sync"></section>
</div>

<script>
const DATA = __DASHBOARD_JSON__;

const SPORT_COLORS = {
  Ride: "#fc5200",
  VirtualRide: "#fb923c",
  GravelRide: "#f59e0b",
  Run: "#10b981",
  TrailRun: "#34d399",
  WeightTraining: "#818cf8",
  Swim: "#00b4d8",
  Hike: "#a3e635",
  Other: "#94a3b8"
};

function esc(v) {
  if (v === null || v === undefined) return "";
  return String(v).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
}

function fmtVal(v, suffix = "") {
  if (v === null || v === undefined || Number.isNaN(v)) return '<span style="color:var(--muted)">尚無資料</span>';
  return `${esc(v)}${suffix ? `<span class="kpi-unit">${esc(suffix)}</span>` : ""}`;
}

function sportColor(sp) {
  return SPORT_COLORS[sp] || "#64748b";
}

function actLink(a, label) {
  if (!a) return "";
  const text = label !== undefined ? label : (a.name || a.activity_id || "");
  const href = a.url || (a.activity_id ? `https://www.strava.com/activities/${a.activity_id}` : "");
  if (!href) return esc(text);
  return `<a class="act-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
}

function fitLink(a) {
  if (!a) return "";
  const href = a.export_original_url || (a.activity_id ? `https://www.strava.com/activities/${a.activity_id}/export_original` : "");
  if (!href) return "";
  return `<a class="fit-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="從 Strava 下載原始 .fit 檔（需於瀏覽器登入 Strava）">.fit ↓</a>`;
}

// Reusable responsive SVG Bar Chart
function renderBarChart(containerId, items, opts) {
  const { valueKey, labelKey, color, unit, tipFormatter } = opts;
  const W = 560, H = 195, padL = 34, padR = 10, padT = 16, padB = 28;
  const cw = W - padL - padR, ch = H - padT - padB;
  const vals = items.map(d => Number(d[valueKey] || 0));
  const maxVal = Math.max(...vals, 1);
  const bw = cw / Math.max(items.length, 1);
  const barW = Math.max(4, bw * 0.64);

  const gridLines = [0, 0.5, 1].map(f => {
    const y = padT + ch * (1 - f);
    const v = Math.round(maxVal * f * 10) / 10;
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(255,255,255,0.08)" />` +
           `<text x="${padL - 5}" y="${y + 3}" text-anchor="end" fill="#94a3b8" font-size="10">${v}</text>`;
  }).join("");

  const bars = items.map((d, i) => {
    const v = Number(d[valueKey] || 0);
    const bh = (v / maxVal) * ch;
    const x = padL + i * bw + (bw - barW) / 2;
    const y = padT + ch - bh;
    const fill = typeof color === "function" ? color(d) : color;
    const showLbl = items.length <= 14 || i % Math.ceil(items.length / 7) === 0 || i === items.length - 1;
    const tip = esc(tipFormatter ? tipFormatter(d) : `${d[labelKey]}：${v} ${unit}`);
    return `<g class="svg-pt" data-tip="${tip}" style="cursor:pointer">` +
           `<rect x="${padL + i * bw}" y="${padT}" width="${bw}" height="${ch}" fill="transparent" />` +
           `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(bh, v > 0 ? 2 : 0).toFixed(1)}" rx="3" fill="${fill}" opacity="0.9" />` +
           (showLbl ? `<text x="${(padL + i * bw + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#94a3b8" font-size="9.5">${esc(d[labelKey])}</text>` : "") +
           `</g>`;
  }).join("");

  return `<div class="chart-wrap" id="${containerId}">
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}">${gridLines}${bars}</svg>
    <div class="chart-tip">點選或滑過圖表查看詳細數值</div>
  </div>`;
}

// Reusable responsive SVG Line Chart (supports 1 or 2 series)
function renderLineChart(containerId, items, seriesList, unit) {
  const W = 560, H = 195, padL = 36, padR = 12, padT = 16, padB = 28;
  const cw = W - padL - padR, ch = H - padT - padB;
  const allVals = [];
  items.forEach(d => seriesList.forEach(s => {
    if (d[s.key] !== null && d[s.key] !== undefined) allVals.push(Number(d[s.key]));
  }));
  if (!allVals.length) {
    return `<div class="empty-note">尚無資料</div>`;
  }
  let minV = Math.min(...allVals);
  let maxV = Math.max(...allVals);
  if (minV === maxV) { minV -= 5; maxV += 5; }
  const span = maxV - minV;
  const yMin = Math.max(0, Math.floor(minV - span * 0.12));
  const yMax = Math.ceil(maxV + span * 0.12);

  const mapX = i => padL + (items.length <= 1 ? cw / 2 : (i / (items.length - 1)) * cw);
  const mapY = v => padT + ch - ((v - yMin) / Math.max(yMax - yMin, 1)) * ch;

  const gridLines = [0, 0.5, 1].map(f => {
    const val = Math.round((yMin + (yMax - yMin) * f) * 10) / 10;
    const y = padT + ch * (1 - f);
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(255,255,255,0.08)" />` +
           `<text x="${padL - 5}" y="${y + 3}" text-anchor="end" fill="#94a3b8" font-size="10">${val}</text>`;
  }).join("");

  const paths = seriesList.map(s => {
    const pts = items.map((d, i) => d[s.key] !== null && d[s.key] !== undefined ? [mapX(i), mapY(Number(d[s.key])), d[s.key]] : null);
    let dAttr = "";
    let started = false;
    pts.forEach(p => {
      if (!p) { started = false; return; }
      dAttr += (started ? " L " : "M ") + `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
      started = true;
    });
    const dots = pts.map((p, i) => p ? `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.8" fill="${s.color}" />` : "").join("");
    return `<path d="${dAttr}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />${dots}`;
  }).join("");

  const hitTargets = items.map((d, i) => {
    const x = mapX(i);
    const parts = seriesList.map(s => `${s.label}: ${d[s.key] ?? "無"}`).join(" ｜ ");
    const showLbl = i === 0 || i === Math.floor(items.length / 2) || i === items.length - 1 || i % 7 === 0;
    return `<g class="svg-pt" data-tip="${esc(d.date)}：${esc(parts)} ${esc(unit)}" style="cursor:pointer">` +
           `<rect x="${(x - cw / (items.length * 2)).toFixed(1)}" y="${padT}" width="${(cw / items.length).toFixed(1)}" height="${ch}" fill="transparent" />` +
           (showLbl ? `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#94a3b8" font-size="9.5">${esc(d.label)}</text>` : "") +
           `</g>`;
  }).join("");

  return `<div class="chart-wrap" id="${containerId}">
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}">${gridLines}${paths}${hitTargets}</svg>
    <div class="chart-tip">點選或滑過圖表查看詳細數值</div>
  </div>`;
}

function bindChartTips(root) {
  root.querySelectorAll(".chart-wrap").forEach(wrap => {
    const tipEl = wrap.querySelector(".chart-tip");
    if (!tipEl) return;
    wrap.querySelectorAll(".svg-pt").forEach(pt => {
      const show = () => { tipEl.textContent = pt.dataset.tip || ""; };
      pt.addEventListener("pointerenter", show);
      pt.addEventListener("click", show);
    });
  });
}

const _NOW = new Date();
const CUR_YEAR = String(_NOW.getFullYear());
const CUR_MONTH = String(_NOW.getMonth() + 1).padStart(2, "0");
let HIST_YEAR = CUR_YEAR;
let HIST_MONTH = CUR_MONTH;
let HIST_QUERY = "";
let HIST_PAGE = 1;
const HIST_PAGE_SIZE = 10;

function getAllStravaActivities() {
  const byDate = (DATA.strava && DATA.strava.calendar_by_date) || {};
  const list = Object.values(byDate).flat();
  if (!list.length) return (DATA.strava && DATA.strava.recent_10) || [];
  list.sort((a, b) => (b.start_date_local || b.date || "").localeCompare(a.start_date_local || a.date || ""));
  return list;
}

function buildPageTokens(cur, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const keep = new Set([1, 2, total - 1, total, cur - 1, cur, cur + 1].filter(p => p >= 1 && p <= total));
  const sorted = [...keep].sort((a, b) => a - b);
  const tokens = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) tokens.push("...");
    tokens.push(sorted[i]);
  }
  return tokens;
}

function renderHistoryList() {
  const sumEl = document.getElementById("hist-summary");
  const listEl = document.getElementById("hist-list");
  if (!sumEl || !listEl) return;

  const all = getAllStravaActivities();
  const q = HIST_QUERY.trim().toLowerCase();
  const filtered = all.filter(a => {
    const d = a.date || "";
    if (HIST_YEAR && !d.startsWith(HIST_YEAR)) return false;
    if (HIST_MONTH && d.slice(5, 7) !== HIST_MONTH) return false;
    if (q) {
      const hay = `${a.name || ""} ${a.type || ""} ${d}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / HIST_PAGE_SIZE));
  if (HIST_PAGE > totalPages) HIST_PAGE = totalPages;
  if (HIST_PAGE < 1) HIST_PAGE = 1;
  const startIdx = (HIST_PAGE - 1) * HIST_PAGE_SIZE;
  const shown = filtered.slice(startIdx, startIdx + HIST_PAGE_SIZE);

  const totSec = filtered.reduce((acc, a) => acc + Number(a.moving_seconds || 0), 0);
  const totKm = filtered.reduce((acc, a) => acc + Number(a.distance_km || 0), 0);
  const totElev = filtered.reduce((acc, a) => acc + Number(a.elevation_gain_m || 0), 0);

  sumEl.innerHTML = `符合 <strong>${filtered.length}</strong> / ${all.length} 筆 ｜ ${(totSec / 3600).toFixed(1)} 小時 ｜ ${totKm.toFixed(1)} km ｜ 爬升 ${Math.round(totElev).toLocaleString()} m`;

  if (!shown.length) {
    listEl.innerHTML = `<div class="empty-note">查無符合條件的 Strava 活動。</div>`;
    return;
  }

  const desktopRows = shown.map(a => `
    <tr>
      <td>${esc(a.date)}</td>
      <td><span class="badge badge-strava">${esc(a.type)}</span></td>
      <td>${actLink(a)}${fitLink(a)}</td>
      <td class="num">${a.distance_km} km</td>
      <td class="num">${esc(a.moving_time)}</td>
      <td class="num">${a.elevation_gain_m} m</td>
      <td class="num">${a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : "—"}</td>
      <td class="num">${a.avg_watts ? `${Math.round(a.avg_watts)} W` : "—"}</td>
    </tr>`).join("");

  const mobileCards = shown.map(a => `
    <div class="act-card">
      <div class="act-card-top">
        <span class="badge badge-strava">${esc(a.type)}</span>
        <span style="font-size:0.78rem;color:var(--muted)">${esc(a.date)}</span>
      </div>
      <div class="act-card-name">${actLink(a)}${fitLink(a)}</div>
      <div class="act-card-metrics">
        <div>距離<strong>${a.distance_km} km</strong></div>
        <div>時間<strong>${esc(a.moving_time)}</strong></div>
        <div>爬升<strong>${a.elevation_gain_m} m</strong></div>
        <div>均心<strong>${a.avg_hr ? Math.round(a.avg_hr) + " bpm" : "—"}</strong></div>
        <div>均功<strong>${a.avg_watts ? Math.round(a.avg_watts) + " W" : "—"}</strong></div>
        <div>負荷<strong>${a.suffer_score ? Math.round(a.suffer_score) : "—"}</strong></div>
      </div>
    </div>`).join("");

  let pagerHtml = "";
  if (totalPages > 1) {
    const tokens = buildPageTokens(HIST_PAGE, totalPages);
    const btnHtml = tokens.map(t =>
      t === "..."
        ? `<span class="page-ellipsis">……</span>`
        : `<button class="page-btn ${t === HIST_PAGE ? "active" : ""}" data-page="${t}">${t}</button>`
    ).join("");
    pagerHtml = `
      <div class="pager" role="navigation" aria-label="活動分頁">
        <button class="page-btn" data-page="${HIST_PAGE - 1}" ${HIST_PAGE <= 1 ? "disabled" : ""}>‹</button>
        ${btnHtml}
        <button class="page-btn" data-page="${HIST_PAGE + 1}" ${HIST_PAGE >= totalPages ? "disabled" : ""}>›</button>
      </div>`;
  }

  listEl.innerHTML = `
    <div class="desktop-table table-wrap">
      <table>
        <thead><tr><th>日期</th><th>種類</th><th>名稱</th><th class="num">距離</th><th class="num">移動時間</th><th class="num">爬升</th><th class="num">均心</th><th class="num">均功</th></tr></thead>
        <tbody>${desktopRows}</tbody>
      </table>
    </div>
    <div class="mobile-list">${mobileCards}</div>
    ${pagerHtml}
  `;

  listEl.querySelectorAll(".page-btn[data-page]").forEach(btn => {
    btn.addEventListener("click", () => {
      const p = Number(btn.dataset.page);
      if (p >= 1 && p <= totalPages && p !== HIST_PAGE) {
        HIST_PAGE = p;
        renderHistoryList();
      }
    });
  });
}

function renderSportTab() {
  const s = DATA.strava;
  const rh = s.ride_highlights;
  const el = document.getElementById("sec-sport");

  const windowsHtml = s.windows.map(w => `
    <div class="card">
      <div class="kpi-label">近 ${w.days} 天（${esc(w.range)}）</div>
      <div class="kpi-val" style="color:var(--strava)">${w.hours}<span class="kpi-unit">小時</span></div>
      <div class="kpi-foot">${w.count} 次活動 ｜ ${w.km} km ｜ 爬升 ${w.elevation_m.toLocaleString()} m</div>
    </div>`).join("");

  const rideCardsHtml = rh ? `
    <div class="grid-kpi">
      <div class="card">
        <div class="kpi-label">生涯騎乘總計（整場活動統計）</div>
        <div class="kpi-val">${rh.total_km.toLocaleString()}<span class="kpi-unit">km</span></div>
        <div class="kpi-foot">${rh.total_count} 次 ｜ ${rh.total_hours.toLocaleString()} 小時 ｜ 總爬升 ${rh.total_elevation_m.toLocaleString()} m</div>
      </div>
      <div class="card">
        <div class="kpi-label">單次最長距離（整場）</div>
        <div class="kpi-val" style="color:var(--strava)">${rh.longest_ride.distance_km}<span class="kpi-unit">km</span></div>
        <div class="kpi-foot">${actLink(rh.longest_ride)}${fitLink(rh.longest_ride)}（${esc(rh.longest_ride.date)}，${esc(rh.longest_ride.moving_time)}）</div>
      </div>
      <div class="card">
        <div class="kpi-label">單次最大爬升（整場）</div>
        <div class="kpi-val" style="color:var(--amber)">${rh.biggest_climb.elevation_gain_m}<span class="kpi-unit">m</span></div>
        <div class="kpi-foot">${actLink(rh.biggest_climb)}${fitLink(rh.biggest_climb)}（${esc(rh.biggest_climb.date)}，${rh.biggest_climb.distance_km} km）</div>
      </div>
      <div class="card">
        <div class="kpi-label">100 公里級最快整場（95–108 km）</div>
        <div class="kpi-val">${rh.fastest_100k ? esc(rh.fastest_100k.moving_time) : '<span style="color:var(--muted)">尚無資料</span>'}</div>
        <div class="kpi-foot">${rh.fastest_100k ? `${actLink(rh.fastest_100k)}${fitLink(rh.fastest_100k)}（${esc(rh.fastest_100k.date)}，${rh.fastest_100k.distance_km} km / ${rh.fastest_100k.avg_speed_kmh} km/h）` : "尚無符合距離區間之騎乘"}</div>
      </div>
    </div>` : `<div class="card empty-note">尚無資料</div>`;

  const pbHtml = s.run_pbs.map(p => `
    <div class="card">
      <div class="kpi-label">${esc(p.label)}（整場成績）</div>
      <div class="kpi-val">${p.best ? esc(p.best.moving_time) : '<span style="color:var(--muted);font-size:1rem">尚無資料</span>'}</div>
      <div class="kpi-foot">${p.best ? `${actLink(p.best, p.best.date)}${fitLink(p.best)} ｜ ${p.best.distance_km} km ｜ ${esc(p.best.avg_pace_per_km || "")}/km` : "未有該距離區間整場跑步紀錄"}</div>
    </div>`).join("");

  const share = s.sport_share_90d;
  const ratioSegments = share.items.map(it =>
    `<div style="width:${it.pct}%;background:${sportColor(it.type)}" title="${esc(it.type)} ${it.pct}%"></div>`
  ).join("");
  const ratioLegend = share.items.map(it =>
    `<div class="legend-item"><span class="legend-swatch" style="background:${sportColor(it.type)}"></span><span>${esc(it.type)}：${it.hours} 小時（${it.pct}% / ${it.count} 次）</span></div>`
  ).join("") || `<span class="empty-note">尚無資料</span>`;

  const allActs = getAllStravaActivities();
  const years = [...new Set([CUR_YEAR, ...allActs.map(a => (a.date || "").slice(0, 4)).filter(Boolean)])].sort().reverse();
  const yearOpts = `<option value="">全部年份</option>` + years.map(y => `<option value="${y}" ${HIST_YEAR === y ? "selected" : ""}>${y} 年</option>`).join("");
  const monthOpts = `<option value="">全部月份</option>` + Array.from({ length: 12 }, (_, i) => {
    const mm = String(i + 1).padStart(2, "0");
    return `<option value="${mm}" ${HIST_MONTH === mm ? "selected" : ""}>${mm} 月</option>`;
  }).join("");

  const sportRecRows = s.sport_records.map(r => `
    <tr>
      <td><span class="badge">${esc(r.type)}</span></td>
      <td class="num">${r.count}</td>
      <td class="num">${r.hours} hr</td>
      <td class="num">${r.km.toLocaleString()} km</td>
      <td class="num">${r.elevation_m.toLocaleString()} m</td>
      <td class="num">${actLink(r.longest_dist, `${r.longest_dist.distance_km} km`)}${fitLink(r.longest_dist)}</td>
    </tr>`).join("");

  el.innerHTML = `
    <div class="section-title">近況運動量（Strava）<span class="section-sub">總計已同步 ${s.total_activities} 筆活動（${esc(s.earliest_date)} ~ ${esc(s.latest_date)}）</span></div>
    <div class="grid-3">${windowsHtml}</div>

    <div class="section-title">主運動里程碑：騎乘紀錄<span class="section-sub">依 Strava 全部騎乘活動計算（含 Ride / VirtualRide）</span></div>
    ${rideCardsHtml}

    <div class="section-title">近 90 天運動種類時間占比<span class="section-sub">${esc(share.range)}</span></div>
    <div class="card">
      <div class="ratio-bar">${ratioSegments}</div>
      <div class="legend-list">${ratioLegend}</div>
    </div>

    <div class="section-title">訓練量趨勢圖<span class="section-sub">近 12 週 / 近 12 個月（單位：小時）</span></div>
    <div class="grid-2">
      <div class="card">
        <div class="kpi-label">每週總運動時數（近 12 週）</div>
        ${renderBarChart("chart-weekly", s.weekly_12, {
          valueKey: "hours", labelKey: "label", color: "var(--strava)", unit: "小時",
          tipFormatter: d => `${d.week_start} 週：${d.hours} 小時｜${d.km} km（${d.count} 次）`
        })}
      </div>
      <div class="card">
        <div class="kpi-label">每月總運動時數（近 12 個月）</div>
        ${renderBarChart("chart-monthly", s.monthly_12, {
          valueKey: "hours", labelKey: "label", color: "#fb923c", unit: "小時",
          tipFormatter: d => `${d.month}：${d.hours} 小時｜${d.km} km（${d.count} 次）`
        })}
      </div>
    </div>

    <div class="section-title">歷史活動清單<span class="section-sub" id="hist-summary"></span></div>
    <div class="card">
      <div class="ctl-row" style="margin-top:0;margin-bottom:12px">
        <select class="input-ctl" id="hist-year">${yearOpts}</select>
        <select class="input-ctl" id="hist-month">${monthOpts}</select>
        <input class="input-ctl" type="search" id="hist-q" value="${esc(HIST_QUERY)}" placeholder="搜尋活動名稱或種類（如 烏來、Ride）..." style="flex:1;min-width:180px" />
        <button class="btn btn-sm" id="hist-cur-month">本月</button>
        <button class="btn btn-sm" id="hist-reset">全部</button>
      </div>
      <div id="hist-list"></div>
    </div>

    <div class="section-title">各運動種類歷史統計 & 跑步整場最佳成績</div>
    <div class="grid-2">
      <div class="card table-wrap">
        <div class="kpi-label">各運動項目累計（Strava 全部歷史）</div>
        <table>
          <thead><tr><th>種類</th><th class="num">次數</th><th class="num">總時數</th><th class="num">總距離</th><th class="num">總爬升</th><th class="num">單次最長</th></tr></thead>
          <tbody>${sportRecRows}</tbody>
        </table>
      </div>
      <div>
        <div class="grid-kpi">${pbHtml}</div>
      </div>
    </div>
  `;
  bindChartTips(el);
  renderHistoryList();

  el.querySelector("#hist-year")?.addEventListener("change", e => { HIST_YEAR = e.target.value; HIST_PAGE = 1; renderHistoryList(); });
  el.querySelector("#hist-month")?.addEventListener("change", e => { HIST_MONTH = e.target.value; HIST_PAGE = 1; renderHistoryList(); });
  el.querySelector("#hist-q")?.addEventListener("input", e => { HIST_QUERY = e.target.value; HIST_PAGE = 1; renderHistoryList(); });
  el.querySelector("#hist-cur-month")?.addEventListener("click", () => {
    HIST_YEAR = CUR_YEAR;
    HIST_MONTH = CUR_MONTH;
    HIST_QUERY = "";
    HIST_PAGE = 1;
    el.querySelector("#hist-year").value = CUR_YEAR;
    el.querySelector("#hist-month").value = CUR_MONTH;
    el.querySelector("#hist-q").value = "";
    renderHistoryList();
  });
  el.querySelector("#hist-reset")?.addEventListener("click", () => {
    HIST_YEAR = "";
    HIST_MONTH = "";
    HIST_QUERY = "";
    HIST_PAGE = 1;
    el.querySelector("#hist-year").value = "";
    el.querySelector("#hist-month").value = "";
    el.querySelector("#hist-q").value = "";
    renderHistoryList();
  });
}

function renderHealthTab() {
  const g = DATA.garmin;
  const el = document.getElementById("sec-health");
  const sl30 = g.sleep.summary_30d;
  const thisM = g.sleep.this_month;
  const prevM = g.sleep.prev_month;
  const rec = g.recovery_30d_summary;

  const sleepDiff = (thisM.stats && prevM.stats)
    ? (thisM.stats.avg_hours - prevM.stats.avg_hours).toFixed(2)
    : null;

  const stageTotal = sl30 ? (sl30.deep_h + sl30.rem_h + sl30.light_h) : 0;
  const pct = x => stageTotal > 0 ? (x / stageTotal * 100).toFixed(1) : "0";

  const weightLatest = g.weight.length ? g.weight[g.weight.length - 1] : null;
  const vo2Latest = g.vo2_max.length ? g.vo2_max[g.vo2_max.length - 1] : null;
  const fa = g.fitness_age;

  el.innerHTML = `
    <div class="section-title">睡眠總覽（Garmin）<span class="section-sub">近 30 天（${esc(g.range_30d)}）</span></div>
    <div class="grid-kpi">
      <div class="card">
        <div class="kpi-label">近 30 天平均睡眠</div>
        <div class="kpi-val" style="color:var(--indigo)">${sl30 ? fmtVal(sl30.avg_hours, "hr") : fmtVal(null)}</div>
        <div class="kpi-foot">${sl30 ? `共 ${sl30.nights} 晚 ｜ 平均分數 ${sl30.avg_score ?? "尚無"}` : "尚無資料"}</div>
      </div>
      <div class="card">
        <div class="kpi-label">本月 vs 上月睡眠（${esc(thisM.month)} vs ${esc(prevM.month)}）</div>
        <div class="kpi-val">${thisM.stats ? fmtVal(thisM.stats.avg_hours, "hr") : fmtVal(null)}</div>
        <div class="kpi-foot">${prevM.stats ? `上月 ${prevM.stats.avg_hours} hr（${sleepDiff >= 0 ? "+" : ""}${sleepDiff} hr）｜ 分數 ${thisM.stats?.avg_score ?? "—"} vs ${prevM.stats.avg_score ?? "—"}` : "上月尚無資料"}</div>
      </div>
      <div class="card">
        <div class="kpi-label">近 30 天 HRV / 靜止心率</div>
        <div class="kpi-val" style="color:var(--green)">${fmtVal(rec.avg_hrv, "ms")}</div>
        <div class="kpi-foot">最新 HRV ${rec.latest_hrv ?? "—"} ms ${rec.latest_hrv_status ? `(${esc(rec.latest_hrv_status)})` : ""} ｜ 靜止心率 ${rec.avg_resting_hr ?? "—"} bpm</div>
      </div>
      <div class="card">
        <div class="kpi-label">近 30 天平均壓力 / 步數</div>
        <div class="kpi-val" style="color:var(--garmin)">${rec.avg_steps !== null ? rec.avg_steps.toLocaleString() : '<span style="color:var(--muted)">尚無資料</span>'}<span class="kpi-unit">${rec.avg_steps !== null ? "步/日" : ""}</span></div>
        <div class="kpi-foot">平均壓力分數：${rec.avg_stress ?? "尚無資料"}</div>
      </div>
    </div>

    <div class="section-title">睡眠趨勢與階段組成<span class="section-sub">近 30 天逐晚時數與睡眠分數</span></div>
    <div class="grid-2">
      <div class="card">
        <div class="kpi-label">每晚睡眠時數（小時）</div>
        ${renderBarChart("chart-sleep-h", g.days_30, {
          valueKey: "sleep_h", labelKey: "label",
          color: d => (d.sleep_h || 0) >= 7 ? "#34d399" : (d.sleep_h || 0) >= 6 ? "#818cf8" : "#f59e0b",
          unit: "小時",
          tipFormatter: d => `${d.date}：${d.sleep_h ?? "無"} 小時（分數 ${d.sleep_score ?? "無"}）`
        })}
      </div>
      <div class="card">
        <div class="kpi-label">睡眠分數與階段平均組成</div>
        ${renderLineChart("chart-sleep-score", g.days_30, [{ key: "sleep_score", label: "分數", color: "#38bdf8" }], "分")}
        ${sl30 ? `
          <div class="ratio-bar" style="margin-top:14px">
            <div style="width:${pct(sl30.deep_h)}%;background:#6366f1"></div>
            <div style="width:${pct(sl30.rem_h)}%;background:#ec4899"></div>
            <div style="width:${pct(sl30.light_h)}%;background:#38bdf8"></div>
          </div>
          <div class="legend-list">
            <div class="legend-item"><span class="legend-swatch" style="background:#6366f1"></span>深睡 ${sl30.deep_h} hr (${pct(sl30.deep_h)}%)</div>
            <div class="legend-item"><span class="legend-swatch" style="background:#ec4899"></span>REM ${sl30.rem_h} hr (${pct(sl30.rem_h)}%)</div>
            <div class="legend-item"><span class="legend-swatch" style="background:#38bdf8"></span>淺睡 ${sl30.light_h} hr (${pct(sl30.light_h)}%)</div>
          </div>` : `<div class="empty-note">尚無資料</div>`}
      </div>
    </div>

    <div class="section-title">恢復指標趨勢（近 30 天）</div>
    <div class="grid-2">
      <div class="card">
        <div class="kpi-label">夜間平均 HRV（ms）與靜止心率（bpm）</div>
        ${renderLineChart("chart-hrv", g.days_30, [
          { key: "hrv", label: "HRV", color: "#10b981" },
          { key: "resting_hr", label: "靜止心率", color: "#f43f5e" }
        ], "")}
      </div>
      <div class="card">
        <div class="kpi-label">Body Battery 每日最高／最低（0–100）</div>
        ${renderLineChart("chart-bb", g.days_30, [
          { key: "bb_high", label: "最高", color: "#38bdf8" },
          { key: "bb_low", label: "最低", color: "#f59e0b" }
        ], "")}
      </div>
    </div>

    <div class="section-title">日常活動與身體組成指標</div>
    <div class="grid-2">
      <div class="card">
        <div class="kpi-label">每日壓力分數趨勢（近 30 天）</div>
        ${renderLineChart("chart-stress", g.days_30, [{ key: "stress", label: "壓力", color: "#f59e0b" }], "分")}
      </div>
      <div class="card">
        <div class="kpi-label">每日步數趨勢（近 30 天）</div>
        ${renderBarChart("chart-steps", g.days_30, {
          valueKey: "steps", labelKey: "label",
          color: d => (d.steps || 0) >= (d.step_goal || 8000) ? "#10b981" : "#00b4d8",
          unit: "步",
          tipFormatter: d => `${d.date}：${(d.steps ?? 0).toLocaleString()} 步（目標 ${(d.step_goal ?? 0).toLocaleString()}）`
        })}
      </div>
    </div>

    <div class="section-title">體重、VO2 Max 與體能年齡</div>
    <div class="grid-3">
      <div class="card">
        <div class="kpi-label">體重與體脂（最新量測）</div>
        <div class="kpi-val">${weightLatest ? fmtVal(weightLatest.kg, "kg") : fmtVal(null)}</div>
        <div class="kpi-foot">${weightLatest ? `${esc(weightLatest.date)} ｜ BMI ${weightLatest.bmi ?? "—"} ｜ 體脂 ${weightLatest.body_fat_pct ?? "—"}%（共 ${g.weight.length} 筆）` : "尚無資料"}</div>
      </div>
      <div class="card">
        <div class="kpi-label">VO2 Max（最大攝氧量）</div>
        <div class="kpi-val" style="color:var(--garmin)">${vo2Latest ? fmtVal(vo2Latest.value, "") : fmtVal(null)}</div>
        <div class="kpi-foot">${vo2Latest ? `${esc(vo2Latest.date)} ｜ 運動類型：${esc(vo2Latest.sport)}（共 ${g.vo2_max.length} 筆）` : "尚無資料"}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Garmin 體能年齡</div>
        <div class="kpi-val" style="color:var(--green)">${fa && fa.fitness_age !== null ? fmtVal(fa.fitness_age, "歲") : fmtVal(null)}</div>
        <div class="kpi-foot">${fa ? `實際年齡 ${fa.chronological_age ?? "—"} 歲 ｜ 可達成目標 ${fa.achievable_age ?? "—"} 歲` : "尚無資料"}</div>
      </div>
    </div>
  `;
  bindChartTips(el);
}

let CAL_MONTH = null;
let CAL_SELECTED_DATE = null;

function buildMonthOptions() {
  const s = DATA.strava || {};
  const gc = (DATA.completeness && DATA.completeness.garmin) || {};
  const candidates = [s.earliest_date, gc.earliest_date, s.latest_date, gc.latest_date].filter(Boolean).sort();
  const minYm = candidates.length ? candidates[0].slice(0, 7) : new Date().toISOString().slice(0, 7);
  const maxYm = candidates.length ? candidates[candidates.length - 1].slice(0, 7) : minYm;
  const out = [];
  let [y, m] = minYm.split("-").map(Number);
  const [ey, em] = maxYm.split("-").map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m === 13) { m = 1; y += 1; }
  }
  return out.reverse();
}

function renderCalendarSection() {
  const el = document.getElementById("sec-calendar");
  const actsByDate = (DATA.strava && DATA.strava.calendar_by_date) || {};
  const healthByDate = (DATA.garmin && DATA.garmin.calendar_health) || {};
  const months = buildMonthOptions();
  if (!CAL_MONTH || !months.includes(CAL_MONTH)) {
    CAL_MONTH = months[0] || new Date().toISOString().slice(0, 7);
  }
  if (!CAL_SELECTED_DATE || !CAL_SELECTED_DATE.startsWith(CAL_MONTH)) {
    const monthDates = Object.keys(actsByDate).filter(d => d.startsWith(CAL_MONTH)).sort();
    const healthDates = Object.keys(healthByDate).filter(d => d.startsWith(CAL_MONTH)).sort();
    CAL_SELECTED_DATE = monthDates.length ? monthDates[monthDates.length - 1]
      : (healthDates.length ? healthDates[healthDates.length - 1] : `${CAL_MONTH}-01`);
  }

  const [yr, mo] = CAL_MONTH.split("-").map(Number);
  const firstDay = new Date(yr, mo - 1, 1);
  const daysInMonth = new Date(yr, mo, 0).getDate();
  const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
  const todayIso = new Date().toISOString().slice(0, 10);

  // Monthly Strava + Garmin summary
  let mActs = 0, mSec = 0, mKm = 0, mElev = 0;
  const mSleep = [], mHrv = [], mRhr = [], mSteps = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dIso = `${CAL_MONTH}-${String(d).padStart(2, "0")}`;
    const list = actsByDate[dIso] || [];
    list.forEach(a => {
      mActs += 1;
      mSec += Number(a.moving_seconds || 0);
      mKm += Number(a.distance_km || 0);
      mElev += Number(a.elevation_gain_m || 0);
    });
    const h = healthByDate[dIso];
    if (h) {
      if (h.sl_h !== undefined) mSleep.push(h.sl_h);
      if (h.hrv !== undefined) mHrv.push(h.hrv);
      if (h.rhr !== undefined) mRhr.push(h.rhr);
      if (h.steps !== undefined) mSteps.push(h.steps);
    }
  }
  const avg = arr => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length) : null;
  const mSleepAvg = avg(mSleep), mHrvAvg = avg(mHrv), mRhrAvg = avg(mRhr), mStepsAvg = avg(mSteps);

  const monthOpts = months.map(ym => `<option value="${ym}" ${ym === CAL_MONTH ? "selected" : ""}>${ym.replace("-", " 年 ")} 月</option>`).join("");
  const curIdx = months.indexOf(CAL_MONTH);

  const dowHeaders = ["一", "二", "三", "四", "五", "六", "日"].map(w => `<div class="cal-dow">週${w}</div>`).join("");
  let cellsHtml = "";
  for (let i = 0; i < startOffset; i++) {
    cellsHtml += `<div class="cal-cell empty"></div>`;
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const dIso = `${CAL_MONTH}-${String(d).padStart(2, "0")}`;
    const list = actsByDate[dIso] || [];
    const h = healthByDate[dIso] || null;
    const isSel = dIso === CAL_SELECTED_DATE;
    const isToday = dIso === todayIso;

    const pills = list.slice(0, 2).map(a =>
      `<div class="cal-w-pill" style="background:${sportColor(a.type)}" title="${esc(a.name)}">${a.distance_km > 0 ? `${a.distance_km}k` : esc(a.type)}</div>`
    ).join("") + (list.length > 2 ? `<div class="cal-w-pill" style="background:#475569">+${list.length - 2}</div>` : "");

    const hBadges = h ? [
      h.sl_h !== undefined ? `<span style="color:#a5b4fc">${h.sl_h.toFixed(1)}h</span>` : "",
      h.hrv !== undefined ? `<span style="color:#34d399">${h.hrv}ms</span>` : "",
      h.rhr !== undefined && h.hrv === undefined ? `<span style="color:#fb7185">${h.rhr}♥</span>` : "",
    ].filter(Boolean).join(" ") : "";

    const dots = [
      ...list.slice(0, 3).map(a => `<span class="cal-dot" style="background:${sportColor(a.type)}"></span>`),
      h && h.sl_h !== undefined ? `<span class="cal-dot" style="background:#818cf8"></span>` : "",
      h && h.hrv !== undefined ? `<span class="cal-dot" style="background:#10b981"></span>` : "",
    ].join("");

    cellsHtml += `
      <div class="cal-cell ${isSel ? "selected" : ""} ${isToday ? "today" : ""}" data-date="${dIso}">
        <div class="cal-day-head"><span class="cal-day-num">${d}</span></div>
        ${pills}
        <div class="cal-h-row">${hBadges}</div>
        <div class="cal-dots">${dots}</div>
      </div>`;
  }

  // Selected day detail panel
  const selActs = actsByDate[CAL_SELECTED_DATE] || [];
  const selHealth = healthByDate[CAL_SELECTED_DATE] || null;
  const selObj = new Date(CAL_SELECTED_DATE + "T00:00:00");
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  const selTitle = `${CAL_SELECTED_DATE}（週${weekdays[selObj.getDay()]}）`;

  const selActsHtml = selActs.length
    ? selActs.map(a => `
        <div class="act-card" style="margin-bottom:8px">
          <div class="act-card-top">
            <span class="badge badge-strava">${esc(a.type)}</span>
            <span style="font-size:0.78rem;color:var(--muted)">${esc((a.start_date_local || "").slice(11, 16))}</span>
          </div>
          <div class="act-card-name">${actLink(a)}${fitLink(a)}</div>
          <div class="act-card-metrics">
            <div>距離<strong>${a.distance_km} km</strong></div>
            <div>時間<strong>${esc(a.moving_time)}</strong></div>
            <div>爬升<strong>${a.elevation_gain_m} m</strong></div>
            <div>均心<strong>${a.avg_hr ? Math.round(a.avg_hr) + " bpm" : "—"}</strong></div>
            <div>均功<strong>${a.avg_watts ? Math.round(a.avg_watts) + " W" : "—"}</strong></div>
            <div>均速<strong>${a.avg_speed_kmh ? a.avg_speed_kmh + " km/h" : "—"}</strong></div>
          </div>
        </div>`).join("")
    : `<div class="empty-note">當日無 Strava 運動紀錄（休息日）</div>`;

  const selHealthHtml = selHealth ? `
    <div class="health-chips">
      <div class="health-chip">睡眠時長<strong>${selHealth.sl_h !== undefined ? `${selHealth.sl_h} hr` : "—"}</strong></div>
      <div class="health-chip">睡眠分數<strong>${selHealth.sl_sc !== undefined ? `${selHealth.sl_sc} 分` : "—"}</strong></div>
      <div class="health-chip">夜間 HRV<strong>${selHealth.hrv !== undefined ? `${selHealth.hrv} ms` : "—"}</strong></div>
      <div class="health-chip">Body Battery<strong>${selHealth.bb_h !== undefined ? `${selHealth.bb_l}–${selHealth.bb_h}` : "—"}</strong></div>
      <div class="health-chip">靜止心率<strong>${selHealth.rhr !== undefined ? `${selHealth.rhr} bpm` : "—"}</strong></div>
      <div class="health-chip">平均壓力<strong>${selHealth.st !== undefined ? selHealth.st : "—"}</strong></div>
      <div class="health-chip">步數<strong>${selHealth.steps !== undefined ? selHealth.steps.toLocaleString() : "—"}</strong></div>
      <div class="health-chip">飲水<strong>${selHealth.hyd !== undefined ? `${selHealth.hyd} ml` : "—"}</strong></div>
      <div class="health-chip">體重 / VO2<strong>${selHealth.wt !== undefined ? `${selHealth.wt} kg` : "—"} / ${selHealth.vo2 !== undefined ? selHealth.vo2 : "—"}</strong></div>
    </div>` : `<div class="empty-note">當日無 Garmin 健康紀錄</div>`;

  el.innerHTML = `
    <div class="section-title">訓練日曆（Garmin 健康 ＋ Strava 運動）<span class="section-sub">點選任意日期查看當日運動與恢復詳情</span></div>
    <div class="card">
      <div class="cal-toolbar">
        <div class="cal-nav">
          <button class="btn btn-sm" id="cal-prev" ${curIdx >= months.length - 1 ? "disabled" : ""}>◀</button>
          <select class="input-ctl" id="cal-month-sel" style="min-height:34px;padding:4px 8px">${monthOpts}</select>
          <button class="btn btn-sm" id="cal-next" ${curIdx <= 0 ? "disabled" : ""}>▶</button>
          <button class="btn btn-sm" id="cal-latest">最新</button>
        </div>
        <div style="display:flex;gap:10px;font-size:0.74rem;color:var(--muted)">
          <span><span class="cal-dot" style="background:var(--strava)"></span> 騎乘</span>
          <span><span class="cal-dot" style="background:var(--green)"></span> 跑步/HRV</span>
          <span><span class="cal-dot" style="background:#818cf8"></span> 睡眠</span>
        </div>
      </div>

      <div class="cal-summary">
        <span><strong style="color:var(--strava)">Strava 本月</strong>：${mActs} 次 ｜ ${(mSec / 3600).toFixed(1)} 小時 ｜ ${mKm.toFixed(1)} km ｜ 爬升 ${Math.round(mElev).toLocaleString()} m</span>
        <span><strong style="color:var(--garmin)">Garmin 月均</strong>：睡眠 ${mSleepAvg !== null ? mSleepAvg.toFixed(1) + " hr" : "—"} ｜ HRV ${mHrvAvg !== null ? Math.round(mHrvAvg) + " ms" : "—"} ｜ 靜止心率 ${mRhrAvg !== null ? Math.round(mRhrAvg) + " bpm" : "—"} ｜ 步數 ${mStepsAvg !== null ? Math.round(mStepsAvg).toLocaleString() : "—"}</span>
      </div>

      <div class="cal-grid">${dowHeaders}${cellsHtml}</div>

      <div class="cal-detail" id="cal-detail">
        <div style="font-weight:700;font-size:0.95rem;margin-bottom:10px">📅 ${esc(selTitle)}</div>
        <div class="grid-2">
          <div>
            <div class="kpi-label">Strava 運動紀錄</div>
            ${selActsHtml}
          </div>
          <div>
            <div class="kpi-label">Garmin 健康與恢復</div>
            ${selHealthHtml}
          </div>
        </div>
      </div>
    </div>
  `;

  el.querySelector("#cal-prev")?.addEventListener("click", () => {
    if (curIdx < months.length - 1) { CAL_MONTH = months[curIdx + 1]; renderCalendarSection(); }
  });
  el.querySelector("#cal-next")?.addEventListener("click", () => {
    if (curIdx > 0) { CAL_MONTH = months[curIdx - 1]; renderCalendarSection(); }
  });
  el.querySelector("#cal-latest")?.addEventListener("click", () => {
    CAL_MONTH = months[0];
    CAL_SELECTED_DATE = null;
    renderCalendarSection();
  });
  el.querySelector("#cal-month-sel")?.addEventListener("change", e => {
    CAL_MONTH = e.target.value;
    renderCalendarSection();
  });
  el.querySelectorAll(".cal-cell[data-date]").forEach(cell => {
    cell.addEventListener("click", () => {
      CAL_SELECTED_DATE = cell.dataset.date;
      renderCalendarSection();
    });
  });
}

let SERVER_LIVE = false;
let SYNC_BUSY = false;
let SYNC_LOG = "";
let AUTO_SYNC = null;
let _POLL_TIMER = null;

function fmtSec(sec) {
  const s = Math.max(0, Number(sec || 0));
  const m = Math.floor(s / 60), r = s % 60;
  return `${m} 分 ${String(r).padStart(2, "0")} 秒`;
}

function scheduleAutoPoll() {
  if (_POLL_TIMER) {
    clearTimeout(_POLL_TIMER);
    _POLL_TIMER = null;
  }
  if (!SERVER_LIVE || !AUTO_SYNC || !AUTO_SYNC.active) return;
  _POLL_TIMER = setTimeout(async () => {
    try {
      const r = await fetch("/api/status", { cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        if (j.completeness) DATA.completeness = j.completeness;
        if (j.auto_sync) {
          const prevBatches = AUTO_SYNC.batches_completed || 0;
          const prevState = AUTO_SYNC.state;
          AUTO_SYNC = j.auto_sync;
          if ((AUTO_SYNC.batches_completed || 0) > prevBatches || (prevState === "running" && AUTO_SYNC.state === "completed")) {
            const pr = await fetch("/api/payload", { cache: "no-store" });
            if (pr.ok) {
              const pj = await pr.json();
              if (pj.payload) {
                Object.assign(DATA, pj.payload);
                renderAllSections();
                scheduleAutoPoll();
                return;
              }
            }
          }
        }
        renderSyncSection();
      }
    } catch (_) {}
    scheduleAutoPoll();
  }, 3000);
}

function setSyncBusy(busy, msg) {
  SYNC_BUSY = busy;
  if (msg !== undefined) SYNC_LOG = msg;
  renderSyncSection();
}

async function detectServerMode() {
  if (location.protocol === "file:") return false;
  try {
    const r = await fetch("/api/status", { cache: "no-store" });
    if (!r.ok) return false;
    const j = await r.json();
    SERVER_LIVE = Boolean(j && j.server_mode);
    if (j && j.completeness) DATA.completeness = j.completeness;
    if (j && j.auto_sync) AUTO_SYNC = j.auto_sync;
  } catch (_) {
    SERVER_LIVE = false;
  }
  renderSyncSection();
  scheduleAutoPoll();
  return SERVER_LIVE;
}

async function runSyncApi(endpoint, body, label) {
  if (!SERVER_LIVE) {
    SYNC_LOG = "目前為靜態檢視模式；請雙擊 dashboard/啟動儀錶板.bat 或執行 python dashboard/serve.py 後開啟網頁即可一鍵同步。";
    renderSyncSection();
    return;
  }
  setSyncBusy(true, `正在執行「${label}」...`);
  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    const res = await resp.json();
    if (!resp.ok || res.ok === false) {
      setSyncBusy(false, `失敗：${res.error || resp.statusText}`);
      return;
    }
    if (res.auto_sync) {
      AUTO_SYNC = res.auto_sync;
    }
    if (res.payload) {
      Object.assign(DATA, res.payload);
      renderAllSections();
    } else if (res.completeness) {
      DATA.completeness = res.completeness;
    }
    setSyncBusy(false, res.message || `「${label}」完成！`);
    scheduleAutoPoll();
  } catch (err) {
    setSyncBusy(false, `連線錯誤：${err.message}`);
  }
}

function renderSyncSection() {
  const el = document.getElementById("sec-sync");
  const comp = DATA.completeness || {};
  const sc = comp.strava || {};
  const gc = comp.garmin || {};
  const rl = sc.rate_limit || {};
  const as = AUTO_SYNC || { state: "idle", phase: "待命中", logs: [] };
  const isBusy = Boolean(SYNC_BUSY || as.state === "running");
  const disabledAttr = isBusy ? "disabled" : "";
  const allComplete = (sc.details_missing === 0) && sc.full_history_synced && ((gc.total_error_chunks || 0) === 0) && ((gc.daily_details_missing || 0) === 0);

  let statusBadge = allComplete
    ? `<span class="badge badge-green">本機資料完整</span>`
    : `<span class="badge badge-amber">尚缺 ${sc.details_missing ?? 0} 筆 Strava 詳情</span>`;
  if (as.state === "running") {
    statusBadge = `<span class="badge badge-strava">同步中</span>`;
  } else if (as.state === "waiting_window") {
    statusBadge = `<span class="badge badge-amber">排程倒數（${fmtSec(as.wait_seconds_remaining)}）</span>`;
  } else if (as.state === "completed") {
    statusBadge = `<span class="badge badge-green">全部同步完成</span>`;
  } else if (as.state === "error") {
    statusBadge = `<span class="badge" style="background:rgba(244,63,94,0.2);color:#fb7185">錯誤</span>`;
  }

  const gCats = gc.categories || [];
  const garminRows = gCats.map(c => `
    <tr>
      <td>${esc(c.label)}</td>
      <td class="num">${c.valid_days}${c.span_days ? ` / ${c.span_days}` : ""}</td>
      <td class="num">${c.recent_30_valid !== null ? `${c.recent_30_valid}/30` : "—"}</td>
      <td>${esc(c.latest || "—")}</td>
      <td class="num">${c.error_chunks > 0 ? `<span style="color:var(--rose)">${c.error_chunks}</span>` : "0"}</td>
    </tr>`).join("");

  const missingPreview = (sc.missing_details_preview || []).slice(0, 10);
  const missingListHtml = missingPreview.length
    ? missingPreview.map(a =>
        `<div style="display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--border);font-size:0.82rem">
           <span>${esc(a.date)} <span class="badge badge-strava">${esc(a.type)}</span> ${actLink(a)}${fitLink(a)}</span>
           <span style="color:var(--muted);white-space:nowrap">${a.distance_km} km</span>
         </div>`).join("")
    : `<div class="kpi-foot" style="color:var(--green)">所有已同步活動皆已有 detail.json</div>`;

  const logLines = (as.active || (as.logs && as.logs.length)) ? as.logs.slice(-4).join("\n") : "";
  const combinedLog = [SYNC_LOG, logLines].filter(Boolean).join("\n");

  el.innerHTML = `
    <div class="section-title">資料完整度<span class="section-sub">更新時間：${esc(comp.checked_at || DATA.generated_at)}</span></div>
    <div class="card">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="badge ${SERVER_LIVE ? "badge-green" : "badge-amber"}">${SERVER_LIVE ? "互動模式" : "靜態檢視"}</span>
            ${statusBadge}
          </div>
          <div class="kpi-foot">
            Strava：<strong>${sc.details_cached ?? 0}/${sc.cached_activities ?? 0}</strong> 詳情（${sc.details_pct ?? 0}%）· 額度 15分 <strong>${rl.read_15m_remaining ?? "—"}/${rl.read_15m_limit ?? 100}</strong> · 今日 <strong>${rl.read_day_remaining ?? "—"}/${rl.read_day_limit ?? 1000}</strong><br>
            Garmin：<strong>${gc.earliest_date || "—"} ~ ${gc.latest_date || "—"}</strong>（${gc.total_chunk_files ?? 0} 檔 · ${gc.total_error_chunks ?? 0} 錯誤）
          </div>
        </div>
        ${SERVER_LIVE ? `
          <div>
            ${as.active
              ? `<button class="btn" id="btn-auto-stop" style="border-color:rgba(244,63,94,0.5);color:#fb7185">暫停</button>`
              : `<button class="btn btn-indigo" id="btn-smart-sync" ${disabledAttr}>同步</button>`}
          </div>` : ""}
      </div>
      <div class="prog-track" style="margin-top:10px"><div class="prog-fill" style="width:${sc.details_pct ?? 0}%;background:${sc.details_pct === 100 ? "var(--green)" : "var(--strava)"}"></div></div>
      ${combinedLog ? `<div class="sync-log">${esc(combinedLog)}</div>` : ""}

      <details style="margin-top:10px">
        <summary style="cursor:pointer;font-weight:600;font-size:0.82rem;color:var(--muted)">展開完整度明細（Garmin ${gCats.length} 類 / Strava 尚缺清單）</summary>
        <div style="margin-top:10px">
          <div class="table-wrap">
            <table>
              <thead><tr><th>類別</th><th class="num">有紀錄天數</th><th class="num">近30天</th><th>最新日期</th><th class="num">錯誤</th></tr></thead>
              <tbody>${garminRows}</tbody>
            </table>
          </div>
          <div class="kpi-label" style="margin-top:12px">尚缺 Strava detail.json 預覽（前 ${missingPreview.length} 筆，共缺 ${sc.details_missing ?? 0} 筆）</div>
          ${missingListHtml}
        </div>
      </details>
    </div>
  `;

  el.querySelector("#btn-smart-sync")?.addEventListener("click", () => runSyncApi("/api/sync/smart", {}, "同步"));
  el.querySelector("#btn-auto-stop")?.addEventListener("click", () => runSyncApi("/api/auto_sync/stop", {}, "暫停"));
  updateHeaderSyncBtn();
}

function updateHeaderSyncBtn() {
  const hb = document.getElementById("hdr-sync-btn");
  if (!hb) return;
  if (SYNC_BUSY || (AUTO_SYNC && AUTO_SYNC.state === "running")) {
    hb.textContent = "同步中…";
  } else if (AUTO_SYNC && AUTO_SYNC.state === "waiting_window") {
    hb.textContent = "排程中";
  } else {
    hb.textContent = "同步";
  }
}

function renderAllSections() {
  const ath = DATA.strava.athlete || {};
  const athName = [ath.lastname, ath.firstname].filter(Boolean).join("") || "Athlete";
  const gc = (DATA.completeness && DATA.completeness.garmin) || {};
  const gSpan = gc.earliest_date ? `${gc.earliest_date} ~ ${gc.latest_date}` : "尚無";
  document.getElementById("meta-line").textContent =
    `${athName} ｜ 產生時間：${DATA.generated_at} ｜ Strava ${DATA.strava.total_activities} 筆 ＋ Garmin 健康（${gSpan}）`;
  renderCalendarSection();
  renderSportTab();
  renderHealthTab();
  renderSyncSection();
}

// Init
document.getElementById("hdr-sync-btn")?.addEventListener("click", () => {
  document.getElementById("sec-sync")?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (!SYNC_BUSY && !(AUTO_SYNC && AUTO_SYNC.active)) {
    runSyncApi("/api/sync/smart", {}, "同步");
  }
});
renderAllSections();
detectServerMode();
</script>
</body>
</html>
"""


def build_dashboard_payload(data_dir: Path | None = None) -> dict[str, Any]:
    """Assemble the complete pre-aggregated dashboard JSON payload."""
    root_data = data_dir or get_data_dir()
    today = date.today()
    return {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "strava": aggregate_strava(root_data, today),
        "garmin": aggregate_garmin(root_data, today),
        "completeness": compute_completeness(root_data, today),
    }


def generate_dashboard(output_path: Path | None = None, data_dir: Path | None = None) -> Path:
    """Build the single-file dashboard HTML from synced local Garmin & Strava caches."""
    payload = build_dashboard_payload(data_dir=data_dir)
    target = output_path or (Path(__file__).resolve().parent / "index.html")
    target.parent.mkdir(parents=True, exist_ok=True)
    html = HTML_TEMPLATE.replace("__DASHBOARD_JSON__", json.dumps(payload, ensure_ascii=False))
    target.write_text(html, encoding="utf-8")
    return target


if __name__ == "__main__":
    out = generate_dashboard()
    print(f"Dashboard generated: {out} ({out.stat().st_size} bytes)")
