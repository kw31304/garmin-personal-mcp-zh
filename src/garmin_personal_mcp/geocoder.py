"""Reverse-geocode Strava activity start coordinates into compact city/township labels."""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from .config import read_json, write_json

GEO_CACHE_REL = Path("strava") / "geo_cache.json"
_BIGDATACLOUD_URL = (
    "https://api.bigdatacloud.net/data/reverse-geocode-client"
    "?latitude={lat:.6f}&longitude={lon:.6f}&localityLanguage=zh-Hant"
)
_USER_AGENT = "garmin-personal-mcp-zh/1.0"


_SPORT_EQUIPMENT_LABELS = {
    "ride": "訓練台",
    "virtualride": "訓練台",
    "ebikeride": "訓練台",
    "gravelride": "訓練台",
    "mountainbikeride": "訓練台",
    "run": "跑步機",
    "virtualrun": "跑步機",
    "trailrun": "跑步機",
    "weighttraining": "重訓器材",
    "rowing": "划船機",
    "virtualrow": "划船機",
    "elliptical": "滑步機",
    "stairstepper": "踏步機",
    "swim": "游泳池",
    "yoga": "室內瑜珈",
    "pilates": "室內皮拉提斯",
}


def infer_indoor_location_label(act: dict[str, Any]) -> str:
    """Return an equipment/venue label (e.g. 訓練台, 跑步機) when GPS location is absent."""
    sport = str(act.get("sport_type") or act.get("type") or "").strip().lower()
    if sport in _SPORT_EQUIPMENT_LABELS:
        return _SPORT_EQUIPMENT_LABELS[sport]
    if "ride" in sport or "cycl" in sport or "bike" in sport:
        return "訓練台"
    if "run" in sport:
        return "跑步機"
    if "row" in sport:
        return "划船機"
    return "運動器材"


def is_virtual_or_trainer(act: dict[str, Any]) -> bool:
    """Return True for indoor trainer or virtual rides whose GPS coordinates are synthetic."""
    if bool(act.get("trainer")):
        return True
    sport = str(act.get("sport_type") or act.get("type") or "").lower()
    return "virtual" in sport


def coord_cache_key(lat: float, lng: float) -> str:
    """Quantize lat/lng to 3 decimal places (~110 m grid) for compact township caching."""
    return f"{float(lat):.3f},{float(lng):.3f}"


def extract_location_label(payload: dict[str, Any]) -> str:
    """Format a BigDataCloud reverse-geocode payload as '縣市．鄉鎮市區'."""
    if not isinstance(payload, dict):
        return ""
    ps = str(payload.get("principalSubdivision") or "").strip()
    city = str(payload.get("city") or "").strip()
    loc = str(payload.get("locality") or "").strip()
    adm = (payload.get("localityInfo") or {}).get("administrative") or []
    lvl4 = next(
        (str(x.get("name") or "").strip() for x in adm if isinstance(x, dict) and x.get("adminLevel") == 4 and x.get("name")),
        "",
    )
    lvl78 = next(
        (str(x.get("name") or "").strip() for x in adm if isinstance(x, dict) and x.get("adminLevel") in (7, 8) and x.get("name")),
        "",
    )
    major = lvl4 or ps or city
    minor = lvl78 or (loc if loc and loc != major else (city if city and city != major else ""))
    if major and minor and major != minor:
        return f"{major}．{minor}"
    return major or minor


def reverse_geocode_coords(lat: float, lng: float, timeout: float = 3.5) -> str:
    """Fetch '縣市．鄉鎮市區' for (lat, lng) using BigDataCloud's free reverse-geocode endpoint."""
    url = _BIGDATACLOUD_URL.format(lat=float(lat), lon=float(lng))
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
        data = json.loads(raw)
        return extract_location_label(data)
    except (OSError, urllib.error.URLError, ValueError):
        return ""


def _fallback_strava_location(act: dict[str, Any]) -> str:
    state = str(act.get("location_state") or "").strip()
    city = str(act.get("location_city") or "").strip()
    if state and city and state != city:
        return f"{state}．{city}"
    return state or city


def resolve_activity_locations(
    acts: list[dict[str, Any]],
    data_dir: Path,
    allow_fetch: bool | None = None,
    max_workers: int = 8,
) -> dict[str, str]:
    """Resolve {activity_id: '縣市．鄉鎮市區'} using `strava/geo_cache.json` + lazy reverse geocoding."""
    cache_path = data_dir / GEO_CACHE_REL
    raw_cache = read_json(cache_path, {})
    cache: dict[str, str] = {
        str(k): str(v) for k, v in (raw_cache.items() if isinstance(raw_cache, dict) else []) if isinstance(k, str) and v
    }

    if allow_fetch is None:
        allow_fetch = os.environ.get("GARMIN_MCP_OFFLINE", "").strip() != "1"

    act_keys: dict[str, str] = {}
    pending: dict[str, tuple[float, float]] = {}

    for act in acts:
        if not isinstance(act, dict):
            continue
        aid = act.get("id") or act.get("activity_id")
        if aid is None:
            continue
        aid_str = str(aid)
        if is_virtual_or_trainer(act):
            continue
        ll = act.get("start_latlng")
        if not (isinstance(ll, list) and len(ll) == 2):
            continue
        try:
            lat, lng = float(ll[0]), float(ll[1])
        except (TypeError, ValueError):
            continue
        if abs(lat) < 1e-5 and abs(lng) < 1e-5:
            continue
        key = coord_cache_key(lat, lng)
        act_keys[aid_str] = key
        if key not in cache and key not in pending:
            pending[key] = (lat, lng)

    if pending and allow_fetch:
        fetched: dict[str, str] = {}
        items = list(pending.items())
        workers = max(1, min(max_workers, len(items)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            results = pool.map(lambda kv: (kv[0], reverse_geocode_coords(kv[1][0], kv[1][1])), items)
            for key, label in results:
                if label:
                    fetched[key] = label
        if fetched:
            cache.update(fetched)
            write_json(cache_path, dict(sorted(cache.items())))

    out: dict[str, str] = {}
    for act in acts:
        if not isinstance(act, dict):
            continue
        aid = act.get("id") or act.get("activity_id")
        if aid is None:
            continue
        aid_str = str(aid)
        if is_virtual_or_trainer(act):
            out[aid_str] = infer_indoor_location_label(act)
            continue
        key = act_keys.get(aid_str)
        label = cache.get(key, "") if key else ""
        if not label:
            label = _fallback_strava_location(act)
        if not label:
            label = infer_indoor_location_label(act)
        if label:
            out[aid_str] = label
    return out
