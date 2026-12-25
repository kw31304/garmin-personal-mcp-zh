"""歐姆龍 (OMRON) 體組成計匯出 CSV 解析、去重與本機 JSON 持久化模組。"""
from __future__ import annotations

import csv
import io
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from garmin_personal_mcp.config import read_json, write_json

OMRON_VERSION = 1
_DATE_RE = re.compile(r"^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?")


def omron_body_path(data_dir: Path) -> Path:
    """Return the local JSON path storing merged OMRON body composition records."""
    return data_dir / "garmin" / "omron_body.json"


def _opt_float(raw: Any, digits: int = 1) -> float | None:
    s = str(raw or "").strip().replace(",", "")
    if not s:
        return None
    try:
        val = float(s)
    except ValueError:
        return None
    return round(val, digits)


def _opt_int(raw: Any) -> int | None:
    s = str(raw or "").strip().replace(",", "")
    if not s:
        return None
    try:
        return int(round(float(s)))
    except ValueError:
        return None


def _pick_col(row: dict[str, str], *candidates: str) -> str:
    for key in candidates:
        if key in row:
            return str(row.get(key) or "").strip()
    return ""


def _parse_measured_at(raw: str) -> tuple[str, str, str] | None:
    m = _DATE_RE.match(str(raw or "").strip())
    if not m:
        return None
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    hh = int(m.group(4)) if m.group(4) is not None else 0
    mm = int(m.group(5)) if m.group(5) is not None else 0
    if not (1 <= mo <= 12 and 1 <= d <= 31 and 0 <= hh <= 23 and 0 <= mm <= 59):
        return None
    d_iso = f"{y:04d}-{mo:02d}-{d:02d}"
    t_str = f"{hh:02d}:{mm:02d}" if m.group(4) is not None else "00:00"
    return f"{d_iso} {t_str}", d_iso, t_str


def parse_omron_csv(csv_text: str) -> list[dict[str, Any]]:
    """Parse OMRON app body composition CSV text into sorted, deduplicated records."""
    cleaned = str(csv_text or "").lstrip("\ufeff").strip()
    if not cleaned:
        return []
    reader = csv.DictReader(io.StringIO(cleaned))
    if not reader.fieldnames:
        return []

    by_ts: dict[str, dict[str, Any]] = {}
    for row in reader:
        if not isinstance(row, dict):
            continue
        norm_row = {str(k or "").lstrip("\ufeff").strip(): str(v or "").strip() for k, v in row.items() if k is not None}
        raw_dt = _pick_col(norm_row, "測量日期", "Measurement Date", "Date", "日期")
        parsed_dt = _parse_measured_at(raw_dt)
        if not parsed_dt:
            continue
        measured_at, d_iso, t_str = parsed_dt
        weight_kg = _opt_float(_pick_col(norm_row, "體重(kg)", "Weight(kg)", "體重"), 2)
        if weight_kg is None or weight_kg <= 0:
            continue

        rec: dict[str, Any] = {
            "measured_at": measured_at,
            "date": d_iso,
            "time": t_str,
            "timezone": _pick_col(norm_row, "時區", "Time Zone") or "Asia/Taipei",
            "weight_kg": round(weight_kg, 2),
        }
        opt_fields: list[tuple[str, Any]] = [
            ("body_fat_pct", _opt_float(_pick_col(norm_row, "體脂肪(%)", "Body Fat(%)"), 1)),
            ("body_fat_kg", _opt_float(_pick_col(norm_row, "體脂肪量(kg)", "Body Fat Mass(kg)"), 1)),
            ("visceral_fat", _opt_int(_pick_col(norm_row, "內臟脂肪程度", "Visceral Fat Level"))),
            ("bmr_kcal", _opt_int(_pick_col(norm_row, "基礎代謝(kcal)", "Resting Metabolism(kcal)"))),
            ("skeletal_muscle_pct", _opt_float(_pick_col(norm_row, "骨骼肌(%)", "Skeletal Muscle(%)"), 1)),
            ("skeletal_muscle_kg", _opt_float(_pick_col(norm_row, "骨骼肌重量(kg)", "Skeletal Muscle Mass(kg)"), 1)),
            ("bmi", _opt_float(_pick_col(norm_row, "BMI"), 1)),
            ("body_age", _opt_int(_pick_col(norm_row, "身體年齡(歲)", "Body Age"))),
        ]
        for k, v in opt_fields:
            if v is not None:
                rec[k] = v
        model = _pick_col(norm_row, "型號", "Model")
        if model:
            rec["model"] = model
        by_ts[measured_at] = rec

    return [by_ts[k] for k in sorted(by_ts)]


