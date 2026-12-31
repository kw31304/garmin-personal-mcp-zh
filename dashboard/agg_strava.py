"""Strava 運動活動、鄉鎮定位、最佳紀錄與星號路段儀錶板資料聚合模組。"""
from __future__ import annotations

import bisect
from collections import defaultdict
from datetime import date, timedelta
import math
from pathlib import Path
from typing import Any

from garmin_personal_mcp.config import fmt_duration, read_json
from garmin_personal_mcp.geocoder import resolve_activity_locations
from garmin_personal_mcp.strava_client import LABELS, RUN_SPORT_TYPES, TARGETS, slim_strava_activity
from sport_goals import load_sport_goals
from starred_prefs import load_starred_prefs


def _downsample_segment_profile(streams: Any, max_points: int = 120) -> list[list[float]]:
    """Convert Strava segment streams into distance-smoothed [dist_km, alt_m, lat, lng] samples."""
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
    pairs: list[tuple[float, float, int]] = []
    for i in range(n):
        try:
            pairs.append((float(dists[i]), float(alts[i]), i))
        except (TypeError, ValueError):
            continue
    m = len(pairs)
    if m < 2:
        return []
    s_dists = [p[0] for p in pairs]
    s_alts = [p[1] for p in pairs]
    span_m = max(0.0, s_dists[-1] - s_dists[0])
    sigma = max(30.0, min(90.0, span_m * 0.0085))
    cutoff = sigma * 2.5

    has_ll = isinstance(latlngs, list) and len(latlngs) >= n
    if m <= max_points:
        indices = list(range(m))
    else:
        step = (m - 1) / (max_points - 1)
        indices = [round(k * step) for k in range(max_points - 1)] + [m - 1]
    out: list[list[float]] = []
    for p_idx in indices:
        dc, alt_raw, orig_i = pairs[p_idx]
        lo = bisect.bisect_left(s_dists, dc - cutoff)
        hi = bisect.bisect_right(s_dists, dc + cutoff)
        wsum = 0.0
        vsum = 0.0
        for j in range(lo, hi):
            dd = s_dists[j] - dc
            w = math.exp(-0.5 * (dd / sigma) ** 2)
            wsum += w
            vsum += w * s_alts[j]
        dk = round(dc / 1000.0, 3)
        am = round(vsum / wsum if wsum > 0 else alt_raw, 1)
        if has_ll and isinstance(latlngs[orig_i], list) and len(latlngs[orig_i]) == 2:
            try:
                out.append([dk, am, round(float(latlngs[orig_i][0]), 5), round(float(latlngs[orig_i][1]), 5)])
                continue
            except (TypeError, ValueError):
                pass
        out.append([dk, am])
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

    def period_summary(start_d: date, end_d: date, label: str) -> dict[str, Any]:
        start_iso = start_d.isoformat()
        end_iso = end_d.isoformat()
        sub = [a for a in acts if start_iso <= act_date(a) <= end_iso]
        return {
            "label": label,
            "range": f"{start_iso} ~ {end_iso}",
            "count": len(sub),
            "hours": round(sum((a.get("moving_time") or 0) for a in sub) / 3600, 1),
            "km": round(sum((a.get("distance") or 0) for a in sub) / 1000, 1),
            "elevation_m": int(round(sum((a.get("total_elevation_gain") or 0) for a in sub))),
        }

    cur_week_start = today - timedelta(days=today.weekday())
    cur_week_end = cur_week_start + timedelta(days=6)
    cur_month_start = today.replace(day=1)
    if today.month == 12:
        cur_month_end = date(today.year + 1, 1, 1) - timedelta(days=1)
    else:
        cur_month_end = date(today.year, today.month + 1, 1) - timedelta(days=1)
    cur_year_start = date(today.year, 1, 1)
    cur_year_end = date(today.year, 12, 31)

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

    # Cycling highlight & running personal bests
    rides = [a for a in acts if (a.get("sport_type") or a.get("type") or "") in {"Ride", "VirtualRide", "GravelRide"}]
    ride_highlights = None
    if rides:
        by_dist = sorted(rides, key=lambda a: a.get("distance") or 0, reverse=True)
        by_climb = sorted(rides, key=lambda a: a.get("total_elevation_gain") or 0, reverse=True)
        fastest_100k_cand = [a for a in rides if 95000 <= (a.get("distance") or 0) <= 108000 and (a.get("moving_time") or 0) > 0]
        fastest_100k_cand.sort(key=lambda a: a["moving_time"] / a["distance"])
        ride_highlights = {
            "total_count": len(rides),
            "total_km": round(sum((a.get("distance") or 0) for a in rides) / 1000, 1),
            "total_hours": round(sum((a.get("moving_time") or 0) for a in rides) / 3600, 1),
            "total_elevation_m": int(round(sum((a.get("total_elevation_gain") or 0) for a in rides))),
            "longest_ride": slim_strava_activity(by_dist[0]),
            "biggest_climb": slim_strava_activity(by_climb[0]),
            "fastest_100k": slim_strava_activity(fastest_100k_cand[0]) if fastest_100k_cand else None,
            "longest_top3": [slim_strava_activity(a) for a in by_dist[:3]],
            "biggest_climb_top3": [slim_strava_activity(a) for a in by_climb[:3]],
            "fastest_100k_top3": [slim_strava_activity(a) for a in fastest_100k_cand[:3]],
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
            "top3": [slim_strava_activity(a) for a in cand[:3]],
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

    # Starred segments metadata & efforts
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
        seg_det = read_json(strava_dir / "segments" / f"{sid}.json", {}) or {}
        gain_raw = seg.get("total_elevation_gain")
        if gain_raw is None:
            gain_raw = seg_det.get("total_elevation_gain")
        total_gain = round(float(gain_raw), 1) if gain_raw is not None else None
        max_grade_raw = seg_det.get("maximum_grade") if seg_det.get("maximum_grade") is not None else seg.get("maximum_grade")
        max_grade = round(float(max_grade_raw), 1) if max_grade_raw is not None else None
        seg_map = seg_det.get("map") if isinstance(seg_det.get("map"), dict) else (seg.get("map") if isinstance(seg.get("map"), dict) else {})
        start_ll = seg_det.get("start_latlng") or seg.get("start_latlng")
        end_ll = seg_det.get("end_latlng") or seg.get("end_latlng")
        start_latlng = [round(float(start_ll[0]), 6), round(float(start_ll[1]), 6)] if isinstance(start_ll, list) and len(start_ll) == 2 else None
        end_latlng = [round(float(end_ll[0]), 6), round(float(end_ll[1]), 6)] if isinstance(end_ll, list) and len(end_ll) == 2 else None
        xoms = seg_det.get("xoms") if isinstance(seg_det.get("xoms"), dict) else {}
        seg_streams = read_json(strava_dir / "segments" / f"{sid}_streams.json", {}) or {}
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
            "kom": xoms.get("kom") or xoms.get("overall") or None,
            "qom": xoms.get("qom") or None,
            "start_latlng": start_latlng,
            "end_latlng": end_latlng,
            "polyline": seg_map.get("polyline") or None,
            "elev_profile": _downsample_segment_profile(seg_streams),
            "is_uphill": is_uphill,
            "official_pr": official_pr,
            "attempts": [],
        }

    calendar_by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)
    loc_map = resolve_activity_locations(acts, data_dir)
    detail_dir = strava_dir / "activities"
    for a in acts:
        d_str = act_date(a)
        if not d_str:
            continue
        item = slim_strava_activity(a)
        aid = item.get("activity_id")
        if aid and str(aid) in loc_map:
            item["location"] = loc_map[str(aid)]
        poly = ((a.get("map") or {}).get("summary_polyline")) or ((a.get("map") or {}).get("polyline"))
        if aid:
            det_path = detail_dir / str(aid) / "detail.json"
            if det_path.is_file():
                det = read_json(det_path, {}) or {}
                if det.get("calories") is not None:
                    item["calories"] = int(round(float(det["calories"])))
                if not poly:
                    det_map = det.get("map") or {}
                    poly = det_map.get("summary_polyline") or det_map.get("polyline")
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
        if poly:
            item["polyline"] = poly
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
            -(x["official_pr"]["elapsed_seconds"] if x.get("official_pr") else 0),
            x["name"],
        )
    )

    # 30-day daily Strava workload series
    start_30 = (today - timedelta(days=29)).isoformat()
    daily_workouts: dict[str, dict[str, Any]] = defaultdict(lambda: {"count": 0, "hours": 0.0, "km": 0.0, "suffer": 0.0})
    for a in acts:
        d_str = act_date(a)
        if start_30 <= d_str <= end_iso:
            dw = daily_workouts[d_str]
            dw["count"] += 1
            dw["hours"] = round(dw["hours"] + (a.get("moving_time") or 0) / 3600, 2)
            dw["km"] = round(dw["km"] + (a.get("distance") or 0) / 1000, 1)
            dw["suffer"] = round(dw["suffer"] + float(a.get("suffer_score") or 0), 1)

    return {
        "athlete": athlete,
        "official_stats": stats,
        "total_activities": len(acts),
        "earliest_date": act_date(acts[-1]) if acts else None,
        "latest_date": act_date(acts[0]) if acts else None,
        "windows": [
            period_summary(cur_week_start, cur_week_end, "近 1 週"),
            period_summary(cur_month_start, cur_month_end, "近 1 個月"),
            period_summary(cur_year_start, cur_year_end, "本年度"),
        ],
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
        "poly_enriched": 1,
        "starred_segments": starred_segments,
        "starred_prefs": load_starred_prefs(strava_dir.parent),
        "sport_goals": load_sport_goals(strava_dir.parent),
    }
