"""雲端 Blob 快取載入、結構自動升級與 Garmin／Strava 批次同步引擎。"""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable

from auto_sync import _adaptive_pause
from blob_store import (
    ARCHIVE_BLOB_PATH,
    META_BLOB_PATH,
    PAYLOAD_BLOB_PATH,
    _ETAG_MARKER,
    BlobQuotaExceededError,
    BlobStateStore,
    blob_configured,
    compute_data_tree_hash,
    is_blob_quota_error,
    pack_data_dir,
)
from github_store import GitHubStateStore, github_storage_configured
from completeness import audit_garmin_raw, compute_completeness
from garmin_personal_mcp.config import get_data_dir, write_json
from garmin_personal_mcp.garmin_client import (
    HEALTH_RANGE_ENDPOINTS,
    get_garmin_client,
    retry,
    tool_garmin_sync_health,
)
from garmin_personal_mcp.strava_client import StravaClient, StravaRateLimitError
from generate_dashboard import build_dashboard_payload

_SYNC_LOCK = threading.Lock()
_WARM_LOCK = threading.Lock()
_UPGRADE_LOCK = threading.Lock()
_WARM_CACHE: dict[str, Any] = {
    "etag": None,
    "payload": None,
    "data_js_bytes": None,
    "data_js_etag": None,
    "meta": None,
    "checked_at": 0.0,
}
_WARM_TTL_SEC = 120.0
_LOCAL_META: dict[str, Any] = {}
_LOCAL_PAYLOAD_CACHE: dict[str, Any] = {"data": None}


