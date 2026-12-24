#!/usr/bin/env python3
"""Generate the multi-page Garmin + Strava dashboard and shared assets/data.js."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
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
from garmin_personal_mcp.config import fmt_duration, get_data_dir, load_dotenv, read_json
from garmin_personal_mcp.geocoder import resolve_activity_locations
from garmin_personal_mcp.strava_client import LABELS, RUN_SPORT_TYPES, TARGETS, slim_strava_activity
from starred_prefs import load_starred_prefs


def _downsample_segment_profile(streams: Any, max_points: int = 120) -> list[list[float]]:
    """Convert Strava segment streams into compact [dist_km, alt_m, lat, lng] samples."""
    if not isinstance(streams, dict):
        return []
    dists = (streams.get("distance") or {}).get("data")
    alts = (streams.get("altitude") or {}).get("data")
    latlngs = (streams.get("latlng") or {}).get("data")
    if not isinstance(dists, list) or not isinstance(alts, list):
        return []
    n = min(len(dists), len(alts))
    if n < 2:
        return []
    has_ll = isinstance(latlngs, list) and len(latlngs) >= n
    if n <= max_points:
        indices = list(range(n))
    else:
        step = (n - 1) / (max_points - 1)
        indices = [round(k * step) for k in range(max_points - 1)] + [n - 1]
    out: list[list[float]] = []
    for i in indices:
        try:
            dk = round(float(dists[i]) / 1000.0, 3)
            am = round(float(alts[i]), 1)
        except (TypeError, ValueError):
            continue
        if has_ll and isinstance(latlngs[i], list) and len(latlngs[i]) == 2:
            try:
                out.append([dk, am, round(float(latlngs[i][0]), 5), round(float(latlngs[i][1]), 5)])
                continue
            except (TypeError, ValueError):
                pass
        out.append([dk, am])
    return out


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

    # Full-history daily calendar map + starred segment efforts (single pass over detail.json)
    starred_doc = read_json(strava_dir / "starred_segments.json", {}) or {}
    raw_starred = starred_doc.get("segments") if isinstance(starred_doc, dict) else []
    starred_map: dict[str, dict[str, Any]] = {}
    for seg in (raw_starred or []):
        if not isinstance(seg, dict) or seg.get("id") is None:
            continue
        sid = str(seg["id"])
        dist_m = float(seg.get("distance") or 0)
        avg_grade = float(seg.get("average_grade") or 0)
        elev_low = seg.get("elevation_low")
        elev_high = seg.get("elevation_high")
        elev_diff = round(float(elev_high) - float(elev_low), 1) if (elev_high is not None and elev_low is not None) else 0.0
        gain_raw = seg.get("total_elevation_gain")
        seg_det = read_json(strava_dir / "segments" / f"{sid}.json", {}) or {}
        if gain_raw is None:
            gain_raw = seg_det.get("total_elevation_gain")
        total_gain = round(float(gain_raw), 1) if gain_raw is not None else None
        max_grade_raw = seg_det.get("maximum_grade") if seg_det.get("maximum_grade") is not None else seg.get("maximum_grade")
        max_grade = round(float(max_grade_raw), 1) if max_grade_raw is not None else None
        seg_map = seg_det.get("map") if isinstance(seg_det.get("map"), dict) else (seg.get("map") if isinstance(seg.get("map"), dict) else {})
        polyline = seg_map.get("polyline") or None
        start_ll = seg_det.get("start_latlng") or seg.get("start_latlng")
        end_ll = seg_det.get("end_latlng") or seg.get("end_latlng")
        start_latlng = [round(float(start_ll[0]), 6), round(float(start_ll[1]), 6)] if isinstance(start_ll, list) and len(start_ll) == 2 else None
        end_latlng = [round(float(end_ll[0]), 6), round(float(end_ll[1]), 6)] if isinstance(end_ll, list) and len(end_ll) == 2 else None
        xoms = seg_det.get("xoms") if isinstance(seg_det.get("xoms"), dict) else {}
        kom = xoms.get("kom") or xoms.get("overall") or None
        qom = xoms.get("qom") or None
        seg_streams = read_json(strava_dir / "segments" / f"{sid}_streams.json", {}) or {}
        elev_profile = _downsample_segment_profile(seg_streams)
        is_uphill = avg_grade >= 1.5 and elev_diff > 0

        pr_raw = seg.get("athlete_pr_effort") if isinstance(seg.get("athlete_pr_effort"), dict) else None
        official_pr = None
        if pr_raw and pr_raw.get("elapsed_time"):
            pr_sec = int(pr_raw["elapsed_time"])
            pr_aid = str(pr_raw.get("activity_id_str") or pr_raw.get("activity_id") or "")
            official_pr = {
                "elapsed_seconds": pr_sec,
                "elapsed_time": fmt_duration(pr_sec),
                "date": str(pr_raw.get("start_date_local") or pr_raw.get("start_date") or "")[:10],
                "activity_id": pr_aid or None,
                "url": f"https://www.strava.com/activities/{pr_aid}" if pr_aid else None,
                "avg_speed_kmh": round((dist_m / 1000) / (pr_sec / 3600), 1) if dist_m > 0 and pr_sec > 0 else None,
                "vam": round(elev_diff / (pr_sec / 3600)) if is_uphill and pr_sec > 0 else None,
                "is_kom": bool(pr_raw.get("is_kom")),
            }

        starred_map[sid] = {
            "id": sid,
            "name": seg.get("name") or f"Segment {sid}",
            "url": f"https://www.strava.com/segments/{sid}",
            "activity_type": seg.get("activity_type") or "Ride",
            "climb_category": int(seg.get("climb_category") or 0),
            "distance_km": round(dist_m / 1000, 2),
            "distance_m": round(dist_m, 1),
            "average_grade": round(avg_grade, 1),
            "elev_low": round(float(elev_low), 1) if elev_low is not None else None,
            "elev_high": round(float(elev_high), 1) if elev_high is not None else None,
            "elev_diff": elev_diff,
            "total_elevation_gain": total_gain,
            "max_grade": max_grade,
            "kom": kom,
            "qom": qom,
            "start_latlng": start_latlng,
            "end_latlng": end_latlng,
            "polyline": polyline,
            "elev_profile": elev_profile,
            "is_uphill": is_uphill,
            "official_pr": official_pr,
            "attempts": [],
        }

    calendar_by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)
    loc_map = resolve_activity_locations(acts, data_dir)
    detail_dir = strava_dir / "activities"
    for a in acts:
        d_str = act_date(a)
        if d_str:
            item = slim_strava_activity(a)
            aid = item.get("activity_id")
            if aid and str(aid) in loc_map:
                item["location"] = loc_map[str(aid)]
            if aid:
                det_path = detail_dir / str(aid) / "detail.json"
                if det_path.is_file():
                    det = read_json(det_path, {}) or {}
                    if det.get("calories") is not None:
                        item["calories"] = int(round(float(det["calories"])))
                    if starred_map:
                        for eff in (det.get("segment_efforts") or []):
                            seg = eff.get("segment") or {}
                            sid = str(seg.get("id") or "")
                            if sid not in starred_map:
                                continue
                            s_info = starred_map[sid]
                            et = int(eff.get("elapsed_time") or 0)
                            if et <= 0:
                                continue
                            dist_m = s_info["distance_m"]
                            s_info["attempts"].append({
                                "date": d_str,
                                "start_date_local": eff.get("start_date_local") or det.get("start_date_local") or d_str,
                                "activity_id": str(aid),
                                "activity_name": a.get("name") or det.get("name") or str(aid),
                                "url": f"https://www.strava.com/activities/{aid}",
                                "export_original_url": f"https://www.strava.com/activities/{aid}/export_original",
                                "elapsed_seconds": et,
                                "elapsed_time": fmt_duration(et),
                                "elapsed_min": round(et / 60, 2),
                                "avg_speed_kmh": round((dist_m / 1000) / (et / 3600), 1) if dist_m > 0 else None,
                                "vam": round(s_info["elev_diff"] / (et / 3600)) if s_info["is_uphill"] else None,
                                "avg_hr": round(float(eff["average_heartrate"]), 1) if eff.get("average_heartrate") is not None else None,
                                "avg_watts": round(float(eff["average_watts"]), 1) if eff.get("average_watts") is not None else None,
                                "pr_rank": eff.get("pr_rank"),
                                "kom_rank": eff.get("kom_rank"),
                            })
            calendar_by_date[d_str].append(item)

    starred_segments: list[dict[str, Any]] = []
    for s_info in starred_map.values():
        atts = sorted(s_info["attempts"], key=lambda x: x["start_date_local"])
        s_info["attempts"] = atts
        s_info["attempt_count"] = len(atts)
        s_info["best_local"] = min(atts, key=lambda x: x["elapsed_seconds"]) if atts else None
        s_info["latest"] = atts[-1] if atts else None
        vams = [x["vam"] for x in atts if x.get("vam") is not None]
        s_info["vam_best"] = max(vams) if vams else (s_info["official_pr"]["vam"] if s_info["official_pr"] else None)
        s_info["vam_latest"] = atts[-1].get("vam") if atts else None
        starred_segments.append(s_info)
    starred_segments.sort(
        key=lambda x: (
            -x["attempt_count"],
            -(x["vam_best"] or 0),
            -x["distance_km"],
        )
    )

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
        "geo_enriched": 2,
        "starred_segments": starred_segments,
        "starred_prefs": load_starred_prefs(strava_dir.parent),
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

    # Daily summaries (resting HR + stress + calories)
    rhr_by_date: dict[str, int] = {}
    stress_by_date: dict[str, int] = {}
    cal_by_date: dict[str, dict[str, int]] = {}
    for chunk in _load_garmin_chunks(raw_dir, "daily_summaries"):
        rows = chunk.get("data", []) if isinstance(chunk, dict) else []
        for r in rows:
            d = r.get("calendarDate")
            if not d:
                continue
            rhr = (r.get("heartRate") or {}).get("restingValue")
            st = (r.get("stress") or {}).get("avgLevel")
            cals = r.get("calories") or {}
            if rhr is not None:
                rhr_by_date[d] = rhr
            if st is not None and st >= 0:
                stress_by_date[d] = st
            if cals.get("burnedTotal") is not None:
                cal_entry: dict[str, int] = {"tot": int(round(float(cals["burnedTotal"])))}
                if cals.get("burnedActive") is not None:
                    cal_entry["act"] = int(round(float(cals["burnedActive"])))
                if cals.get("burnedResting") is not None:
                    cal_entry["rest"] = int(round(float(cals["burnedResting"])))
                cal_by_date[d] = cal_entry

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

    # Garmin Activities EPOC & Training Effects
    g_act_idx = read_json(raw_dir / "activities" / "activities_index.json", {}) or {}
    g_acts = list((g_act_idx.get("activities") or {}).values())
    epoc_by_date: dict[str, dict[str, Any]] = {}
    epoc_act_count = 0
    for a in g_acts:
        if not isinstance(a, dict):
            continue
        d_str = str(a.get("startTimeLocal") or a.get("startTimeGMT") or "")[:10]
        load = a.get("activityTrainingLoad")
        aero = a.get("aerobicTrainingEffect")
        anaero = a.get("anaerobicTrainingEffect")
        lbl = a.get("trainingEffectLabel")
        if not d_str or load is None:
            continue
        epoc_act_count += 1
        cur = epoc_by_date.setdefault(d_str, {"epoc": 0.0, "cnt": 0, "aero_te": None, "anaero_te": None, "te_lbl": None})
        cur["epoc"] = round(cur["epoc"] + float(load), 1)
        cur["cnt"] += 1
        if aero is not None:
            av = round(float(aero), 1)
            if cur["aero_te"] is None or av > cur["aero_te"]:
                cur["aero_te"] = av
                if lbl:
                    cur["te_lbl"] = lbl
        if anaero is not None:
            nv = round(float(anaero), 1)
            if cur["anaero_te"] is None or nv > cur["anaero_te"]:
                cur["anaero_te"] = nv
        if not cur["te_lbl"] and lbl:
            cur["te_lbl"] = lbl

    # Build 30-day aligned series (including daily EPOC & 7-day rolling EPOC)
    days_30 = []
    for i in range(29, -1, -1):
        d_obj = today - timedelta(days=i)
        d_iso = d_obj.isoformat()
        sl = sleep_by_date.get(d_iso) or {}
        hv = hrv_by_date.get(d_iso) or {}
        bb = bb_by_date.get(d_iso) or {}
        st = steps_by_date.get(d_iso) or {}
        ep = epoc_by_date.get(d_iso) or {}
        roll_7 = sum(
            (epoc_by_date.get((d_obj - timedelta(days=off)).isoformat()) or {}).get("epoc", 0.0)
            for off in range(7)
        )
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
            "epoc": ep.get("epoc"),
            "epoc_7d": round(roll_7, 1) if epoc_act_count > 0 else None,
        })

    # Weekly EPOC (last 12 ISO weeks, Monday-start)
    cur_monday = today - timedelta(days=today.weekday())
    epoc_wk_order = []
    epoc_wk_buckets: dict[str, dict[str, Any]] = {}
    for i in range(11, -1, -1):
        wk_start = cur_monday - timedelta(days=i * 7)
        key = wk_start.isoformat()
        epoc_wk_order.append(key)
        epoc_wk_buckets[key] = {"label": wk_start.strftime("%m/%d"), "week_start": key, "epoc": 0.0, "count": 0}
    for d_iso, ep in epoc_by_date.items():
        try:
            d_obj = date.fromisoformat(d_iso)
        except ValueError:
            continue
        wk_key = (d_obj - timedelta(days=d_obj.weekday())).isoformat()
        if wk_key in epoc_wk_buckets:
            b = epoc_wk_buckets[wk_key]
            b["epoc"] = round(b["epoc"] + float(ep["epoc"]), 1)
            b["count"] += int(ep["cnt"])
    epoc_weekly_12 = [epoc_wk_buckets[k] for k in epoc_wk_order]

    load_7d = round(sum((epoc_by_date.get((today - timedelta(days=off)).isoformat()) or {}).get("epoc", 0.0) for off in range(7)), 1)
    load_28d = round(sum((epoc_by_date.get((today - timedelta(days=off)).isoformat()) or {}).get("epoc", 0.0) for off in range(28)), 1)
    weekly_avg_28d = round(load_28d / 4.0, 1)
    epoc_dates_sorted = sorted(epoc_by_date)
    latest_epoc_date = epoc_dates_sorted[-1] if epoc_dates_sorted else None
    epoc_summary = {
        "total_activities": epoc_act_count,
        "load_7d": load_7d,
        "load_28d": load_28d,
        "weekly_avg_28d": weekly_avg_28d,
        "acwr": round(load_7d / weekly_avg_28d, 2) if weekly_avg_28d > 0 else None,
        "latest_date": latest_epoc_date,
        "latest_epoc": epoc_by_date[latest_epoc_date]["epoc"] if latest_epoc_date else None,
        "latest_te_lbl": epoc_by_date[latest_epoc_date]["te_lbl"] if latest_epoc_date else None,
    } if epoc_act_count > 0 else None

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
        | set(cal_by_date)
        | set(epoc_by_date)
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
        cal = cal_by_date.get(d)
        if cal:
            entry["cal_tot"] = cal["tot"]
            if "act" in cal:
                entry["cal_act"] = cal["act"]
            if "rest" in cal:
                entry["cal_rest"] = cal["rest"]
        ep = epoc_by_date.get(d)
        if ep:
            entry["epoc"] = ep["epoc"]
            entry["epoc_cnt"] = ep["cnt"]
            if ep.get("aero_te") is not None:
                entry["aero_te"] = ep["aero_te"]
            if ep.get("anaero_te") is not None:
                entry["anaero_te"] = ep["anaero_te"]
            if ep.get("te_lbl"):
                entry["te_lbl"] = ep["te_lbl"]
        if entry:
            calendar_health[d] = entry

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
        "epoc_summary": epoc_summary,
        "epoc_weekly_12": epoc_weekly_12,
        "calendar_health": calendar_health,
    }


PAGES: list[tuple[str, str, str, str, str]] = [
    ("index.html", "calendar", "訓練日曆", "page-calendar", "Garmin 健康指標與 Strava 運動紀錄整合於同一張日曆"),
    ("sport.html", "sport", "運動統計", "page-sport", "追蹤運動里程碑、訓練趨勢、活動清單與星號路段表現"),
    ("health.html", "health", "健康趨勢", "page-health", "掌握睡眠品質、恢復壓力指標、EPOC 負荷與身體組成"),
    ("sync.html", "sync", "資料完整度", "page-sync", "檢視 Garmin 與 Strava 本機快取覆蓋狀態並執行智慧同步"),
]

PAGE_SUBTABS: dict[str, list[tuple[str, str, str | None]]] = {
    "sport": [
        ("sp-overview", "總覽里程碑", "flag"),
        ("sp-trends", "趨勢圖表", "trending-up"),
        ("sp-history", "歷史活動清單", "list"),
        ("sp-records", "運動統計與最佳", "trophy"),
        ("sp-starred", "星號路段", "star"),
    ],
    "health": [
        ("hl-sleep", "睡眠分析", "moon"),
        ("hl-recovery", "恢復與壓力", "heart-pulse"),
        ("hl-body", "步數與身體組成", "footprints"),
    ],
}

PAGE_TEMPLATE = """<!DOCTYPE html>
<html lang="zh-Hant" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-visual">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="運動健康">
<title>{page_title} － Garmin 健康 ＋ Strava 運動</title>
<link rel="icon" type="image/svg+xml" href="icons/favicon.svg">
<link rel="apple-touch-icon" href="icons/favicon.svg">
<link rel="manifest" href="manifest.webmanifest">
<script>
try{{var t=localStorage.getItem("gs_theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t;}}catch(_){{}}
</script>
<link rel="stylesheet" href="assets/styles.css?v={asset_v}">{extra_head}
</head>
<body data-page="{page_key}">
<div class="ambient-bg" aria-hidden="true"></div>
<div class="app-shell" id="app-shell" tabindex="-1">
  <div class="wrap">
    <header class="header">
      <div class="header-inner">
        <div class="brand">
          <div class="brand-avatar" aria-hidden="true"><span class="dot-strava"></span><span class="dot-garmin"></span></div>
          <h1>Garmin × Strava</h1>
        </div>
        <div class="header-status">
          <span class="status-orb" aria-hidden="true"></span>
          <div class="meta-line" id="meta-line"></div>
        </div>
        <div class="header-controls">
          <button class="nav-pill nav-sync-btn" id="hdr-sync-btn" type="button"><img src="icons/refresh-cw.svg" alt="" class="ico"><span>同步</span></button>
          <button class="icon-btn" id="theme-toggle" type="button" title="切換深色／淺色主題" aria-label="切換主題"><img src="icons/moon.svg" alt="" class="ico"></button>
        </div>
      </div>
    </header>

    <div class="spatial-frame">
      <aside class="side-rail" aria-label="側邊主導覽">
        <a class="rail-item{active_calendar}" data-nav="calendar" href="index.html" aria-label="訓練日曆"><img src="icons/calendar.svg" alt="" class="ico"><span class="rail-tip">訓練日曆</span></a>
        <a class="rail-item{active_sport}" data-nav="sport" href="sport.html" aria-label="運動統計"><img src="icons/bike.svg" alt="" class="ico"><span class="rail-tip">運動統計</span></a>
        <a class="rail-item{active_health}" data-nav="health" href="health.html" aria-label="健康趨勢"><img src="icons/heart-pulse.svg" alt="" class="ico"><span class="rail-tip">健康趨勢</span></a>
        <a class="rail-item{active_sync}" data-nav="sync" href="sync.html" aria-label="資料完整度"><img src="icons/database.svg" alt="" class="ico"><span class="rail-tip">資料完整度</span></a>
      </aside>

      <div class="glass-stage">
        <div class="page-head">
          <div class="page-head-copy">
            <h2 class="page-title">{page_title}</h2>
            <p class="page-subtitle">{page_subtitle}</p>
          </div>
          <div class="subtabs page-subtabs" id="bottom-subtabs" role="tablist" aria-label="子分頁">{subtabs_html}</div>
        </div>

        <main id="{root_id}"></main>
      </div>
    </div>
  </div>
</div>

<nav class="bottom-nav" aria-label="主要分頁">
  <div class="bottom-dock">
    <div class="bottom-nav-inner">
      <a class="bottom-nav-item{active_calendar}" data-nav="calendar" href="index.html"><img src="icons/calendar.svg" alt="" class="ico"><span>訓練日曆</span></a>
      <a class="bottom-nav-item{active_sport}" data-nav="sport" href="sport.html"><img src="icons/bike.svg" alt="" class="ico"><span>運動統計</span></a>
      <a class="bottom-nav-item{active_health}" data-nav="health" href="health.html"><img src="icons/heart-pulse.svg" alt="" class="ico"><span>健康趨勢</span></a>
      <a class="bottom-nav-item{active_sync}" data-nav="sync" href="sync.html"><img src="icons/database.svg" alt="" class="ico"><span>資料完整度</span></a>
    </div>
  </div>
</nav>
<script>
try{{var _p=document.body.dataset.page,_s=sessionStorage.getItem("gs_subtab_"+_p);if(_s){{var _b=document.querySelectorAll("#bottom-subtabs .subtab-btn");if(Array.prototype.some.call(_b,function(x){{return x.dataset.sub===_s;}}))_b.forEach(function(x){{x.classList.toggle("active",x.dataset.sub===_s);}});}}}}catch(_){{}}
</script>

<script src="assets/data.js"></script>{extra_scripts}
<script src="assets/app.js?v={asset_v}"></script>
</body>
</html>
"""


def build_dashboard_payload(data_dir: Path | None = None) -> dict[str, Any]:
    """Assemble the complete pre-aggregated dashboard JSON payload."""
    load_dotenv()
    root_data = data_dir or get_data_dir()
    today = date.today()
    return {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "google_maps_api_key": os.environ.get("GOOGLE_MAPS_API_KEY", "").strip(),
        "strava": aggregate_strava(root_data, today),
        "garmin": aggregate_garmin(root_data, today),
        "completeness": compute_completeness(root_data, today),
    }


PAGE_SCRIPTS: dict[str, list[str]] = {
    "calendar": [
        "assets/js/core.js",
        "assets/js/swipe.js",
        "assets/js/sync.js",
        "assets/js/page-calendar.js",
    ],
    "sport": [
        "assets/js/core.js",
        "assets/js/charts.js",
        "assets/js/swipe.js",
        "assets/js/sync.js",
        "assets/js/starred-prefs.js",
        "assets/js/starred-map.js",
        "assets/js/starred-modal.js",
        "assets/js/starred-ui.js",
        "assets/js/page-sport.js",
    ],
    "health": [
        "assets/js/core.js",
        "assets/js/charts.js",
        "assets/js/swipe.js",
        "assets/js/sync.js",
        "assets/js/page-health.js",
    ],
    "sync": [
        "assets/js/core.js",
        "assets/js/sync.js",
    ],
}


def _compute_asset_version(out_dir: Path) -> str:
    """Return a deterministic short content hash for CSS and modular JS assets."""
    h = hashlib.sha256()
    assets_dir = out_dir / "assets"
    candidates: list[Path] = [assets_dir / "styles.css", assets_dir / "app.js"]
    js_dir = assets_dir / "js"
    if js_dir.is_dir():
        candidates.extend(sorted(js_dir.glob("*.js")))
    for p in candidates:
        if p.is_file():
            h.update(p.name.encode("utf-8"))
            h.update(p.read_bytes())
    return h.hexdigest()[:8]


def _sync_static_assets(out_dir: Path) -> None:
    if out_dir.resolve() == _DASH_DIR.resolve():
        return
    for sub in ("assets", "icons"):
        src_sub = _DASH_DIR / sub
        dst_sub = out_dir / sub
        if src_sub.is_dir():
            for f in src_sub.rglob("*"):
                if not f.is_file():
                    continue
                rel = f.relative_to(src_sub)
                if sub == "assets" and rel.as_posix() == "data.js":
                    continue
                dst_file = dst_sub / rel
                dst_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(f, dst_file)
    manifest_src = _DASH_DIR / "manifest.webmanifest"
    if manifest_src.is_file():
        shutil.copy2(manifest_src, out_dir / "manifest.webmanifest")


def generate_dashboard_bundle(
    output_path: Path | None = None,
    data_dir: Path | None = None,
) -> tuple[Path, dict[str, Any]]:
    """Write assets/data.js and all multi-page HTML files, returning ``(index_path, payload)``."""
    target = output_path or (_DASH_DIR / "index.html")
    out_dir = target.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    _sync_static_assets(out_dir)

    payload = build_dashboard_payload(data_dir=data_dir)
    data_js = out_dir / "assets" / "data.js"
    data_js.parent.mkdir(parents=True, exist_ok=True)
    data_js.write_text(
        "window.DASHBOARD_DATA = " + json.dumps(payload, ensure_ascii=False) + ";\n",
        encoding="utf-8",
    )

    asset_v = _compute_asset_version(out_dir)

    for filename, page_key, title, root_id, subtitle in PAGES:
        subtabs = PAGE_SUBTABS.get(page_key, [])
        subtab_parts: list[str] = []
        for i, (sid, slabel, sicon) in enumerate(subtabs):
            act_cls = " active" if i == 0 else ""
            ico_cls = " subtab-icon" if sicon else ""
            inner = f'<img src="icons/{sicon}.svg" alt="" class="ico">' if sicon else slabel
            subtab_parts.append(
                f'<button type="button" class="subtab-btn{ico_cls}{act_cls}" data-sub="{sid}" '
                f'title="{slabel}" aria-label="{slabel}" aria-selected="{"true" if i == 0 else "false"}">{inner}</button>'
            )
        subtabs_html = "".join(subtab_parts)
        extra_head = ""
        script_tags = [f'<script src="{src}?v={asset_v}"></script>' for src in PAGE_SCRIPTS.get(page_key, [])]
        extra_scripts = ("\n" + "\n".join(script_tags)) if script_tags else ""
        page_path = out_dir / filename
        page_path.write_text(
            PAGE_TEMPLATE.format(
                page_title=title,
                page_subtitle=subtitle,
                page_key=page_key,
                root_id=root_id,
                subtabs_html=subtabs_html,
                extra_head=extra_head,
                extra_scripts=extra_scripts,
                asset_v=asset_v,
                active_calendar=" active" if page_key == "calendar" else "",
                active_sport=" active" if page_key == "sport" else "",
                active_health=" active" if page_key == "health" else "",
                active_sync=" active" if page_key == "sync" else "",
            ),
            encoding="utf-8",
        )
    return target, payload


def generate_dashboard(output_path: Path | None = None, data_dir: Path | None = None) -> Path:
    """Write assets/data.js and all multi-page HTML files into the dashboard directory."""
    target, _ = generate_dashboard_bundle(output_path=output_path, data_dir=data_dir)
    return target


if __name__ == "__main__":
    out = generate_dashboard()
    print(f"Multi-page dashboard generated in {out.parent} (data.js: {(out.parent / 'assets' / 'data.js').stat().st_size} bytes)")
