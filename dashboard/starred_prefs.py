"""Persistence and normalization helpers for Strava starred segment management."""
from __future__ import annotations

import re
import uuid
from pathlib import Path
from typing import Any

from garmin_personal_mcp.config import read_json, write_json

PREFS_VERSION = 1
DEFAULT_GROUP_COLOR = "#fc5200"
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def starred_prefs_path(data_dir: Path) -> Path:
    """Return the local JSON path storing user segment aliases and groups."""
    return data_dir / "strava" / "starred_prefs.json"


def empty_starred_prefs() -> dict[str, Any]:
    """Return a clean empty starred segment preference structure."""
    return {"version": PREFS_VERSION, "groups": [], "segments": {}}


def normalize_starred_prefs(raw: Any) -> dict[str, Any]:
    """Validate and prune starred segment preferences (groups + per-segment overrides)."""
    if not isinstance(raw, dict):
        return empty_starred_prefs()

    raw_groups = raw.get("groups") if isinstance(raw.get("groups"), list) else []
    groups: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, g in enumerate(raw_groups):
        if not isinstance(g, dict):
            continue
        name = str(g.get("name") or "").strip()[:40]
        if not name:
            continue
        gid = str(g.get("id") or "").strip()
        if not gid or gid in seen_ids:
            gid = f"grp_{uuid.uuid4().hex[:8]}"
            while gid in seen_ids:
                gid = f"grp_{uuid.uuid4().hex[:8]}"
        seen_ids.add(gid)
        color = str(g.get("color") or "").strip()
        if not _HEX_COLOR_RE.match(color):
            color = DEFAULT_GROUP_COLOR
        try:
            order = int(g.get("order", idx))
        except (TypeError, ValueError):
            order = idx
        groups.append({
            "id": gid,
            "name": name,
            "color": color.lower(),
            "order": order,
        })

    groups.sort(key=lambda x: (x["order"], x["name"]))
    for i, g in enumerate(groups):
        g["order"] = i

    valid_group_ids = {g["id"] for g in groups}
    raw_segs = raw.get("segments") if isinstance(raw.get("segments"), dict) else {}
    segments: dict[str, dict[str, Any]] = {}
    for raw_sid, val in raw_segs.items():
        if not isinstance(val, dict):
            continue
        sid = str(raw_sid or "").strip()
        if not sid:
            continue
        cleaned: dict[str, Any] = {}
        custom_name = str(val.get("custom_name") or "").strip()[:80]
        if custom_name:
            cleaned["custom_name"] = custom_name
        group_id = str(val.get("group_id") or "").strip()
        if group_id and group_id in valid_group_ids:
            cleaned["group_id"] = group_id
        if bool(val.get("pinned")):
            cleaned["pinned"] = True
        if bool(val.get("hidden")):
            cleaned["hidden"] = True
        t_raw = val.get("target_seconds")
        if t_raw is not None and t_raw != "":
            try:
                t_sec = int(round(float(t_raw)))
                if t_sec > 0:
                    cleaned["target_seconds"] = t_sec
            except (TypeError, ValueError):
                pass
        note = str(val.get("note") or "").strip()[:160]
        if note:
            cleaned["note"] = note
        if cleaned:
            segments[sid] = cleaned

    return {
        "version": PREFS_VERSION,
        "groups": groups,
        "segments": segments,
    }


def load_starred_prefs(data_dir: Path) -> dict[str, Any]:
    """Load and normalize starred segment preferences from disk."""
    raw = read_json(starred_prefs_path(data_dir), {})
    return normalize_starred_prefs(raw)


def save_starred_prefs(data_dir: Path, raw: Any) -> dict[str, Any]:
    """Normalize and persist starred segment preferences to disk."""
    normalized = normalize_starred_prefs(raw)
    write_json(starred_prefs_path(data_dir), normalized)
    return normalized
