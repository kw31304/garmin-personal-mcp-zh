"""多運動類型目標（週／月／年之距離、爬升、時數、次數）正規化與持久化模組。"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from garmin_personal_mcp.config import read_json, write_json

GOALS_VERSION = 1
MAX_GOALS = 24
VALID_PERIODS = ("week", "month", "year")
VALID_METRICS = ("distance_km", "elevation_m", "hours", "count")


def sport_goals_path(data_dir: Path) -> Path:
    """Return the JSON path storing configured multi-sport goals."""
    return data_dir / "strava" / "sport_goals.json"


def normalize_sport_goals(raw: Any) -> list[dict[str, Any]]:
    """Validate and normalize a list of multi-sport goal definitions."""
    items = raw if isinstance(raw, list) else (raw.get("goals") if isinstance(raw, dict) else [])
    if not isinstance(items, list):
        return []
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        period = str(item.get("period") or "").strip().lower()
        metric = str(item.get("metric") or "").strip().lower()
        sport = str(item.get("sport") or "").strip()[:40]
        if period not in VALID_PERIODS or metric not in VALID_METRICS or not sport or sport.upper() == "ALL":
            continue
        try:
            target = float(item.get("target"))
        except (TypeError, ValueError):
            continue
        if not (target > 0) or target > 1_000_000:
            continue
        if metric in ("elevation_m", "count"):
            norm_target: float | int = int(round(target))
            if norm_target <= 0:
                continue
        else:
            norm_target = round(target, 1)
            if norm_target <= 0:
                continue
        gid = str(item.get("id") or "").strip()[:32]
        if not gid or gid in seen_ids:
            gid = f"goal_{uuid.uuid4().hex[:8]}"
            while gid in seen_ids:
                gid = f"goal_{uuid.uuid4().hex[:8]}"
        seen_ids.add(gid)
        label = str(item.get("label") or "").strip()[:40]
        entry: dict[str, Any] = {
            "id": gid,
            "sport": sport,
            "period": period,
            "metric": metric,
            "target": norm_target,
        }
        if label:
            entry["label"] = label
        out.append(entry)
        if len(out) >= MAX_GOALS:
            break
    return out


def load_sport_goals(data_dir: Path) -> list[dict[str, Any]]:
    """Load saved multi-sport goals from `strava/sport_goals.json`."""
    doc = read_json(sport_goals_path(data_dir), {}) or {}
    return normalize_sport_goals(doc.get("goals"))


def save_sport_goals(data_dir: Path, raw: Any) -> list[dict[str, Any]]:
    """Validate and persist multi-sport goals to `strava/sport_goals.json`."""
    goals = normalize_sport_goals(raw)
    write_json(
        sport_goals_path(data_dir),
        {
            "version": GOALS_VERSION,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "goals": goals,
        },
    )
    return goals
