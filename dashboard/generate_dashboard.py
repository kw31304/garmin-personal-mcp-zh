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

    # Daily workout map for last 30 days (used in Combined tab)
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
  .tabs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 5px;
    background: var(--card);
    border: 1px solid var(--border);
    padding: 4px;
    border-radius: 12px;
    width: 100%;
    max-width: 540px;
  }
  .tab-btn {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--muted);
    font-size: 0.85rem;
    font-weight: 600;
    padding: 10px 6px;
    min-height: 42px;
    border-radius: 9px;
    cursor: pointer;
    transition: all 0.18s ease;
    white-space: nowrap;
  }
  .tab-btn.active[data-tab="sport"] { background: rgba(252, 82, 0, 0.18); color: #ff7b3b; }
  .tab-btn.active[data-tab="health"] { background: rgba(0, 180, 216, 0.18); color: #38bdf8; }
  .tab-btn.active[data-tab="combo"] { background: rgba(16, 185, 129, 0.18); color: #34d399; }
  .tab-btn.active[data-tab="sync"] { background: rgba(129, 140, 248, 0.22); color: #a5b4fc; }
  .panel { display: none; }
  .panel.active { display: block; }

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
    .tabs { max-width: 100%; }
    .tab-btn { font-size: 0.78rem; padding: 8px 4px; }
    .card { padding: 14px; border-radius: 14px; }
    .desktop-table { display: none; }
    .mobile-list { display: block; }
  }
  @media (max-width: 400px) {
    .tabs { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="header">
    <div class="header-inner">
      <div class="brand">
        <h1><span class="dot-strava"></span><span class="dot-garmin"></span> Garmin 健康 ＋ Strava 運動儀錶板</h1>
        <div class="meta-line" id="meta-line"></div>
      </div>
      <nav class="tabs" role="tablist">
        <button class="tab-btn active" data-tab="sport" role="tab">運動 (Strava)</button>
        <button class="tab-btn" data-tab="health" role="tab">健康 (Garmin)</button>
        <button class="tab-btn" data-tab="combo" role="tab">訓練 vs 恢復</button>
        <button class="tab-btn" data-tab="sync" role="tab">資料完整度</button>
      </nav>
    </div>
  </header>

  <section id="tab-sport" class="panel active"></section>
  <section id="tab-health" class="panel"></section>
  <section id="tab-combo" class="panel"></section>
  <section id="tab-sync" class="panel"></section>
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

function renderSportTab() {
  const s = DATA.strava;
  const rh = s.ride_highlights;
  const el = document.getElementById("tab-sport");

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
        <div class="kpi-foot">${actLink(rh.longest_ride)}（${esc(rh.longest_ride.date)}，${esc(rh.longest_ride.moving_time)}）</div>
      </div>
      <div class="card">
        <div class="kpi-label">單次最大爬升（整場）</div>
        <div class="kpi-val" style="color:var(--amber)">${rh.biggest_climb.elevation_gain_m}<span class="kpi-unit">m</span></div>
        <div class="kpi-foot">${actLink(rh.biggest_climb)}（${esc(rh.biggest_climb.date)}，${rh.biggest_climb.distance_km} km）</div>
      </div>
      <div class="card">
        <div class="kpi-label">100 公里級最快整場（95–108 km）</div>
        <div class="kpi-val">${rh.fastest_100k ? esc(rh.fastest_100k.moving_time) : '<span style="color:var(--muted)">尚無資料</span>'}</div>
        <div class="kpi-foot">${rh.fastest_100k ? `${actLink(rh.fastest_100k)}（${esc(rh.fastest_100k.date)}，${rh.fastest_100k.distance_km} km / ${rh.fastest_100k.avg_speed_kmh} km/h）` : "尚無符合距離區間之騎乘"}</div>
      </div>
    </div>` : `<div class="card empty-note">尚無資料</div>`;

  const pbHtml = s.run_pbs.map(p => `
    <div class="card">
      <div class="kpi-label">${esc(p.label)}（整場成績）</div>
      <div class="kpi-val">${p.best ? esc(p.best.moving_time) : '<span style="color:var(--muted);font-size:1rem">尚無資料</span>'}</div>
      <div class="kpi-foot">${p.best ? `${actLink(p.best, p.best.date)} ｜ ${p.best.distance_km} km ｜ ${esc(p.best.avg_pace_per_km || "")}/km` : "未有該距離區間整場跑步紀錄"}</div>
    </div>`).join("");

  const share = s.sport_share_90d;
  const ratioSegments = share.items.map(it =>
    `<div style="width:${it.pct}%;background:${sportColor(it.type)}" title="${esc(it.type)} ${it.pct}%"></div>`
  ).join("");
  const ratioLegend = share.items.map(it =>
    `<div class="legend-item"><span class="legend-swatch" style="background:${sportColor(it.type)}"></span><span>${esc(it.type)}：${it.hours} 小時（${it.pct}% / ${it.count} 次）</span></div>`
  ).join("") || `<span class="empty-note">尚無資料</span>`;

  const desktopRows = s.recent_10.map(a => `
    <tr>
      <td>${esc(a.date)}</td>
      <td><span class="badge badge-strava">${esc(a.type)}</span></td>
      <td>${actLink(a)}</td>
      <td class="num">${a.distance_km} km</td>
      <td class="num">${esc(a.moving_time)}</td>
      <td class="num">${a.elevation_gain_m} m</td>
      <td class="num">${a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : "—"}</td>
      <td class="num">${a.avg_watts ? `${Math.round(a.avg_watts)} W` : "—"}</td>
    </tr>`).join("");

  const mobileCards = s.recent_10.map(a => `
    <div class="act-card">
      <div class="act-card-top">
        <span class="badge badge-strava">${esc(a.type)}</span>
        <span style="font-size:0.78rem;color:var(--muted)">${esc(a.date)}</span>
      </div>
      <div class="act-card-name">${actLink(a)}</div>
      <div class="act-card-metrics">
        <div>距離<strong>${a.distance_km} km</strong></div>
        <div>時間<strong>${esc(a.moving_time)}</strong></div>
        <div>爬升<strong>${a.elevation_gain_m} m</strong></div>
        <div>均心<strong>${a.avg_hr ? Math.round(a.avg_hr) + " bpm" : "—"}</strong></div>
        <div>均功<strong>${a.avg_watts ? Math.round(a.avg_watts) + " W" : "—"}</strong></div>
        <div>負荷<strong>${a.suffer_score ? Math.round(a.suffer_score) : "—"}</strong></div>
      </div>
    </div>`).join("");

  const sportRecRows = s.sport_records.map(r => `
    <tr>
      <td><span class="badge">${esc(r.type)}</span></td>
      <td class="num">${r.count}</td>
      <td class="num">${r.hours} hr</td>
      <td class="num">${r.km.toLocaleString()} km</td>
      <td class="num">${r.elevation_m.toLocaleString()} m</td>
      <td class="num">${actLink(r.longest_dist, `${r.longest_dist.distance_km} km`)}</td>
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

    <div class="section-title">最近 10 筆活動</div>
    <div class="card">
      <div class="desktop-table table-wrap">
        <table>
          <thead><tr><th>日期</th><th>種類</th><th>名稱</th><th class="num">距離</th><th class="num">移動時間</th><th class="num">爬升</th><th class="num">均心</th><th class="num">均功</th></tr></thead>
          <tbody>${desktopRows}</tbody>
        </table>
      </div>
      <div class="mobile-list">${mobileCards}</div>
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
}

function renderHealthTab() {
  const g = DATA.garmin;
  const el = document.getElementById("tab-health");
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

function renderComboTab() {
  const g = DATA.garmin;
  const dw = DATA.strava.daily_30 || {};
  const el = document.getElementById("tab-combo");

  const combined = g.days_30.map(d => {
    const w = dw[d.date] || { hours: 0, km: 0, count: 0, suffer: 0 };
    return { ...d, workout_h: w.hours, workout_km: w.km, workout_cnt: w.count, suffer: w.suffer };
  });

  const rowsHtml = [...combined].reverse().slice(0, 14).map(d => `
    <tr>
      <td>${esc(d.date)}</td>
      <td class="num">${d.workout_cnt > 0 ? `<span class="badge badge-strava">${d.workout_km} km / ${d.workout_h} hr</span>` : "休息日"}</td>
      <td class="num">${d.sleep_h !== null ? `${d.sleep_h} hr (${d.sleep_score ?? "—"})` : "—"}</td>
      <td class="num">${d.hrv !== null ? `${d.hrv} ms` : "—"}</td>
      <td class="num">${d.resting_hr !== null ? `${d.resting_hr} bpm` : "—"}</td>
      <td class="num">${d.bb_high !== null ? `${d.bb_low}–${d.bb_high}` : "—"}</td>
    </tr>`).join("");

  const mobileCombo = [...combined].reverse().slice(0, 14).map(d => `
    <div class="act-card">
      <div class="act-card-top">
        <strong>${esc(d.date)}</strong>
        ${d.workout_cnt > 0 ? `<span class="badge badge-strava">Strava ${d.workout_km} km / ${d.workout_h} hr</span>` : `<span class="badge">休息日</span>`}
      </div>
      <div class="act-card-metrics">
        <div>睡眠<strong>${d.sleep_h !== null ? d.sleep_h + " hr" : "—"}</strong></div>
        <div>HRV<strong>${d.hrv !== null ? d.hrv + " ms" : "—"}</strong></div>
        <div>靜止心率<strong>${d.resting_hr !== null ? d.resting_hr + " bpm" : "—"}</strong></div>
      </div>
    </div>`).join("");

  el.innerHTML = `
    <div class="section-title">訓練負荷 vs 恢復趨勢（近 30 天）<span class="section-sub">Strava 每日騎行/訓練時數 vs Garmin 睡眠與 HRV</span></div>
    <div class="grid-2">
      <div class="card">
        <div class="kpi-label">Strava 每日訓練時數（近 30 天）</div>
        ${renderBarChart("chart-combo-w", combined, {
          valueKey: "workout_h", labelKey: "label", color: "var(--strava)", unit: "小時",
          tipFormatter: d => `${d.date}：${d.workout_h} 小時｜${d.workout_km} km（${d.workout_cnt} 次）｜HRV ${d.hrv ?? "無"}`
        })}
      </div>
      <div class="card">
        <div class="kpi-label">Garmin HRV（ms）與睡眠（小時×10 縮放對照）</div>
        ${renderLineChart("chart-combo-r", combined.map(d => ({
          ...d,
          sleep_x10: d.sleep_h !== null ? Math.round(d.sleep_h * 10) : null
        })), [
          { key: "hrv", label: "HRV(ms)", color: "#10b981" },
          { key: "sleep_x10", label: "睡眠(hr×10)", color: "#818cf8" }
        ], "")}
      </div>
    </div>

    <div class="section-title">近 14 天逐日對照表</div>
    <div class="card">
      <div class="desktop-table table-wrap">
        <table>
          <thead><tr><th>日期</th><th class="num">Strava 訓練</th><th class="num">Garmin 睡眠(分數)</th><th class="num">HRV</th><th class="num">靜止心率</th><th class="num">Body Battery</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      <div class="mobile-list">${mobileCombo}</div>
    </div>
  `;
  bindChartTips(el);
}

let SERVER_LIVE = false;
let REMOTE_COMPARE = null;
let SYNC_BUSY = false;
let SYNC_LOG = "";
let AUTO_SYNC = null;
let _POLL_TIMER = null;
let _LAST_FETCHED_SESSION = 0;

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
                renderAllTabs();
                scheduleAutoPoll();
                return;
              }
            }
          }
        }
        renderSyncTab();
      }
    } catch (_) {}
    scheduleAutoPoll();
  }, 3000);
}

