"""Garmin 每日健康、睡眠、身體組成與 EPOC 訓練負荷儀錶板資料聚合模組。"""
from __future__ import annotations

import statistics
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from garmin_personal_mcp.config import read_json
from omron_body import load_body_settings, load_omron_records, summarize_omron_daily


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
                steps_by_date[d] = {"steps": r.get("totalSteps"), "goal": r.get("stepGoal")}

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

    # Build 30-day aligned series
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

    # Weight, VO2 Max, Hydration, Fitness Age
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
                    "source": "garmin",
                }
    omron_records = load_omron_records(data_dir)
    omron_daily = summarize_omron_daily(omron_records)
    for rec in omron_daily:
        d = rec["date"]
        cur = weight_by_date.get(d) or {"date": d}
        merged_w = {
            **cur,
            "date": d,
            "kg": round(float(rec["weight_kg"]), 1),
            "bmi": rec.get("bmi", cur.get("bmi")),
            "body_fat_pct": rec.get("body_fat_pct", cur.get("body_fat_pct")),
            "source": "omron",
        }
        for src_k, dst_k in (
            ("body_fat_kg", "body_fat_kg"),
            ("visceral_fat", "visceral_fat"),
            ("bmr_kcal", "bmr_kcal"),
            ("skeletal_muscle_pct", "skeletal_muscle_pct"),
            ("skeletal_muscle_kg", "skeletal_muscle_kg"),
            ("body_age", "body_age"),
            ("measured_at", "measured_at"),
            ("model", "model"),
        ):
            if rec.get(src_k) is not None:
                merged_w[dst_k] = rec[src_k]
        weight_by_date[d] = merged_w
    weight_list = [weight_by_date[d] for d in sorted(weight_by_date)]
    omron_models = sorted({str(r["model"]) for r in omron_records if r.get("model")})
    body_settings = load_body_settings(data_dir)
    body_comp = {
        "source": "omron" if omron_records else ("garmin" if weight_list else None),
        "count": len(omron_records),
        "daily_count": len(omron_daily),
        "range": f"{omron_records[0]['date']} ~ {omron_records[-1]['date']}" if omron_records else None,
        "models": omron_models,
        "target_weight_kg": body_settings.get("target_weight_kg"),
        "latest": omron_records[-1] if omron_records else (weight_list[-1] if weight_list else None),
        "records": omron_records,
        "daily": omron_daily,
    }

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

    hydration_by_date: dict[str, int] = {}
    for chunk in _load_garmin_chunks(raw_dir, "hydration"):
        if not isinstance(chunk, list):
            continue
        for r in chunk:
            d = r.get("calendarDate")
            if d and r.get("valueInML") is not None:
                hydration_by_date[d] = int(round(float(r["valueInML"])))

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
        set(sleep_by_date) | set(hrv_by_date) | set(bb_by_date) | set(rhr_by_date)
        | set(stress_by_date) | set(steps_by_date) | set(weight_by_date) | set(vo2_by_date)
        | set(hydration_by_date) | set(cal_by_date) | set(epoc_by_date)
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
            for src_k, cal_k in (
                ("bmi", "bmi"),
                ("visceral_fat", "vfat"),
                ("bmr_kcal", "bmr"),
                ("skeletal_muscle_pct", "mus_p"),
                ("skeletal_muscle_kg", "mus_k"),
                ("body_age", "bage"),
            ):
                if wt.get(src_k) is not None:
                    entry[cal_k] = wt[src_k]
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
        "body_comp": body_comp,
        "vo2_max": vo2_list,
        "fitness_age": fitness_age,
        "epoc_summary": epoc_summary,
        "epoc_weekly_12": epoc_weekly_12,
        "calendar_health": calendar_health,
    }
