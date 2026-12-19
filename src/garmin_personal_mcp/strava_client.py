"""Strava API v3 client with OAuth auto-refresh, rate-limit protection, and local caching."""
from __future__ import annotations

import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

from .config import fmt_duration, get_data_dir, load_dotenv, parse_range, read_json, write_json

STRAVA_API_BASE = "https://www.strava.com/api/v3"
STRAVA_TOKEN_URL = "https://www.strava.com/oauth/token"

DEFAULT_CACHE_TTL_SEC = 300
DEFAULT_15M_READ_LIMIT = 100
DEFAULT_DAILY_READ_LIMIT = 1000
DEFAULT_15M_OVERALL_LIMIT = 200
DEFAULT_DAILY_OVERALL_LIMIT = 2000

TARGETS = [1500, 3000, 5000, 10000, 21097, 42195]
LABELS = {
    1500: "1500 公尺",
    3000: "3000 公尺",
    5000: "5000 公尺",
    10000: "10000 公尺",
    21097: "半程馬拉松",
    42195: "全程馬拉松",
}
RUN_SPORT_TYPES = {"Run", "TrailRun", "VirtualRun"}


class StravaRateLimitError(RuntimeError):
    """Raised when Strava rate limit is reached or safety budget is exhausted."""


def _parse_pair(header_val: str | None, default_a: int, default_b: int) -> tuple[int, int]:
    if not header_val:
        return default_a, default_b
    parts = [p.strip() for p in header_val.split(",")]
    try:
        a = int(parts[0]) if len(parts) > 0 and parts[0] else default_a
        b = int(parts[1]) if len(parts) > 1 and parts[1] else default_b
        return a, b
    except ValueError:
        return default_a, default_b