function setSyncBusy(busy, msg) {
  SYNC_BUSY = busy;
  if (msg !== undefined) SYNC_LOG = msg;
  renderSyncTab();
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
  renderSyncTab();
  scheduleAutoPoll();
  return SERVER_LIVE;
}

async function runSyncApi(endpoint, body, label) {
  if (!SERVER_LIVE) {
    SYNC_LOG = "目前為靜態 HTML 檢視模式，無法直接從瀏覽器呼叫 Python。\n請執行：python D:\\garmin-personal-mcp-zh\\dashboard\\serve.py（或雙擊 啟動儀錶板.bat）後從 http://127.0.0.1:8765 開啟。";
    renderSyncTab();
    return;
  }
  setSyncBusy(true, `正在執行「${label}」...（請稍候，遵守 API 頻率限制）`);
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
    if (endpoint === "/api/compare_remote") {
      REMOTE_COMPARE = res.remote;
    }
    if (res.auto_sync) {
      AUTO_SYNC = res.auto_sync;
    }
    if (res.payload) {
      Object.assign(DATA, res.payload);
      renderAllTabs();
    } else if (res.completeness) {
      DATA.completeness = res.completeness;
    }
    setSyncBusy(false, res.message || `「${label}」完成！`);
    scheduleAutoPoll();
  } catch (err) {
    setSyncBusy(false, `連線錯誤：${err.message}`);
  }
}