def _canonical_payload_hash(payload: dict[str, Any]) -> str:
    """Hash dashboard payload while ignoring volatile runtime timestamps and rate-limit snapshots."""
    snap = dict(payload or {})
    snap.pop("generated_at", None)
    snap.pop("google_maps_api_key", None)
    snap.pop("cloud_error", None)
    comp = snap.get("completeness")
    if isinstance(comp, dict):
        c_copy = dict(comp)
        c_copy.pop("checked_at", None)
        sc = c_copy.get("strava")
        if isinstance(sc, dict):
            s_copy = dict(sc)
            s_copy.pop("rate_limit", None)
            c_copy["strava"] = s_copy
        snap["completeness"] = c_copy
    raw = json.dumps(snap, ensure_ascii=False, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _fallback_payload_on_blob_error(data_dir: Path, err_msg: str) -> dict[str, Any]:
    """Return local cached data if present, else a safe empty structure tagged with cloud_error."""
    has_local = (data_dir / "strava").is_dir() or (data_dir / "garmin").is_dir()
    if has_local:
        try:
            base = build_dashboard_payload(data_dir=data_dir)
        except Exception:
            base = {"generated_at": "", "strava": {}, "garmin": {}, "completeness": {}}
    else:
        base = {"generated_at": "", "strava": {}, "garmin": {}, "completeness": {}}
    out = inject_live_runtime_fields(base)
    out["cloud_error"] = err_msg
    return out


def cloud_storage_configured() -> bool:
    """Return True when either GitHub Private Repo storage or Vercel Blob is configured."""
    return github_storage_configured() or blob_configured()


def get_store() -> BlobStateStore | GitHubStateStore:
    if github_storage_configured():
        return GitHubStateStore()
    return BlobStateStore()


def cloud_data_dir(is_blob_fn: Callable[[], bool] = cloud_storage_configured) -> Path:
    if is_blob_fn():
        return Path("/tmp/gs-data")
    return get_data_dir()


def inject_live_runtime_fields(payload: dict[str, Any]) -> dict[str, Any]:
    out = dict(payload)
    out["google_maps_api_key"] = os.environ.get("GOOGLE_MAPS_API_KEY", "").strip()
    return out


def read_cloud_meta(store: Any, is_blob_fn: Callable[[], bool] = cloud_storage_configured) -> dict[str, Any]:
    if is_blob_fn():
        with _WARM_LOCK:
            now = time.monotonic()
            if _WARM_CACHE["meta"] is not None and (now - _WARM_CACHE["checked_at"]) < _WARM_TTL_SEC:
                return dict(_WARM_CACHE["meta"])
        try:
            meta = store.get_meta()
        except Exception as exc:
            if is_blob_quota_error(exc):
                with _WARM_LOCK:
                    fallback = dict(_WARM_CACHE["meta"] or {})
                    fallback["cloud_error"] = str(exc)
                    _WARM_CACHE["meta"] = fallback
                    _WARM_CACHE["checked_at"] = time.monotonic()
                    return dict(fallback)
            raise
        if not isinstance(meta, dict):
            meta = {}
        with _WARM_LOCK:
            _WARM_CACHE["meta"] = meta
        return dict(meta)
    return dict(_LOCAL_META)


def write_cloud_meta(
    store: Any,
    meta: dict[str, Any],
    is_blob_fn: Callable[[], bool] = cloud_storage_configured,
) -> None:
    if is_blob_fn():
        store.save_meta(meta)
        with _WARM_LOCK:
            _WARM_CACHE["meta"] = dict(meta)
            _WARM_CACHE["checked_at"] = time.monotonic()
    else:
        _LOCAL_META.clear()
        _LOCAL_META.update(meta)


def build_data_js_entry(payload: dict[str, Any]) -> tuple[bytes, str]:
    raw = ("window.DASHBOARD_DATA = " + json.dumps(payload, ensure_ascii=False) + ";\n").encode("utf-8")
    etag = f'W/"{hashlib.sha256(raw).hexdigest()[:16]}"'
    return raw, etag


def upgrade_payload_if_needed(
    data_dir: Path,
    store: Any,
    cached: dict[str, Any],
) -> tuple[dict[str, Any], str | None]:
    """Rebuild and persist Blob payload once when an older cached payload lacks location enrichment."""
    strava_part = cached.get("strava") or {}
    if (
        strava_part.get("geo_enriched") == 2
        and strava_part.get("poly_enriched") == 1
    ) or int(strava_part.get("total_activities") or 0) <= 0:
        return cached, None
    with _UPGRADE_LOCK:
        latest = store.get_payload() or cached
        latest_strava = latest.get("strava") or {}
        if latest_strava.get("geo_enriched") == 2 and latest_strava.get("poly_enriched") == 1:
            return latest, store._head_etag("garmin-strava/payload.json.gz")
        try:
            store.hydrate_data_dir(data_dir)
            if (data_dir / "strava" / "activities_index.json").is_file():
                upgraded = build_dashboard_payload(data_dir=data_dir)
                store.save_archive(data_dir)
                store.save_payload(upgraded)
                return upgraded, store._head_etag("garmin-strava/payload.json.gz")
        except Exception:
            pass
        return latest, None


def load_or_init_payload(
    data_dir: Path,
    store: Any,
    is_blob_fn: Callable[[], bool] = cloud_storage_configured,
) -> dict[str, Any]:
    if is_blob_fn():
        now = time.monotonic()
        with _WARM_LOCK:
            if _WARM_CACHE["payload"] is not None and (now - _WARM_CACHE["checked_at"]) < _WARM_TTL_SEC:
                return _WARM_CACHE["payload"]

        try:
            remote_etag = store._head_etag("garmin-strava/payload.json.gz")
            with _WARM_LOCK:
                if (
                    remote_etag is not None
                    and _WARM_CACHE["payload"] is not None
                    and _WARM_CACHE["etag"] == remote_etag
                ):
                    _WARM_CACHE["checked_at"] = time.monotonic()
                    return _WARM_CACHE["payload"]

            cached = store.get_payload()
            if cached is not None:
                cached, upgraded_etag = upgrade_payload_if_needed(data_dir, store, cached)
                if upgraded_etag is not None:
                    remote_etag = upgraded_etag
                out = inject_live_runtime_fields(cached)
                raw_js, js_etag = build_data_js_entry(out)
                with _WARM_LOCK:
                    _WARM_CACHE.update({
                        "etag": remote_etag,
                        "payload": out,
                        "data_js_bytes": raw_js,
                        "data_js_etag": js_etag,
                        "checked_at": time.monotonic(),
                    })
                return out

            store.hydrate_data_dir(data_dir)
            payload = inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
            raw_js, js_etag = build_data_js_entry(payload)
            with _WARM_LOCK:
                _WARM_CACHE.update({
                    "etag": None,
                    "payload": payload,
                    "data_js_bytes": raw_js,
                    "data_js_etag": js_etag,
                    "checked_at": time.monotonic(),
                })
            return payload
        except Exception as exc:
            if is_blob_quota_error(exc):
                with _WARM_LOCK:
                    existing = _WARM_CACHE.get("payload")
                    if existing is not None:
                        _WARM_CACHE["checked_at"] = time.monotonic()
                        return existing
                fallback = _fallback_payload_on_blob_error(data_dir, str(exc))
                raw_js, js_etag = build_data_js_entry(fallback)
                with _WARM_LOCK:
                    _WARM_CACHE.update({
                        "etag": None,
                        "payload": fallback,
                        "data_js_bytes": raw_js,
                        "data_js_etag": js_etag,
                        "checked_at": time.monotonic(),
                    })
                return fallback
            raise

    if _LOCAL_PAYLOAD_CACHE["data"] is None:
        _LOCAL_PAYLOAD_CACHE["data"] = build_dashboard_payload(data_dir=data_dir)
    return inject_live_runtime_fields(_LOCAL_PAYLOAD_CACHE["data"])


def persist_all(
    data_dir: Path,
    store: Any,
    payload: dict[str, Any],
    meta: dict[str, Any],
    is_blob_fn: Callable[[], bool] = cloud_storage_configured,
    force_archive: bool = False,
    force_payload: bool = False,
) -> None:
    if is_blob_fn():
        new_meta = dict(meta) if isinstance(meta, dict) else {}
        new_meta.pop("cloud_error", None)
        tree_hash = compute_data_tree_hash(data_dir)
        payload_hash = _canonical_payload_hash(payload)
        prev_tree_hash = new_meta.get("archive_hash")
        prev_payload_hash = new_meta.get("payload_hash")

        need_archive = bool(force_archive or not prev_tree_hash or tree_hash != prev_tree_hash)
        need_payload = bool(force_payload or not prev_payload_hash or payload_hash != prev_payload_hash)

        if isinstance(store, GitHubStateStore):
            bundle: dict[str, bytes] = {}
            if need_archive:
                bundle[ARCHIVE_BLOB_PATH] = pack_data_dir(data_dir)
                new_meta["archive_hash"] = tree_hash
            if need_payload:
                bundle[PAYLOAD_BLOB_PATH] = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                import gzip
                bundle[PAYLOAD_BLOB_PATH] = gzip.compress(bundle[PAYLOAD_BLOB_PATH], compresslevel=6)
                new_meta["payload_hash"] = payload_hash
            bundle[META_BLOB_PATH] = json.dumps(new_meta, ensure_ascii=False).encode("utf-8")
            shas = store.save_bundle(bundle)
            if need_archive and shas.get(ARCHIVE_BLOB_PATH):
                data_dir.mkdir(parents=True, exist_ok=True)
                (data_dir / _ETAG_MARKER).write_text(shas[ARCHIVE_BLOB_PATH], encoding="utf-8")
            remote_etag = shas.get(PAYLOAD_BLOB_PATH) or store._head_etag(PAYLOAD_BLOB_PATH)
        else:
            if need_archive:
                store.save_archive(data_dir)
                new_meta["archive_hash"] = tree_hash
            if need_payload:
                store.save_payload(payload)
                new_meta["payload_hash"] = payload_hash
            store.save_meta(new_meta)
            remote_etag = store._head_etag(PAYLOAD_BLOB_PATH)

        live_payload = inject_live_runtime_fields(payload)
        raw_js, js_etag = build_data_js_entry(live_payload)
        with _WARM_LOCK:
            _WARM_CACHE.update({
                "etag": remote_etag,
                "payload": live_payload,
                "data_js_bytes": raw_js,
                "data_js_etag": js_etag,
                "meta": dict(new_meta),
                "checked_at": time.monotonic(),
            })
    else:
        _LOCAL_PAYLOAD_CACHE["data"] = payload
        _LOCAL_META.clear()
        _LOCAL_META.update(meta)


def repair_garmin_cloud(data_dir: Path, max_errors: int = 10) -> tuple[int, int]:
    audit = audit_garmin_raw(data_dir, date.today())
    error_chunks = audit.get("error_chunks", [])[:max_errors]
    if not error_chunks:
        return 0, 0
    raw_dir = data_dir / "garmin" / "raw"
    client = get_garmin_client()
    repaired = 0
    still_error = 0
    for item in error_chunks:
        ep = item["endpoint"]
        cs, ce = item.get("start"), item.get("end")
        target = raw_dir / ep / item["file"]
        try:
            if ep in HEALTH_RANGE_ENDPOINTS and cs and ce:
                method = HEALTH_RANGE_ENDPOINTS[ep][0]
                payload = retry(getattr(client, method), cs, ce)
            elif ep == "fitness_age" and cs:
                payload = retry(client.get_fitness_age, cs)
            else:
                continue
            write_json(target, payload)
            repaired += 1
        except Exception as exc:
            write_json(target, {"error": str(exc)[:300]})
            still_error += 1
        time.sleep(0.35)
    return repaired, still_error


def build_cloud_auto_sync(comp: dict[str, Any], meta: dict[str, Any]) -> dict[str, Any]:
    sc = comp.get("strava") or {}
    gc = comp.get("garmin") or {}
    pending = int(sc.get("details_missing") or 0)
    garmin_partial = bool(meta.get("garmin_partial", False))
    garmin_daily_missing = int(gc.get("daily_details_missing") or 0)
    needs_more = pending > 0 or garmin_partial or garmin_daily_missing > 0 or not bool(sc.get("full_history_synced", False))

    state = "waiting_window" if (meta.get("last_sync_at") and needs_more) else ("completed" if meta.get("last_sync_at") else "idle")
    return {
        "active": False,
        "cloud_mode": True,
        "state": state,
        "phase": (
            f"雲端自動排程接力中（尚缺 Strava {pending} 筆／Garmin {garmin_daily_missing} 天，Vercel 每 2 小時執行一次）"
            if state == "waiting_window"
            else ("雲端資料已同步至最新狀態" if state == "completed" else "待命中")
        ),
        "pending_details": pending,
        "garmin_partial": garmin_partial,
        "wait_seconds_remaining": 0,
        "logs": meta.get("logs", [])[-8:],
    }


def run_cloud_sync_step(
    reason: str = "manual",
    is_blob_fn: Callable[[], bool] = cloud_storage_configured,
) -> dict[str, Any]:
    """Execute one time-bounded Garmin + Strava sync batch and persist back to Private Blob."""
    data_dir = cloud_data_dir(is_blob_fn)
    store = get_store()

    with _SYNC_LOCK:
        if is_blob_fn():
            store.hydrate_data_dir(data_dir)
        meta = read_cloud_meta(store, is_blob_fn)
        prev_payload = load_or_init_payload(data_dir, store, is_blob_fn)
        prev_payload_hash = meta.get("payload_hash") or (
            _canonical_payload_hash(prev_payload)
            if (prev_payload.get("strava") or prev_payload.get("garmin"))
            else ""
        )
        comp_before = compute_completeness(data_dir)
        history_seeded = bool(meta.get("garmin_history_seeded", False))
        garmin_days = 14 if history_seeded else 1460
        garmin_max_sec = 75 if history_seeded else 120

        def _sync_garmin_phase() -> dict[str, Any]:
            repaired, still_err = repair_garmin_cloud(data_dir)
            recent = tool_garmin_sync_health({
                "days": garmin_days,
                "output_dir": str(data_dir),
                "daily_detail_budget": 35,
                "pause": 0.35,
                "max_seconds": garmin_max_sec,
            })
            return {"repaired_chunks": repaired, "still_error": still_err, "recent_sync": recent}

        sc = StravaClient(data_dir=data_dir)
        full_synced = bool((comp_before.get("strava") or {}).get("full_history_synced", False))

        with ThreadPoolExecutor(max_workers=2) as pool:
            garmin_fut = pool.submit(_sync_garmin_phase)
            strava_fut = pool.submit(
                sc.sync_activity_index,
                force_refresh=True,
                full_backfill=not full_synced,
                reserve_15m=10,
                reserve_day=50,
            )
            garmin_res = garmin_fut.result()
            strava_rate_hit = False
            idx_meta: dict[str, Any] = {}
            try:
                _, idx_meta = strava_fut.result()
            except StravaRateLimitError:
                strava_rate_hit = True

        new_acts = int((idx_meta or {}).get("new_activities") or 0)
        changed_acts = int((idx_meta or {}).get("changed_activities") or 0)
        seg_meta: dict[str, Any] = {}
        if not strava_rate_hit:
            try:
                _, seg_meta = sc.sync_starred_segments(
                    force_refresh=new_acts > 0, cache_ttl=900, reserve_15m=10, reserve_day=50
                )
            except Exception:
                pass

        acts = sc._sorted_activities(sc.load_index()["activities"])
        pending_ids = [
            str(a["id"])
            for a in acts
            if not (sc.data_dir / "activities" / str(a["id"]) / "detail.json").is_file()
        ]
        snap = sc.limiter.snapshot()
        avail_15m = max(0, int(snap.get("read_15m_remaining", 0)) - 10)
        avail_day = max(0, int(snap.get("read_day_remaining", 0)) - 50)
        batch_cap = min(len(pending_ids), avail_15m, avail_day, 50)

        fetched_details = 0
        if not strava_rate_hit and batch_cap > 0:
            for aid in pending_ids[:batch_cap]:
                try:
                    sc.get_activity_detail(aid)
                    fetched_details += 1
                    time.sleep(_adaptive_pause(max(0, avail_15m - fetched_details)))
                except StravaRateLimitError:
                    strava_rate_hit = True
                    break

        garmin_recent = garmin_res.get("recent_sync") or {}
        garmin_partial = bool(garmin_recent.get("partial", False))
        if not history_seeded and not garmin_partial:
            history_seeded = True

        any_changed = any([
            int(garmin_res.get("repaired_chunks") or 0),
            int(garmin_recent.get("health_chunks_fetched") or 0),
            int(garmin_recent.get("daily_details_fetched") or 0),
            int(garmin_recent.get("activities_fetched_new") or 0),
            new_acts,
            changed_acts,
            int((seg_meta or {}).get("api_calls") or 0),
            fetched_details,
        ])

        comp_after = compute_completeness(data_dir)
        sc_after = comp_after.get("strava") or {}
        gc_after = comp_after.get("garmin") or {}
        pending_after = int(sc_after.get("details_missing") or 0)
        daily_missing_after = int(gc_after.get("daily_details_missing") or 0)

        needs_geo_backfill = (prev_payload.get("strava") or {}).get("geo_enriched") != 2
        has_prev_data = bool(prev_payload.get("strava") or prev_payload.get("garmin"))
        if any_changed or needs_geo_backfill or not has_prev_data:
            payload = inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
        else:
            payload = prev_payload

        new_payload_hash = _canonical_payload_hash(payload)
        payload_data_changed = (not prev_payload_hash) or (new_payload_hash != prev_payload_hash)
        hard_activity_change = any([
            int(garmin_res.get("repaired_chunks") or 0),
            int(garmin_recent.get("daily_details_fetched") or 0),
            int(garmin_recent.get("activities_fetched_new") or 0),
            new_acts,
            changed_acts,
            fetched_details,
        ])
        should_persist_blob = bool(
            payload_data_changed
            or hard_activity_change
            or needs_geo_backfill
            or not is_blob_fn()
            or (store.get_payload() is None if is_blob_fn() else False)
        )

        now_str = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")
        prev_logs = list(meta.get("logs") or [])
        log_entry = (
            f"[{now_str}] ({reason}) Garmin +{garmin_recent.get('health_chunks_fetched', 0)} 區間 / "
            f"+{garmin_recent.get('daily_details_fetched', 0)} 明細；Strava +{fetched_details} 詳情（尚缺 {pending_after}）"
        )
        new_meta = {
            "last_sync_at": now_str,
            "garmin_history_seeded": history_seeded,
            "garmin_partial": garmin_partial or daily_missing_after > 0,
            "pending_details": pending_after,
            "archive_hash": meta.get("archive_hash"),
            "payload_hash": new_payload_hash if should_persist_blob else meta.get("payload_hash"),
            "logs": (prev_logs + [log_entry])[-12:],
        }

        state_changed = (
            new_meta["garmin_history_seeded"] != meta.get("garmin_history_seeded")
            or new_meta["garmin_partial"] != meta.get("garmin_partial")
            or new_meta["pending_details"] != meta.get("pending_details")
        )

        if should_persist_blob:
            persist_all(
                data_dir,
                store,
                payload,
                new_meta,
                is_blob_fn,
                force_archive=hard_activity_change or not meta.get("archive_hash"),
                force_payload=payload_data_changed or needs_geo_backfill,
            )
        elif reason == "manual" or state_changed or not is_blob_fn():
            write_cloud_meta(store, new_meta, is_blob_fn)
        elif is_blob_fn():
            with _WARM_LOCK:
                _WARM_CACHE["meta"] = dict(new_meta)

        needs_more = pending_after > 0 or garmin_partial or daily_missing_after > 0 or strava_rate_hit or not bool(sc_after.get("full_history_synced", False))
        auto_sync = build_cloud_auto_sync(comp_after, new_meta)
        msg = (
            f"雲端本批同步完成（Strava +{fetched_details} 筆、Garmin +{garmin_recent.get('daily_details_fetched', 0)} 天）；"
            f"尚有 {pending_after} 筆 Strava 與 {daily_missing_after} 天 Garmin，將由 Vercel 每 2 小時排程自動接力補齊。"
            if needs_more
            else f"雲端一鍵同步完成！Garmin 健康與 Strava 全部 {sc_after.get('cached_activities', 0)} 筆活動已達最新完整狀態。"
        )
        return {
            "ok": True,
            "mode": "scheduled" if needs_more else "done",
            "rebuilt": should_persist_blob,
            "cloud_mode": True,
            "auto_sync": auto_sync,
            "payload": payload,
            "message": msg,
        }