def _window_ids(now_ts: float | None = None) -> tuple[int, str, float, float]:
    """Return (15m_window_id, utc_day_str, next_15m_reset_ts, next_day_reset_ts)."""
    ts = now_ts if now_ts is not None else time.time()
    win_15m = int(ts // 900)
    next_15m = float((win_15m + 1) * 900)
    dt = datetime.fromtimestamp(ts, tz=timezone.utc)
    day_str = dt.strftime("%Y-%m-%d")
    next_day = datetime(dt.year, dt.month, dt.day, tzinfo=timezone.utc).timestamp() + 86400.0
    return win_15m, day_str, next_15m, next_day


class StravaRateLimiter:
    """Tracks Strava 15-minute and daily API limits from response headers."""

    def __init__(self, state_path: Path):
        self.state_path = state_path
        self.state: dict[str, Any] = read_json(state_path, {}) or {}

    def _current_usage(self) -> dict[str, Any]:
        win_15m, day_str, next_15m, next_day = _window_ids()
        same_15m = self.state.get("win_15m") == win_15m
        same_day = self.state.get("day_utc") == day_str

        read_15m_limit = int(self.state.get("read_15m_limit", DEFAULT_15M_READ_LIMIT))
        read_day_limit = int(self.state.get("read_day_limit", DEFAULT_DAILY_READ_LIMIT))
        overall_15m_limit = int(self.state.get("overall_15m_limit", DEFAULT_15M_OVERALL_LIMIT))
        overall_day_limit = int(self.state.get("overall_day_limit", DEFAULT_DAILY_OVERALL_LIMIT))

        read_15m_used = int(self.state.get("read_15m_used", 0)) if same_15m else 0
        read_day_used = int(self.state.get("read_day_used", 0)) if same_day else 0
        overall_15m_used = int(self.state.get("overall_15m_used", 0)) if same_15m else 0
        overall_day_used = int(self.state.get("overall_day_used", 0)) if same_day else 0

        return {
            "read_15m_used": read_15m_used,
            "read_15m_limit": read_15m_limit,
            "read_15m_remaining": max(0, read_15m_limit - read_15m_used),
            "read_day_used": read_day_used,
            "read_day_limit": read_day_limit,
            "read_day_remaining": max(0, read_day_limit - read_day_used),
            "overall_15m_used": overall_15m_used,
            "overall_15m_limit": overall_15m_limit,
            "overall_day_used": overall_day_used,
            "overall_day_limit": overall_day_limit,
            "next_15m_reset_utc": datetime.fromtimestamp(next_15m, tz=timezone.utc).isoformat(),
            "seconds_to_15m_reset": max(0, int(round(next_15m - time.time()))),
            "next_day_reset_utc": datetime.fromtimestamp(next_day, tz=timezone.utc).isoformat(),
            "updated_at": self.state.get("updated_at"),
        }

    def check_budget(self, reserve_15m: int = 3, reserve_day: int = 20) -> None:
        """Raise StravaRateLimitError if remaining read quota is within safety reserve."""
        u = self._current_usage()
        if u["read_15m_remaining"] <= reserve_15m:
            raise StravaRateLimitError(
                f"Strava 15 分鐘讀取額度接近上限（已用 {u['read_15m_used']}/{u['read_15m_limit']}，"
                f"保留安全緩衝 {reserve_15m} 次）。將於約 {u['seconds_to_15m_reset']} 秒後"
                f"（{u['next_15m_reset_utc']}）重設。"
            )
        if u["read_day_remaining"] <= reserve_day:
            raise StravaRateLimitError(
                f"Strava 每日讀取額度接近上限（已用 {u['read_day_used']}/{u['read_day_limit']}，"
                f"保留安全緩衝 {reserve_day} 次）。將於 {u['next_day_reset_utc']} 重設。"
            )

    def update_from_headers(self, headers: Any) -> dict[str, Any]:
        """Record rate-limit headers from an HTTP response."""
        lower = {k.lower(): v for k, v in headers.items()}
        win_15m, day_str, _, _ = _window_ids()
        o15_lim, oday_lim = _parse_pair(
            lower.get("x-ratelimit-limit"), DEFAULT_15M_OVERALL_LIMIT, DEFAULT_DAILY_OVERALL_LIMIT
        )
        o15_use, oday_use = _parse_pair(lower.get("x-ratelimit-usage"), 0, 0)
        r15_lim, rday_lim = _parse_pair(
            lower.get("x-readratelimit-limit"), DEFAULT_15M_READ_LIMIT, DEFAULT_DAILY_READ_LIMIT
        )
        r15_use, rday_use = _parse_pair(lower.get("x-readratelimit-usage"), o15_use, oday_use)

        self.state = {
            "win_15m": win_15m,
            "day_utc": day_str,
            "overall_15m_limit": o15_lim,
            "overall_day_limit": oday_lim,
            "overall_15m_used": o15_use,
            "overall_day_used": oday_use,
            "read_15m_limit": r15_lim,
            "read_day_limit": rday_lim,
            "read_15m_used": r15_use,
            "read_day_used": rday_use,
            "updated_at": datetime.now(tz=timezone.utc).isoformat(),
        }
        write_json(self.state_path, self.state)
        return self._current_usage()

    def snapshot(self) -> dict[str, Any]:
        """Return current rate-limit usage and reset timestamps."""
        return self._current_usage()


def _parse_iso_epoch(iso_str: str | None) -> int:
    if not iso_str:
        return 0
    try:
        return int(datetime.fromisoformat(iso_str.replace("Z", "+00:00")).timestamp())
    except ValueError:
        return 0


def slim_strava_activity(a: dict[str, Any]) -> dict[str, Any]:
    """Return a compact, AI-friendly summary dict for a Strava activity."""
    sport = a.get("sport_type") or a.get("type") or "Other"
    dist_m = a.get("distance") or 0
    moving_s = a.get("moving_time") or 0
    elapsed_s = a.get("elapsed_time") or 0
    avg_speed = a.get("average_speed") or 0
    pace_sec_km = round(1000 / avg_speed) if avg_speed > 0 and "Run" in sport else None
    aid = a.get("id")
    return {
        "activity_id": str(aid) if aid is not None else None,
        "url": f"https://www.strava.com/activities/{aid}" if aid is not None else None,
        "export_original_url": f"https://www.strava.com/activities/{aid}/export_original" if aid is not None else None,
        "date": (a.get("start_date_local") or a.get("start_date") or "")[:10],
        "start_date_local": a.get("start_date_local"),
        "name": a.get("name"),
        "type": sport,
        "distance_km": round(dist_m / 1000, 2),
        "moving_time": fmt_duration(moving_s),
        "moving_seconds": int(round(moving_s)),
        "elapsed_seconds": int(round(elapsed_s)),
        "elevation_gain_m": round(a.get("total_elevation_gain") or 0, 1),
        "avg_hr": a.get("average_heartrate"),
        "max_hr": a.get("max_heartrate"),
        "avg_watts": a.get("average_watts"),
        "weighted_watts": a.get("weighted_average_watts"),
        "kilojoules": a.get("kilojoules"),
        "avg_speed_kmh": round(avg_speed * 3.6, 2) if avg_speed else None,
        "avg_pace_per_km": fmt_duration(pace_sec_km) if pace_sec_km else None,
        "suffer_score": a.get("suffer_score"),
    }


class StravaClient:
    """Rate-limit-aware Strava API v3 client with token and activity caching."""

    def __init__(self, data_dir: Path | None = None):
        load_dotenv()
        self.data_dir = (data_dir or get_data_dir()) / "strava"
        self.token_cache_path = self.data_dir / ".token_cache.json"
        self.index_path = self.data_dir / "activities_index.json"
        self.profile_path = self.data_dir / "athlete_profile.json"
        self.limiter = StravaRateLimiter(self.data_dir / "rate_limit.json")
        self.session = requests.Session()

    def _credentials(self) -> tuple[str, str, str]:
        cid = os.environ.get("STRAVA_CLIENT_ID", "").strip()
        secret = os.environ.get("STRAVA_CLIENT_SECRET", "").strip()
        refresh = os.environ.get("STRAVA_REFRESH_TOKEN", "").strip()
        if not (cid and secret and refresh):
            raise RuntimeError(
                "找不到 Strava API 憑證。請設定 STRAVA_CLIENT_ID、"
                "STRAVA_CLIENT_SECRET 與 STRAVA_REFRESH_TOKEN。"
            )
        return cid, secret, refresh

    def get_access_token(self, force_refresh: bool = False) -> str:
        """Return a valid Strava access token, refreshing via OAuth2 if expired."""
        cid, secret, env_refresh = self._credentials()
        cached = read_json(self.token_cache_path, {}) or {}
        if (
            not force_refresh
            and cached.get("client_id") == cid
            and cached.get("access_token")
            and float(cached.get("expires_at", 0)) > time.time() + 120
        ):
            return cached["access_token"]

        refresh_to_use = (
            cached.get("refresh_token")
            if cached.get("client_id") == cid and cached.get("refresh_token")
            else env_refresh
        )
        resp = self.session.post(
            STRAVA_TOKEN_URL,
            data={
                "client_id": cid,
                "client_secret": secret,
                "refresh_token": refresh_to_use,
                "grant_type": "refresh_token",
            },
            timeout=30,
        )
        if resp.status_code >= 400 and refresh_to_use != env_refresh:
            # Fallback to env refresh token in case cached rotated token is stale
            resp = self.session.post(
                STRAVA_TOKEN_URL,
                data={
                    "client_id": cid,
                    "client_secret": secret,
                    "refresh_token": env_refresh,
                    "grant_type": "refresh_token",
                },
                timeout=30,
            )
        if resp.status_code >= 400:
            raise RuntimeError(
                f"Strava OAuth Token 更新失敗 (HTTP {resp.status_code})：{resp.text[:300]}"
            )
        payload = resp.json()
        write_json(
            self.token_cache_path,
            {
                "client_id": cid,
                "access_token": payload["access_token"],
                "refresh_token": payload.get("refresh_token") or refresh_to_use,
                "expires_at": payload.get("expires_at", time.time() + 18000),
                "athlete": payload.get("athlete"),
            },
        )
        return payload["access_token"]

    def get(
        self,
        path: str,
        params: dict[str, Any] | None = None,
        reserve_15m: int = 3,
        reserve_day: int = 20,
    ) -> Any:
        """Perform a rate-limit-checked GET request to Strava API v3."""
        self.limiter.check_budget(reserve_15m=reserve_15m, reserve_day=reserve_day)
        token = self.get_access_token()
        url = f"{STRAVA_API_BASE}{path}"
        resp = self.session.get(
            url,
            headers={"Authorization": f"Bearer {token}"},
            params=params,
            timeout=30,
        )
        if resp.status_code == 401:
            token = self.get_access_token(force_refresh=True)
            resp = self.session.get(
                url,
                headers={"Authorization": f"Bearer {token}"},
                params=params,
                timeout=30,
            )
        self.limiter.update_from_headers(resp.headers)
        if resp.status_code == 429:
            u = self.limiter.snapshot()
            raise StravaRateLimitError(
                f"觸發 Strava API 429 限流。15 分鐘已用 {u['read_15m_used']}/{u['read_15m_limit']}，"
                f"每日已用 {u['read_day_used']}/{u['read_day_limit']}。"
                f"請於 {u['seconds_to_15m_reset']} 秒後重試。"
            )
        if resp.status_code >= 400:
            raise RuntimeError(f"Strava API 錯誤 (HTTP {resp.status_code})：{resp.text[:300]}")
        return resp.json()

    def load_index(self) -> dict[str, Any]:
        """Load the local Strava activity cache index."""
        data = read_json(self.index_path, {})
        if not isinstance(data, dict) or "activities" not in data:
            return {
                "activities": {},
                "full_history_synced": False,
                "last_synced_at": 0.0,
                "latest_activity_epoch": 0,
            }
        return data

    def save_index(self, index: dict[str, Any]) -> None:
        """Persist the local Strava activity cache index."""
        write_json(self.index_path, index)

    def sync_activity_index(
        self,
        force_refresh: bool = False,
        full_backfill: bool = False,
        cache_ttl: int = DEFAULT_CACHE_TTL_SEC,
        reserve_15m: int = 5,
        reserve_day: int = 30,
        max_pages: int = 25,
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        """Return cached Strava activities, performing incremental or full sync if needed."""
        index = self.load_index()
        acts_map: dict[str, dict[str, Any]] = index["activities"]
        now = time.time()

        is_fresh = (now - float(index.get("last_synced_at", 0))) < cache_ttl
        if not force_refresh and not full_backfill and acts_map and is_fresh:
            return self._sorted_activities(acts_map), {
                "from_cache": True,
                "api_calls": 0,
                "full_history_synced": index.get("full_history_synced", False),
            }

        # Decide incremental vs full backfill
        do_incremental = bool(index.get("full_history_synced")) and not full_backfill
        params_base: dict[str, Any] = {"per_page": 200}
        if do_incremental and index.get("latest_activity_epoch", 0) > 0:
            # Look back 48 hours to catch edited titles/descriptions or timezone overlaps
            params_base["after"] = max(0, int(index["latest_activity_epoch"]) - 172800)

        api_calls = 0
        pages_fetched = 0
        new_activities = 0
        changed_activities = 0
        stopped_for_rate_limit = False
        completed_all_pages = False

        try:
            for page in range(1, max_pages + 1):
                batch = self.get(
                    "/athlete/activities",
                    params={**params_base, "page": page},
                    reserve_15m=reserve_15m,
                    reserve_day=reserve_day,
                )
                api_calls += 1
                pages_fetched += 1
                if not batch:
                    completed_all_pages = True
                    break
                for item in batch:
                    aid = str(item["id"])
                    prev = acts_map.get(aid)
                    if prev is None:
                        new_activities += 1
                        changed_activities += 1
                    elif (
                        prev.get("name") != item.get("name")
                        or prev.get("distance") != item.get("distance")
                        or prev.get("moving_time") != item.get("moving_time")
                        or prev.get("total_elevation_gain") != item.get("total_elevation_gain")
                    ):
                        changed_activities += 1
                    acts_map[aid] = item
                    epoch = _parse_iso_epoch(item.get("start_date"))
                    if epoch > int(index.get("latest_activity_epoch", 0)):
                        index["latest_activity_epoch"] = epoch
                if len(batch) < 200:
                    completed_all_pages = True
                    break
                time.sleep(0.1)
        except StravaRateLimitError as exc:
            if not acts_map:
                raise
            stopped_for_rate_limit = True
            rate_warning = str(exc)
        else:
            rate_warning = None

        index["activities"] = acts_map
        index["last_synced_at"] = time.time()
        if completed_all_pages and not do_incremental:
            index["full_history_synced"] = True
        self.save_index(index)

        return self._sorted_activities(acts_map), {
            "from_cache": False,
            "api_calls": api_calls,
            "pages_fetched": pages_fetched,
            "new_activities": new_activities,
            "changed_activities": changed_activities,
            "incremental": do_incremental,
            "full_history_synced": index.get("full_history_synced", False),
            "stopped_for_rate_limit": stopped_for_rate_limit,
            "rate_limit_warning": rate_warning,
        }

    @staticmethod
    def _sorted_activities(acts_map: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
        rows = list(acts_map.values())
        rows.sort(key=lambda a: a.get("start_date_local") or a.get("start_date") or "", reverse=True)
        return rows

    def get_athlete_and_stats(self, force_refresh: bool = False) -> dict[str, Any]:
        """Fetch Strava athlete profile and official summary totals (cached)."""
        cached = read_json(self.profile_path, {}) or {}
        if (
            not force_refresh
            and cached.get("athlete")
            and cached.get("stats")
            and (time.time() - float(cached.get("fetched_at", 0))) < DEFAULT_CACHE_TTL_SEC
        ):
            return {**cached, "from_cache": True}

        athlete = self.get("/athlete")
        stats = self.get(f"/athletes/{athlete['id']}/stats")
        payload = {
            "athlete": {
                "id": athlete.get("id"),
                "username": athlete.get("username"),
                "firstname": athlete.get("firstname"),
                "lastname": athlete.get("lastname"),
                "city": athlete.get("city"),
                "country": athlete.get("country"),
                "weight": athlete.get("weight"),
                "ftp": athlete.get("ftp"),
            },
            "stats": stats,
            "fetched_at": time.time(),
        }
        write_json(self.profile_path, payload)
        return {**payload, "from_cache": False}

    def get_activity_detail(self, activity_id: str, force_refresh: bool = False) -> tuple[dict[str, Any], bool]:
        """Fetch single Strava activity detail, returning (detail, from_cache)."""
        detail_path = self.data_dir / "activities" / str(activity_id) / "detail.json"
        if not force_refresh:
            cached = read_json(detail_path)
            if isinstance(cached, dict) and cached.get("id"):
                return cached, True
        detail = self.get(f"/activities/{activity_id}", params={"include_all_efforts": "true"})
        write_json(detail_path, detail)
        return detail, False

    def get_segment_detail(
        self,
        segment_id: str | int,
        force_refresh: bool = False,
        reserve_15m: int = 5,
        reserve_day: int = 30,
    ) -> tuple[dict[str, Any], bool]:
        """Fetch and permanently cache a Strava segment detail (includes total_elevation_gain)."""
        seg_path = self.data_dir / "segments" / f"{segment_id}.json"
        if not force_refresh:
            cached = read_json(seg_path)
            if isinstance(cached, dict) and cached.get("id"):
                return cached, True
        seg = self.get(f"/segments/{segment_id}", reserve_15m=reserve_15m, reserve_day=reserve_day)
        if isinstance(seg, dict) and seg.get("id"):
            write_json(seg_path, seg)
        return seg, False

    def get_segment_streams(
        self,
        segment_id: str | int,
        force_refresh: bool = False,
        reserve_15m: int = 5,
        reserve_day: int = 30,
    ) -> tuple[dict[str, Any], bool]:
        """Fetch and permanently cache segment distance, altitude, and latlng streams."""
        stream_path = self.data_dir / "segments" / f"{segment_id}_streams.json"
        if not force_refresh:
            cached = read_json(stream_path)
            if isinstance(cached, dict) and ("altitude" in cached or "distance" in cached):
                return cached, True
        streams = self.get(
            f"/segments/{segment_id}/streams",
            params={"keys": "latlng,distance,altitude", "key_by_type": "true"},
            reserve_15m=reserve_15m,
            reserve_day=reserve_day,
        )
        if isinstance(streams, dict) and streams:
            write_json(stream_path, streams)
            return streams, False
        return {}, False

    def sync_starred_segments(
        self,
        force_refresh: bool = False,
        cache_ttl: int = DEFAULT_CACHE_TTL_SEC,
        reserve_15m: int = 5,
        reserve_day: int = 30,
        fetch_details: bool = True,
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        """Fetch and cache the athlete's starred Strava segments and their elevation gain."""
        starred_path = self.data_dir / "starred_segments.json"
        cached = read_json(starred_path, {}) or {}
        now = time.time()
        segs = cached.get("segments") if isinstance(cached, dict) else None
        if not force_refresh and isinstance(segs, list) and (now - float(cached.get("last_synced_at", 0))) < cache_ttl:
            return segs, {"from_cache": True, "api_calls": 0}

        all_segs: list[dict[str, Any]] = []
        page = 1
        calls = 0
        while page <= 20:
            batch = self.get(
                "/segments/starred",
                params={"per_page": 100, "page": page},
                reserve_15m=reserve_15m,
                reserve_day=reserve_day,
            )
            calls += 1
            if not isinstance(batch, list) or not batch:
                break
            all_segs.extend(batch)
            if len(batch) < 100:
                break
            page += 1
            time.sleep(0.2)

        if fetch_details:
            for seg in all_segs:
                if not isinstance(seg, dict) or seg.get("id") is None:
                    continue
                if seg.get("total_elevation_gain") is None:
                    try:
                        det, from_cache = self.get_segment_detail(
                            seg["id"],
                            reserve_15m=reserve_15m,
                            reserve_day=reserve_day,
                        )
                        if isinstance(det, dict) and det.get("total_elevation_gain") is not None:
                            seg["total_elevation_gain"] = det["total_elevation_gain"]
                        if not from_cache:
                            calls += 1
                            time.sleep(0.2)
                    except StravaRateLimitError:
                        break
                    except Exception:
                        pass
                try:
                    _, st_from_cache = self.get_segment_streams(
                        seg["id"],
                        reserve_15m=reserve_15m,
                        reserve_day=reserve_day,
                    )
                    if not st_from_cache:
                        calls += 1
                        time.sleep(0.2)
                except StravaRateLimitError:
                    break
                except Exception:
                    continue

        write_json(
            starred_path,
            {
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "last_synced_at": time.time(),
                "segments": all_segs,
            },
        )
        return all_segs, {"from_cache": False, "api_calls": calls}


_strava_client: StravaClient | None = None


def get_strava_client() -> StravaClient:
    """Return a singleton StravaClient instance."""
    global _strava_client
    if _strava_client is None:
        _strava_client = StravaClient()
    return _strava_client


# ---------------------------------------------------------------- MCP tools
def tool_strava_rate_limit(args: dict[str, Any]) -> dict[str, Any]:
    """Return current Strava API rate-limit status and local cache summary."""
    sc = get_strava_client()
    idx = sc.load_index()
    detail_dir = sc.data_dir / "activities"
    cached_details = sum(1 for p in detail_dir.glob("*/detail.json")) if detail_dir.is_dir() else 0
    return {
        "rate_limit": sc.limiter.snapshot(),
        "cache": {
            "data_dir": str(sc.data_dir),
            "cached_activities_count": len(idx.get("activities", {})),
            "cached_activity_details_count": cached_details,
            "full_history_synced": idx.get("full_history_synced", False),
            "last_synced_at": (
                datetime.fromtimestamp(idx["last_synced_at"], tz=timezone.utc).isoformat()
                if idx.get("last_synced_at")
                else None
            ),
        },
        "free_tier_limits": {
            "read_15m": 100,
            "read_daily": 1000,
            "overall_15m": 200,
            "overall_daily": 2000,
        },
    }


def tool_strava_profile(args: dict[str, Any]) -> dict[str, Any]:
    """Fetch Strava athlete profile, official recent/YTD/all-time stats, and latest activity."""
    sc = get_strava_client()
    info = sc.get_athlete_and_stats(force_refresh=bool(args.get("refresh")))
    acts, sync_meta = sc.sync_activity_index(
        force_refresh=bool(args.get("refresh")),
        max_pages=1,
    )
    return {
        "athlete": info["athlete"],
        "stats": info["stats"],
        "latest_activity": slim_strava_activity(acts[0]) if acts else None,
        "sync": sync_meta,
        "rate_limit": sc.limiter.snapshot(),
    }


def tool_strava_activities(args: dict[str, Any]) -> dict[str, Any]:
    """Query Strava activities by date range and optional sport type using local incremental cache."""
    start, end = parse_range(args, 90)
    limit = min(int(args.get("limit", 50)), 500)
    sport_filter = (args.get("type") or "").strip().lower()
    sc = get_strava_client()
    acts, sync_meta = sc.sync_activity_index(force_refresh=bool(args.get("refresh")))

    s_iso, e_iso = start.isoformat(), end.isoformat()
    filtered = []
    for a in acts:
        d = (a.get("start_date_local") or a.get("start_date") or "")[:10]
        if not d or d < s_iso or d > e_iso:
            continue
        sport = (a.get("sport_type") or a.get("type") or "").lower()
        if sport_filter and sport != sport_filter and sport_filter not in sport:
            continue
        filtered.append(slim_strava_activity(a))
        if len(filtered) >= limit:
            break

    return {
        "range": {"start": s_iso, "end": e_iso},
        "count": len(filtered),
        "activities": filtered,
        "sync": sync_meta,
        "rate_limit": sc.limiter.snapshot(),
    }


def tool_strava_activity_detail(args: dict[str, Any]) -> dict[str, Any]:
    """Fetch full Strava detail for one activity (cached locally after first read)."""
    aid = str(args["activity_id"])
    sc = get_strava_client()
    detail, from_cache = sc.get_activity_detail(aid, force_refresh=bool(args.get("refresh")))
    return {
        "from_cache": from_cache,
        "activity": detail,
        "rate_limit": sc.limiter.snapshot(),
    }


def tool_strava_personal_bests(args: dict[str, Any]) -> dict[str, Any]:
    """Calculate running personal bests (1500m to marathon) from Strava activity history."""
    sc = get_strava_client()
    acts, sync_meta = sc.sync_activity_index(
        force_refresh=bool(args.get("refresh")),
        full_backfill=not sc.load_index().get("full_history_synced", False),
    )
    runs = [
        a
        for a in acts
        if (a.get("sport_type") or a.get("type") or "") in RUN_SPORT_TYPES
        and (a.get("distance") or 0) > 500
        and (a.get("moving_time") or 0) > 0
    ]
    out = []
    for target in TARGETS:
        tol = 0.04 if target >= 21097 else 0.03
        cand = [
            a
            for a in runs
            if abs((a.get("distance") or 0) - target) <= target * tol
        ]
        cand.sort(key=lambda a: (a["moving_time"]) / a["distance"])
        out.append({
            "label": LABELS[target],
            "best": slim_strava_activity(cand[0]) if cand else None,
            "note": "整場成績：依 Strava 活動移動時間（moving_time）與總距離計算",
        })

    return {
        "personal_bests": out,
        "total_activities_scanned": len(acts),
        "total_runs_scanned": len(runs),
        "sync": sync_meta,
        "rate_limit": sc.limiter.snapshot(),
    }


def tool_strava_sport_records(args: dict[str, Any]) -> dict[str, Any]:
    """Summarize all-time Strava records grouped by sport type."""
    sc = get_strava_client()
    acts, sync_meta = sc.sync_activity_index(
        force_refresh=bool(args.get("refresh")),
        full_backfill=not sc.load_index().get("full_history_synced", False),
    )
    by_type: dict[str, list[dict[str, Any]]] = {}
    for a in acts:
        t = a.get("sport_type") or a.get("type") or "Other"
        by_type.setdefault(t, []).append(a)

    type_filter = (args.get("type") or "").strip().lower()
    out = []
    for t, rows in sorted(by_type.items(), key=lambda kv: -len(kv[1])):
        if type_filter and t.lower() != type_filter:
            continue
        longest_dist = max(rows, key=lambda a: a.get("distance") or 0)
        longest_time = max(rows, key=lambda a: a.get("moving_time") or 0)
        dates = [
            (a.get("start_date_local") or a.get("start_date") or "")[:10]
            for a in rows
            if (a.get("start_date_local") or a.get("start_date"))
        ]
        out.append({
            "type": t,
            "count": len(rows),
            "total_hours": round(sum((a.get("moving_time") or 0) for a in rows) / 3600, 1),
            "total_km": round(sum((a.get("distance") or 0) for a in rows) / 1000, 1),
            "total_elevation_m": round(sum((a.get("total_elevation_gain") or 0) for a in rows), 1),
            "longest_distance": slim_strava_activity(longest_dist),
            "longest_duration": slim_strava_activity(longest_time),
            "first": min(dates) if dates else None,
            "last": max(dates) if dates else None,
        })

    return {
        "sports": out,
        "total_activities_scanned": len(acts),
        "sync": sync_meta,
        "rate_limit": sc.limiter.snapshot(),
    }


def tool_strava_sync_all(args: dict[str, Any]) -> dict[str, Any]:
    """Incrementally sync Strava activity summaries and (optionally budgeted) details to disk."""
    data_dir = get_data_dir(args.get("output_dir"))
    sc = StravaClient(data_dir=data_dir)
    acts, sync_meta = sc.sync_activity_index(
        force_refresh=True,
        full_backfill=bool(args.get("full_backfill", not sc.load_index().get("full_history_synced", False))),
        reserve_15m=10,
        reserve_day=50,
    )

    fetch_details = bool(args.get("fetch_details", False))
    detail_budget = max(0, min(int(args.get("detail_budget", 25)), 80))
    details_fetched = 0
    details_skipped_cached = 0
    detail_warning = None

    if fetch_details and detail_budget > 0:
        for a in acts:
            aid = str(a["id"])
            detail_path = sc.data_dir / "activities" / aid / "detail.json"
            if detail_path.exists() and detail_path.stat().st_size > 2:
                details_skipped_cached += 1
                continue
            if details_fetched >= detail_budget:
                break
            try:
                sc.get_activity_detail(aid)
                details_fetched += 1
                time.sleep(0.25)
            except StravaRateLimitError as exc:
                detail_warning = str(exc)
                break

    return {
        "source": "strava_activities",
        "output_dir": str(sc.data_dir),
        "total_cached_activities": len(acts),
        "index_sync": sync_meta,
        "details_fetched": details_fetched,
        "details_skipped_cached": details_skipped_cached,
        "detail_warning": detail_warning,
        "rate_limit": sc.limiter.snapshot(),
    }