def load_omron_records(data_dir: Path) -> list[dict[str, Any]]:
    """Load persisted OMRON records from `data_dir/garmin/omron_body.json`."""
    doc = read_json(omron_body_path(data_dir), {}) or {}
    rows = doc.get("records") if isinstance(doc, dict) else []
    if not isinstance(rows, list):
        return []
    out = [r for r in rows if isinstance(r, dict) and r.get("measured_at") and r.get("date") and r.get("weight_kg")]
    out.sort(key=lambda r: str(r["measured_at"]))
    return out


def load_body_settings(data_dir: Path) -> dict[str, Any]:
    """Load persisted body composition settings from `omron_body.json`."""
    doc = read_json(omron_body_path(data_dir), {}) or {}
    raw = doc.get("settings") if isinstance(doc, dict) else {}
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    tw = _opt_float(raw.get("target_weight_kg"), 1)
    if tw is not None and 20.0 <= tw <= 250.0:
        out["target_weight_kg"] = tw
    return out


def save_target_weight(data_dir: Path, target_weight_kg: float | None) -> float | None:
    """Persist or clear target weight (kg) inside `omron_body.json` while keeping records."""
    path = omron_body_path(data_dir)
    doc = read_json(path, {}) or {}
    if not isinstance(doc, dict):
        doc = {}
    settings = dict(doc.get("settings")) if isinstance(doc.get("settings"), dict) else {}
    cleaned: float | None = None
    if target_weight_kg is not None and str(target_weight_kg).strip() != "":
        val = _opt_float(target_weight_kg, 1)
        if val is not None and 20.0 <= val <= 250.0:
            cleaned = val
    if cleaned is not None:
        settings["target_weight_kg"] = cleaned
    else:
        settings.pop("target_weight_kg", None)
    records = load_omron_records(data_dir)
    next_doc = {
        "version": OMRON_VERSION,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "settings": settings,
        "records": records,
    }
    write_json(path, next_doc)
    return cleaned


def merge_omron_records(data_dir: Path, incoming: list[dict[str, Any]]) -> dict[str, Any]:
    """Merge new parsed OMRON rows into `omron_body.json`, deduplicating by `measured_at`."""
    existing = load_omron_records(data_dir)
    settings = load_body_settings(data_dir)
    merged: dict[str, dict[str, Any]] = {str(r["measured_at"]): dict(r) for r in existing}
    added = 0
    updated = 0
    for rec in incoming:
        ts = str(rec.get("measured_at") or "").strip()
        if not ts or not rec.get("weight_kg"):
            continue
        if ts in merged:
            if merged[ts] != rec:
                merged[ts] = dict(rec)
                updated += 1
        else:
            merged[ts] = dict(rec)
            added += 1
    records = [merged[k] for k in sorted(merged)]
    doc = {
        "version": OMRON_VERSION,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "settings": settings,
        "records": records,
    }
    write_json(omron_body_path(data_dir), doc)
    return {
        "total": len(records),
        "added": added,
        "updated": updated,
        "records": records,
    }


def summarize_omron_daily(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return one representative record per date (keeping the latest measurement of each day)."""
    by_date: dict[str, dict[str, Any]] = {}
    for rec in records:
        d = str(rec.get("date") or "")
        if d:
            by_date[d] = rec
    return [by_date[d] for d in sorted(by_date)]