function renderSyncTab() {
  const el = document.getElementById("tab-sync");
  const comp = DATA.completeness || {};
  const sc = comp.strava || {};
  const gc = comp.garmin || {};
  const rl = sc.rate_limit || {};
  const osc = sc.official_stats_compare || {};
  const autoRunningNow = Boolean(AUTO_SYNC && AUTO_SYNC.state === "running");
  const disabledAttr = (SYNC_BUSY || autoRunningNow) ? "disabled" : "";

  const as = AUTO_SYNC || { state: "idle", phase: "待命中", logs: [] };
  const autoBadge = as.state === "running"
    ? `<span class="badge badge-strava">排程執行中</span>`
    : as.state === "waiting_window"
      ? `<span class="badge badge-amber">等待額度重置（倒數 ${fmtSec(as.wait_seconds_remaining)}）</span>`
      : as.state === "completed"
        ? `<span class="badge badge-green">全部補齊完成</span>`
        : as.state === "stopped"
          ? `<span class="badge">已暫停</span>`
          : as.state === "error"
            ? `<span class="badge" style="background:rgba(244,63,94,0.2);color:#fb7185">錯誤</span>`
            : `<span class="badge">待命中</span>`;

  const autoCard = SERVER_LIVE ? `
    <div class="card" style="margin-bottom:14px;border-color:rgba(129,140,248,0.4)">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px">
        <div>
          <div class="kpi-label" style="margin-bottom:4px">智慧自動補齊排程（跨 15 分鐘視窗自動續抓至 100%）</div>
          <div style="font-size:0.9rem">${autoBadge} <strong>${esc(as.phase || "")}</strong> ｜ 本階段已補抓 <strong>${as.fetched_this_session || 0}</strong> 筆</div>
          ${as.next_run_at && as.state === "waiting_window" ? `<div class="kpi-foot">下次自動續抓時間：${esc(as.next_run_at)}</div>` : ""}
        </div>
        <div class="ctl-row" style="margin:0">
          ${as.active
            ? `<button class="btn" id="btn-auto-stop" style="border-color:rgba(244,63,94,0.5);color:#fb7185">暫停自動排程</button>`
            : `<button class="btn btn-indigo" id="btn-auto-start">啟動自動排程補齊全部</button>`}
        </div>
      </div>
      ${(as.logs && as.logs.length) ? `<div class="sync-log">${esc(as.logs.slice(-6).join("\n"))}</div>` : ""}
    </div>` : "";

  const modeBanner = SERVER_LIVE
    ? `<div class="status-banner" style="border-color:rgba(16,185,129,0.45)">
         <div><span class="badge badge-green">本機互動伺服器連線中</span> 可直接比對 Garmin / Strava 遠端並一鍵手動補齊本機資料。</div>
         <div class="ctl-row" style="margin:0">
           <button class="btn btn-indigo" id="btn-compare-remote" ${disabledAttr}>立即與遠端 API 比對</button>
           <button class="btn btn-sm" id="btn-rebuild-html" ${disabledAttr}>重新計算本機</button>
         </div>
       </div>`
    : `<div class="status-banner" style="border-color:rgba(245,158,11,0.45)">
         <div><span class="badge badge-amber">靜態離線檢視模式</span> 本頁僅顯示本機快照；若要在網頁上直接按按鈕補齊資料，請執行 <code>python dashboard/serve.py</code>（或雙擊 <code>dashboard/啟動儀錶板.bat</code>）。</div>
       </div>`;

  let remoteHtml = "";
  if (REMOTE_COMPARE) {
    const sr = REMOTE_COMPARE.strava_remote || {};
    const gr = REMOTE_COMPARE.garmin_remote || {};
    remoteHtml = `
      <div class="grid-2" style="margin-bottom:14px">
        <div class="card">
          <div class="kpi-label">Strava 遠端即時比對（${esc(REMOTE_COMPARE.checked_at)}）</div>
          ${sr.ok ? `
            <div style="font-size:0.9rem">
              本機活動：<strong>${sr.local_total}</strong> 筆 ｜ 遠端官方核心統計：<strong>${sr.official_core_total}</strong> 筆<br>
              最新遠端活動：${sr.remote_latest ? `${actLink(sr.remote_latest)}（${esc(sr.remote_latest.date)}）` : "無"}<br>
              <span style="color:${sr.new_activities_missing_locally > 0 ? "var(--amber)" : "var(--green)"}">
                ${sr.new_activities_missing_locally > 0 ? `發現 ${sr.new_activities_missing_locally} 筆遠端新活動尚未同步至本機！` : "活動清單已與 Strava 遠端最新狀態一致"}
              </span>
            </div>` : `<div class="empty-note">Strava 比對錯誤：${esc(sr.error)}</div>`}
        </div>
        <div class="card">
          <div class="kpi-label">Garmin 遠端即時比對（近 5 天 ${esc(gr.checked_range || "")}）</div>
          ${gr.ok ? `
            <div style="font-size:0.9rem">
              遠端最新：睡眠 ${esc(gr.remote_latest?.sleep || "無")} ｜ 步數 ${esc(gr.remote_latest?.steps || "無")} ｜ HRV ${esc(gr.remote_latest?.hrv || "無")}<br>
              本機最新：睡眠 ${esc(gr.local_latest?.sleep || "無")} ｜ 步數 ${esc(gr.local_latest?.steps || "無")} ｜ HRV ${esc(gr.local_latest?.hrv || "無")}<br>
              <span style="color:${gr.in_sync ? "var(--green)" : "var(--amber)"}">
                ${gr.in_sync ? "近 5 天健康數據已與 Garmin 遠端一致" : esc((gr.unsynced_notices || []).join("；"))}
              </span>
            </div>` : `<div class="empty-note">Garmin 比對錯誤：${esc(gr.error)}</div>`}
        </div>
      </div>`;
  }

  const missingPreview = sc.missing_details_preview || [];
  const missingDesktop = missingPreview.map(a => `
    <tr>
      <td>${esc(a.date)}</td>
      <td><span class="badge badge-strava">${esc(a.type)}</span></td>
      <td>${actLink(a)}</td>
      <td class="num">${a.distance_km} km</td>
      <td class="num"><button class="btn btn-strava btn-sm btn-fetch-one" data-id="${esc(a.activity_id)}" ${disabledAttr}>補抓此筆</button></td>
    </tr>`).join("");
  const missingMobile = missingPreview.map(a => `
    <div class="act-card">
      <div class="act-card-top">
        <span class="badge badge-strava">${esc(a.type)}</span>
        <span style="font-size:0.78rem;color:var(--muted)">${esc(a.date)}</span>
      </div>
      <div class="act-card-name">${actLink(a)}（${a.distance_km} km）</div>
      <button class="btn btn-strava btn-sm btn-fetch-one" data-id="${esc(a.activity_id)}" ${disabledAttr}>補抓此筆 detail.json</button>
    </div>`).join("");

  const gCats = gc.categories || [];
  const garminDesktop = gCats.map(c => `
    <tr>
      <td>${esc(c.label)}</td>
      <td class="num">${c.valid_days}${c.span_days ? ` / ${c.span_days}` : ""}</td>
      <td class="num">${c.pct_span !== null ? `${c.pct_span}%` : "—"}</td>
      <td class="num">${c.recent_30_valid !== null ? `${c.recent_30_valid}/30 (${c.pct_30d}%)` : "—"}</td>
      <td>${esc(c.earliest || "—")} ~ ${esc(c.latest || "—")}</td>
      <td class="num">${c.error_chunks > 0 ? `<span style="color:var(--rose)">${c.error_chunks} 錯</span>` : `<span style="color:var(--green)">0</span>`}</td>
    </tr>`).join("");
  const garminMobile = gCats.map(c => `
    <div class="act-card">
      <div class="act-card-top">
        <strong>${esc(c.label)}</strong>
        ${c.error_chunks > 0 ? `<span class="badge" style="background:rgba(244,63,94,0.2);color:#fb7185">${c.error_chunks} 錯誤區塊</span>` : `<span class="badge badge-green">無錯誤</span>`}
      </div>
      <div class="act-card-metrics">
        <div>總天數<strong>${c.valid_days}${c.pct_span !== null ? ` (${c.pct_span}%)` : ""}</strong></div>
        <div>近30天<strong>${c.recent_30_valid !== null ? `${c.recent_30_valid}/30` : "—"}</strong></div>
        <div>最新日期<strong>${esc(c.latest || "—")}</strong></div>
      </div>
      ${c.recent_30_missing && c.recent_30_missing.length ? `<div class="kpi-foot">近 30 天無紀錄日：${esc(c.recent_30_missing.join(", "))}</div>` : ""}
    </div>`).join("");

  const defaultGarminStart = gc.latest_date || "2023-06-22";

  el.innerHTML = `
    <div class="section-title">本機與遠端資料完整度比對<span class="section-sub">快照計算時間：${esc(comp.checked_at || DATA.generated_at)}</span></div>
    ${modeBanner}
    ${autoCard}
    ${SYNC_LOG ? `<div class="sync-log">${esc(SYNC_LOG)}</div>` : ""}
    ${remoteHtml}

    <div class="section-title">Strava 本機完整度與手動補齊<span class="section-sub">${esc(sc.data_dir || "")}</span></div>
    <div class="grid-kpi">
      <div class="card">
        <div class="kpi-label">活動清單索引（activities_index）</div>
        <div class="kpi-val" style="color:var(--strava)">${sc.cached_activities ?? 0}<span class="kpi-unit">筆</span></div>
        <div class="kpi-foot">${sc.full_history_synced ? "✅ 已完整回溯歷史" : "⚠️ 尚未完整回溯"} ｜ ${esc(sc.earliest_date || "—")} ~ ${esc(sc.latest_date || "—")}</div>
      </div>
      <div class="card">
        <div class="kpi-label">官方 stats vs 本機比對</div>
        <div class="kpi-val">${osc.official_core_total ?? "—"}<span class="kpi-unit">vs ${sc.cached_activities ?? 0}</span></div>
        <div class="kpi-foot">Ride ${osc.official_ride ?? "—"} vs ${osc.local_ride_only ?? 0}（含虛擬騎乘 ${osc.local_ride_all ?? 0}）｜ Run ${osc.official_run ?? "—"} vs ${osc.local_run ?? 0}</div>
      </div>
      <div class="card">
        <div class="kpi-label">活動詳情（detail.json）完整度</div>
        <div class="kpi-val" style="color:var(--indigo)">${sc.details_pct ?? 0}<span class="kpi-unit">%</span></div>
        <div class="prog-track"><div class="prog-fill" style="width:${sc.details_pct ?? 0}%;background:var(--strava)"></div></div>
        <div class="kpi-foot">已下載 ${sc.details_cached ?? 0} 筆 ／ 尚缺 ${sc.details_missing ?? 0} 筆</div>
      </div>
      <div class="card">
        <div class="kpi-label">Strava 免費 API 額度</div>
        <div class="kpi-val" style="color:var(--green)">${rl.read_15m_remaining ?? "—"}<span class="kpi-unit">/ ${rl.read_15m_limit ?? 100}</span></div>
        <div class="kpi-foot">15 分鐘已用 ${rl.read_15m_used ?? 0} ｜ 今日剩餘 ${rl.read_day_remaining ?? "—"} / ${rl.read_day_limit ?? 1000}</div>
      </div>
    </div>

    <div class="card" style="margin-top:12px">
      <div class="kpi-label">Strava 手動補齊控制（受 15 分鐘 100 次免費讀取上限保護）</div>
      <div class="ctl-row">
        <button class="btn btn-strava" id="btn-strava-index" ${disabledAttr}>補齊最新 Strava 活動（增量）</button>
        <button class="btn" id="btn-strava-backfill" ${disabledAttr}>完整重掃活動清單</button>
        <select class="input-ctl" id="sel-detail-budget" ${disabledAttr}>
          <option value="20">補抓 20 筆 detail.json</option>
          <option value="50">補抓 50 筆 detail.json</option>
          <option value="80" selected>補抓 80 筆 detail.json（建議上限）</option>
        </select>
        <button class="btn btn-strava" id="btn-strava-details" ${disabledAttr}>開始補抓詳情</button>
      </div>
      ${missingPreview.length ? `
        <div class="kpi-label" style="margin-top:14px">尚缺 detail.json 的最新活動（顯示前 ${missingPreview.length} 筆，共缺 ${sc.details_missing} 筆）</div>
        <div class="desktop-table table-wrap">
          <table>
            <thead><tr><th>日期</th><th>種類</th><th>活動名稱</th><th class="num">距離</th><th class="num">操作</th></tr></thead>
            <tbody>${missingDesktop}</tbody>
          </table>
        </div>
        <div class="mobile-list">${missingMobile}</div>` : `<div class="kpi-foot" style="color:var(--green);margin-top:12px">🎉 所有已同步的 Strava 活動均已有 detail.json！</div>`}
    </div>

    <div class="section-title">Garmin 健康數據本機完整度與手動補齊<span class="section-sub">${esc(gc.data_dir || "")}</span></div>
    <div class="grid-kpi">
      <div class="card">
        <div class="kpi-label">Garmin 涵蓋期間</div>
        <div class="kpi-val" style="color:var(--garmin)">${gc.span_days ?? 0}<span class="kpi-unit">天</span></div>
        <div class="kpi-foot">${esc(gc.earliest_date || "—")} ~ ${esc(gc.latest_date || "—")}</div>
      </div>
      <div class="card">
        <div class="kpi-label">本機 Raw 區塊檔數</div>
        <div class="kpi-val">${gc.total_chunk_files ?? 0}<span class="kpi-unit">檔</span></div>
        <div class="kpi-foot">涵蓋睡眠、HRV、Body Battery、步數、壓力、VO2 Max、體重</div>
      </div>
      <div class="card">
        <div class="kpi-label">錯誤／待修復區塊</div>
        <div class="kpi-val" style="color:${(gc.total_error_chunks || 0) > 0 ? "var(--rose)" : "var(--green)"}">${gc.total_error_chunks ?? 0}<span class="kpi-unit">個</span></div>
        <div class="kpi-foot">${(gc.total_error_chunks || 0) > 0 ? "建議點擊下方「重抓錯誤／缺漏區塊」" : "所有已抓區塊皆無錯誤"}</div>
      </div>
    </div>

    <div class="card" style="margin-top:12px">
      <div class="kpi-label">Garmin 手動補齊控制</div>
      <div class="ctl-row">
        <button class="btn btn-garmin" id="btn-garmin-recent" ${disabledAttr}>快速補齊近 14 天健康數據</button>
        <button class="btn" id="btn-garmin-repair" ${disabledAttr}>重抓錯誤／缺漏區塊</button>
        <input class="input-ctl" type="date" id="inp-garmin-start" value="${esc(defaultGarminStart)}" ${disabledAttr} />
        <button class="btn btn-garmin" id="btn-garmin-range" ${disabledAttr}>從指定日期補齊至今</button>
      </div>
      <div class="desktop-table table-wrap" style="margin-top:14px">
        <table>
          <thead><tr><th>健康類別</th><th class="num">有紀錄天數</th><th class="num">全區間佔比</th><th class="num">近 30 天</th><th>日期範圍</th><th class="num">錯誤區塊</th></tr></thead>
          <tbody>${garminDesktop}</tbody>
        </table>
      </div>
      <div class="mobile-list" style="margin-top:12px">${garminMobile}</div>
    </div>
  `;

  el.querySelector("#btn-auto-start")?.addEventListener("click", () => runSyncApi("/api/auto_sync/start", {}, "啟動智慧自動排程"));
  el.querySelector("#btn-auto-stop")?.addEventListener("click", () => runSyncApi("/api/auto_sync/stop", {}, "暫停智慧自動排程"));
  el.querySelector("#btn-compare-remote")?.addEventListener("click", () => runSyncApi("/api/compare_remote", {}, "遠端完整度比對"));
  el.querySelector("#btn-rebuild-html")?.addEventListener("click", () => runSyncApi("/api/rebuild", {}, "重新整理本機完整度"));
  el.querySelector("#btn-strava-index")?.addEventListener("click", () => runSyncApi("/api/sync/strava_index", { full_backfill: false }, "補齊最新 Strava 活動"));
  el.querySelector("#btn-strava-backfill")?.addEventListener("click", () => runSyncApi("/api/sync/strava_index", { full_backfill: true }, "完整重掃 Strava 活動清單"));
  el.querySelector("#btn-strava-details")?.addEventListener("click", () => {
    const budget = Number(el.querySelector("#sel-detail-budget")?.value || 80);
    runSyncApi("/api/sync/strava_details", { detail_budget: budget }, `補抓 ${budget} 筆 Strava detail.json`);
  });
  el.querySelectorAll(".btn-fetch-one").forEach(btn => {
    btn.addEventListener("click", () => runSyncApi("/api/sync/strava_details", { activity_id: btn.dataset.id }, `補抓活動 ${btn.dataset.id} 詳情`));
  });
  el.querySelector("#btn-garmin-recent")?.addEventListener("click", () => runSyncApi("/api/sync/garmin", { mode: "recent", days: 14 }, "補齊近 14 天 Garmin 健康數據"));
  el.querySelector("#btn-garmin-repair")?.addEventListener("click", () => runSyncApi("/api/sync/garmin", { mode: "repair" }, "重抓 Garmin 錯誤與缺漏區塊"));
  el.querySelector("#btn-garmin-range")?.addEventListener("click", () => {
    const startVal = el.querySelector("#inp-garmin-start")?.value || defaultGarminStart;
    runSyncApi("/api/sync/garmin", { mode: "range", start: startVal }, `從 ${startVal} 補齊 Garmin 健康數據`);
  });
}

function renderAllTabs() {
  const ath = DATA.strava.athlete || {};
  const athName = [ath.lastname, ath.firstname].filter(Boolean).join("") || "Athlete";
  const gc = (DATA.completeness && DATA.completeness.garmin) || {};
  const gSpan = gc.earliest_date ? `${gc.earliest_date} ~ ${gc.latest_date}` : "尚無";
  document.getElementById("meta-line").textContent =
    `${athName} ｜ 產生時間：${DATA.generated_at} ｜ Strava ${DATA.strava.total_activities} 筆 ＋ Garmin 健康（${gSpan}）`;
  renderSportTab();
  renderHealthTab();
  renderComboTab();
  renderSyncTab();
}

// Init
renderAllTabs();
detectServerMode();

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const t = btn.dataset.tab;
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".panel").forEach(p => p.classList.toggle("active", p.id === `tab-${t}`));
  });
});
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
