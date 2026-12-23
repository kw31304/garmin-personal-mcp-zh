"""Vercel FastAPI entrypoint with passcode cookie auth, Private Blob storage, and scheduled sync."""
from __future__ import annotations

import hashlib
import hmac
import html
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, Form, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response

_ROOT_DIR = Path(__file__).resolve().parent
_DASH_DIR = _ROOT_DIR / "dashboard"
_SRC_DIR = _ROOT_DIR / "src"
for _p in (str(_DASH_DIR), str(_SRC_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from auto_sync import _adaptive_pause
from blob_store import BlobStateStore, blob_configured
from completeness import audit_garmin_raw, compare_with_remote, compute_completeness
from garmin_personal_mcp.config import get_data_dir, load_dotenv, write_json
from garmin_personal_mcp.garmin_client import (
    HEALTH_RANGE_ENDPOINTS,
    get_garmin_client,
    retry,
    tool_garmin_sync_health,
)
from garmin_personal_mcp.strava_client import StravaClient, StravaRateLimitError
from generate_dashboard import build_dashboard_payload
from starred_prefs import save_starred_prefs

load_dotenv()
if blob_configured():
    os.environ["FITNESS_DATA_DIR"] = "/tmp/gs-data"

_COOKIE_NAME = "gs_session"
_SESSION_TTL_SEC = 30 * 86400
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
_WARM_TTL_SEC = 20.0
_LOCAL_META: dict[str, Any] = {}
_LOCAL_PAYLOAD_CACHE: dict[str, Any] = {"data": None}
_ALLOWED_PAGES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/sport.html": "sport.html",
    "/health.html": "health.html",
    "/sync.html": "sync.html",
}

app = FastAPI(title="Garmin × Strava Dashboard Cloud", docs_url=None, redoc_url=None)
app.add_middleware(GZipMiddleware, minimum_size=1024)


def _get_store() -> BlobStateStore:
    return BlobStateStore()


def _cloud_data_dir() -> Path:
    if blob_configured():
        return Path("/tmp/gs-data")
    return get_data_dir()


def _get_passcode() -> str:
    return os.environ.get("DASHBOARD_PASSCODE", "").strip()


def _is_passcode_configured() -> bool:
    return bool(_get_passcode())


def _signing_key(passcode: str) -> bytes:
    seed = f"gs-cookie-v1:{passcode}:{os.environ.get('CRON_SECRET', '')}:{os.environ.get('VERCEL_PROJECT_ID', '')}"
    return hashlib.sha256(seed.encode("utf-8")).digest()


def _issue_session_cookie(passcode: str, ttl_sec: int = _SESSION_TTL_SEC) -> str:
    exp_ts = int(time.time()) + ttl_sec
    sig = hmac.new(_signing_key(passcode), str(exp_ts).encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{exp_ts}.{sig}"


def _verify_session_cookie(cookie_val: str | None) -> bool:
    passcode = _get_passcode()
    if not passcode or not cookie_val or "." not in cookie_val:
        return False
    exp_str, sig_hex = cookie_val.split(".", 1)
    if not exp_str.isdigit():
        return False
    exp_ts = int(exp_str)
    if exp_ts <= int(time.time()):
        return False
    expected = hmac.new(_signing_key(passcode), exp_str.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig_hex, expected)


def _is_https(request: Request) -> bool:
    if request.url.scheme == "https":
        return True
    return request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower() == "https"


def _sanitize_next(raw_next: str | None) -> str:
    target = (raw_next or "").strip()
    if not target.startswith("/"):
        target = f"/{target}" if target else "/index.html"
    base = target.split("?", 1)[0]
    if base in _ALLOWED_PAGES:
        return target
    return "/index.html"


def _render_login_html(next_path: str, error: str = "", status_code: int = 200) -> HTMLResponse:
    safe_next = html.escape(_sanitize_next(next_path), quote=True)
    err_html = f'<div class="login-err">{html.escape(error)}</div>' if error else ""
    page = f"""<!DOCTYPE html>
<html lang="zh-Hant" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="運動健康">
<title>登入 － Garmin × Strava</title>
<link rel="icon" type="image/svg+xml" href="/icons/favicon.svg">
<link rel="manifest" href="/manifest.webmanifest">
<script>
try{{var t=localStorage.getItem("gs_theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t;}}catch(_){{}}
</script>
<link rel="stylesheet" href="/assets/styles.css">
<style>
.login-wrap{{min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;position:relative;z-index:2}}
.login-card{{width:100%;max-width:380px;padding:28px 24px;border-radius:28px;background:var(--glass-surface);border:1px solid var(--glass-border);box-shadow:var(--glass-shadow);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px)}}
.login-title{{margin:14px 0 6px;font-size:1.35rem;font-weight:800;letter-spacing:-0.02em}}
.login-sub{{margin:0 0 20px;font-size:0.85rem;color:var(--muted);line-height:1.5}}
.login-input{{width:100%;box-sizing:border-box;padding:12px 14px;border-radius:14px;border:1px solid var(--border-strong);background:var(--card-2);color:var(--text);font-size:1rem;outline:none;margin-bottom:14px}}
.login-input:focus{{border-color:var(--strava);box-shadow:0 0 0 3px rgba(252,82,0,0.16)}}
.login-btn{{width:100%;padding:12px 16px;border:0;border-radius:14px;background:var(--strava);color:#fff;font-size:0.95rem;font-weight:700;cursor:pointer}}
.login-err{{margin-bottom:14px;padding:10px 12px;border-radius:12px;background:rgba(244,63,94,0.14);color:var(--rose);font-size:0.84rem;font-weight:600}}
</style>
</head>
<body>
<div class="ambient-bg" aria-hidden="true"></div>
<main class="login-wrap">
  <section class="login-card">
    <div class="brand" style="display:flex;align-items:center;gap:10px">
      <div class="brand-avatar" aria-hidden="true"><span class="dot-strava"></span><span class="dot-garmin"></span></div>
      <span style="font-weight:800;font-size:0.95rem;color:var(--muted)">Garmin × Strava 個人儀錶板</span>
    </div>
    <h1 class="login-title">輸入存取密碼</h1>
    <p class="login-sub">為保護您的健康紀錄、GPS 軌跡與 API 金鑰，請先解鎖儀錶板（登入狀態會於裝置保留 30 天）。</p>
    {err_html}
    <form method="post" action="/login">
      <input type="hidden" name="next" value="{safe_next}">
      <input class="login-input" type="password" name="passcode" placeholder="輸入 DASHBOARD_PASSCODE" autocomplete="current-password" autofocus required>
      <button class="login-btn" type="submit">解鎖進入</button>
    </form>
  </section>
</main>
</body>
</html>"""
    return HTMLResponse(page, status_code=status_code)


def _auth_guard(request: Request, is_html: bool = False) -> Response | None:
    if not _is_passcode_configured():
        msg = "尚未設定 DASHBOARD_PASSCODE 環境變數，請至 Vercel Project Settings 新增後重新部署。"
        if is_html:
            return HTMLResponse(f"<h3>系統尚未就緒</h3><p>{msg}</p>", status_code=503)
        return JSONResponse({"ok": False, "error": msg}, status_code=503)

    if _verify_session_cookie(request.cookies.get(_COOKIE_NAME)):
        return None

    if is_html:
        target = request.url.path or "/index.html"
        if request.url.query:
            target = f"{target}?{request.url.query}"
        return RedirectResponse(f"/login?next={quote(target, safe='/')}", status_code=302)
    return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)


def _inject_live_runtime_fields(payload: dict[str, Any]) -> dict[str, Any]:
    out = dict(payload)
    out["google_maps_api_key"] = os.environ.get("GOOGLE_MAPS_API_KEY", "").strip()
    return out


def _read_cloud_meta(store: BlobStateStore) -> dict[str, Any]:
    if blob_configured():
        with _WARM_LOCK:
            now = time.monotonic()
            if _WARM_CACHE["meta"] is not None and (now - _WARM_CACHE["checked_at"]) < _WARM_TTL_SEC:
                return dict(_WARM_CACHE["meta"])
        meta = store.get_meta()
        with _WARM_LOCK:
            _WARM_CACHE["meta"] = meta
        return dict(meta)
    return dict(_LOCAL_META)


def _write_cloud_meta(store: BlobStateStore, meta: dict[str, Any]) -> None:
    if blob_configured():
        store.save_meta(meta)
        with _WARM_LOCK:
            _WARM_CACHE["meta"] = dict(meta)
            _WARM_CACHE["checked_at"] = time.monotonic()
    else:
        _LOCAL_META.clear()
        _LOCAL_META.update(meta)


def _build_data_js_entry(payload: dict[str, Any]) -> tuple[bytes, str]:
    import json

    raw = ("window.DASHBOARD_DATA = " + json.dumps(payload, ensure_ascii=False) + ";\n").encode("utf-8")
    etag = f'W/"{hashlib.sha256(raw).hexdigest()[:16]}"'
    return raw, etag


def _upgrade_payload_if_needed(data_dir: Path, store: BlobStateStore, cached: dict[str, Any]) -> tuple[dict[str, Any], str | None]:
    """Rebuild and persist Blob payload once when an older cached payload lacks location enrichment."""
    strava_part = cached.get("strava") or {}
    if strava_part.get("geo_enriched") == 2 or int(strava_part.get("total_activities") or 0) <= 0:
        return cached, None
    with _UPGRADE_LOCK:
        latest = store.get_payload() or cached
        latest_strava = latest.get("strava") or {}
        if latest_strava.get("geo_enriched") == 2:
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


def _load_or_init_payload(data_dir: Path, store: BlobStateStore) -> dict[str, Any]:
    if blob_configured():
        now = time.monotonic()
        with _WARM_LOCK:
            if _WARM_CACHE["payload"] is not None and (now - _WARM_CACHE["checked_at"]) < _WARM_TTL_SEC:
                return _WARM_CACHE["payload"]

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
            cached, upgraded_etag = _upgrade_payload_if_needed(data_dir, store, cached)
            if upgraded_etag is not None:
                remote_etag = upgraded_etag
            out = _inject_live_runtime_fields(cached)
            raw_js, js_etag = _build_data_js_entry(out)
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
        payload = _inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
        raw_js, js_etag = _build_data_js_entry(payload)
        with _WARM_LOCK:
            _WARM_CACHE.update({
                "etag": None,
                "payload": payload,
                "data_js_bytes": raw_js,
                "data_js_etag": js_etag,
                "checked_at": time.monotonic(),
            })
        return payload

    if _LOCAL_PAYLOAD_CACHE["data"] is None:
        _LOCAL_PAYLOAD_CACHE["data"] = build_dashboard_payload(data_dir=data_dir)
    return _inject_live_runtime_fields(_LOCAL_PAYLOAD_CACHE["data"])


def _persist_all(data_dir: Path, store: BlobStateStore, payload: dict[str, Any], meta: dict[str, Any]) -> None:
    if blob_configured():
        store.save_archive(data_dir)
        store.save_payload(payload)
        store.save_meta(meta)
        live_payload = _inject_live_runtime_fields(payload)
        raw_js, js_etag = _build_data_js_entry(live_payload)
        remote_etag = store._head_etag("garmin-strava/payload.json.gz")
        with _WARM_LOCK:
            _WARM_CACHE.update({
                "etag": remote_etag,
                "payload": live_payload,
                "data_js_bytes": raw_js,
                "data_js_etag": js_etag,
                "meta": dict(meta),
                "checked_at": time.monotonic(),
            })
    else:
        _LOCAL_PAYLOAD_CACHE["data"] = payload
        _LOCAL_META.clear()
        _LOCAL_META.update(meta)


def _repair_garmin_cloud(data_dir: Path, max_errors: int = 10) -> tuple[int, int]:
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


def _build_cloud_auto_sync(comp: dict[str, Any], meta: dict[str, Any]) -> dict[str, Any]:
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
            f"雲端自動排程接力中（尚缺 Strava {pending} 筆／Garmin {garmin_daily_missing} 天，Vercel 每 15 分鐘執行一次）"
            if state == "waiting_window"
            else ("雲端資料已同步至最新狀態" if state == "completed" else "待命中")
        ),
        "pending_details": pending,
        "garmin_partial": garmin_partial,
        "wait_seconds_remaining": 0,
        "logs": meta.get("logs", [])[-8:],
    }


def _run_cloud_sync_step(reason: str = "manual") -> dict[str, Any]:
    """Execute one time-bounded Garmin + Strava sync batch and persist back to Private Blob."""
    data_dir = _cloud_data_dir()
    store = _get_store()

    with _SYNC_LOCK:
        if blob_configured():
            store.hydrate_data_dir(data_dir)
        meta = _read_cloud_meta(store)
        comp_before = compute_completeness(data_dir)
        history_seeded = bool(meta.get("garmin_history_seeded", False))
        garmin_days = 14 if history_seeded else 1460
        garmin_max_sec = 75 if history_seeded else 120

        def _sync_garmin_phase() -> dict[str, Any]:
            repaired, still_err = _repair_garmin_cloud(data_dir)
            recent = tool_garmin_sync_health({
                "days": garmin_days,
                "output_dir": str(data_dir),
                "daily_detail_budget": 35,
                "pause": 0.35,
                "max_seconds": garmin_max_sec,
            })
            return {
                "repaired_chunks": repaired,
                "still_error": still_err,
                "recent_sync": recent,
            }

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
                    force_refresh=new_acts > 0,
                    cache_ttl=900,
                    reserve_15m=10,
                    reserve_day=50,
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

        payload_existing = _load_or_init_payload(data_dir, store) if not any_changed else None
        needs_geo_backfill = (
            payload_existing is not None
            and (payload_existing.get("strava") or {}).get("geo_enriched") != 2
        )
        payload = (
            _inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
            if (payload_existing is None or needs_geo_backfill)
            else payload_existing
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
            "logs": (prev_logs + [log_entry])[-12:],
        }

        if any_changed or needs_geo_backfill or not blob_configured() or store.get_payload() is None:
            _persist_all(data_dir, store, payload, new_meta)
        else:
            _write_cloud_meta(store, new_meta)

        needs_more = pending_after > 0 or garmin_partial or daily_missing_after > 0 or strava_rate_hit or not bool(sc_after.get("full_history_synced", False))
        auto_sync = _build_cloud_auto_sync(comp_after, new_meta)
        msg = (
            f"雲端本批同步完成（Strava +{fetched_details} 筆、Garmin +{garmin_recent.get('daily_details_fetched', 0)} 天）；"
            f"尚有 {pending_after} 筆 Strava 與 {daily_missing_after} 天 Garmin，將由 Vercel 每 15 分鐘排程自動接力補齊。"
            if needs_more
            else f"雲端一鍵同步完成！Garmin 健康與 Strava 全部 {sc_after.get('cached_activities', 0)} 筆活動已達最新完整狀態。"
        )
        return {
            "ok": True,
            "mode": "scheduled" if needs_more else "done",
            "rebuilt": any_changed,
            "cloud_mode": True,
            "auto_sync": auto_sync,
            "payload": payload,
            "message": msg,
        }


@app.get("/login")
def login_page(request: Request, next: str = "/index.html"):
    if _verify_session_cookie(request.cookies.get(_COOKIE_NAME)):
        return RedirectResponse(_sanitize_next(next), status_code=303)
    if not _is_passcode_configured():
        return HTMLResponse(
            "<h3>尚未設定 DASHBOARD_PASSCODE</h3><p>請於 Vercel Project Settings → Environment Variables 新增 <code>DASHBOARD_PASSCODE</code>。</p>",
            status_code=503,
        )
    return _render_login_html(next)


@app.post("/login")
def login_submit(request: Request, passcode: str = Form(""), next: str = Form("/index.html")):
    expected = _get_passcode()
    if not expected:
        return HTMLResponse("尚未設定 DASHBOARD_PASSCODE。", status_code=503)
    if not hmac.compare_digest(passcode.strip(), expected):
        return _render_login_html(next, error="密碼錯誤，請再試一次。", status_code=401)
    resp = RedirectResponse(_sanitize_next(next), status_code=303)
    resp.set_cookie(
        key=_COOKIE_NAME,
        value=_issue_session_cookie(expected),
        max_age=_SESSION_TTL_SEC,
        httponly=True,
        samesite="lax",
        secure=_is_https(request),
        path="/",
    )
    return resp


@app.post("/api/logout")
def logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(_COOKIE_NAME, path="/")
    return resp


@app.get("/manifest.webmanifest")
def manifest_file():
    manifest = _DASH_DIR / "manifest.webmanifest"
    if not manifest.is_file():
        return JSONResponse({"error": "Not found"}, status_code=404)
    return FileResponse(manifest, media_type="application/manifest+json")


@app.get("/assets/styles.css")
def styles_css(request: Request):
    css_file = _DASH_DIR / "assets" / "styles.css"
    cc = "public, max-age=86400" if request.query_params.get("v") else "public, no-cache"
    return FileResponse(css_file, media_type="text/css; charset=utf-8", headers={"Cache-Control": cc})


@app.get("/icons/{icon_name}")
def icon_asset(icon_name: str):
    icons_dir = (_DASH_DIR / "icons").resolve()
    target = (icons_dir / icon_name).resolve()
    if not target.is_relative_to(icons_dir) or not target.is_file():
        return JSONResponse({"error": "Not found"}, status_code=404)
    media_type = "image/svg+xml" if target.suffix == ".svg" else "image/png"
    return FileResponse(target, media_type=media_type, headers={"Cache-Control": "public, max-age=86400"})


@app.get("/assets/app.js")
def app_js(request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    cc = "private, max-age=86400" if request.query_params.get("v") else "private, no-cache"
    return FileResponse(_DASH_DIR / "assets" / "app.js", media_type="application/javascript; charset=utf-8", headers={"Cache-Control": cc})


@app.get("/assets/js/{js_name}")
def module_js(js_name: str, request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    js_dir = (_DASH_DIR / "assets" / "js").resolve()
    target = (js_dir / js_name).resolve()
    if not target.is_relative_to(js_dir) or target.suffix != ".js" or not target.is_file():
        return JSONResponse({"error": "Not found"}, status_code=404)
    cc = "private, max-age=86400" if request.query_params.get("v") else "private, no-cache"
    return FileResponse(target, media_type="application/javascript; charset=utf-8", headers={"Cache-Control": cc})


@app.get("/assets/data.js")
def dynamic_data_js(request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    store = _get_store()
    data_dir = _cloud_data_dir()
    payload = _load_or_init_payload(data_dir, store)
    with _WARM_LOCK:
        cached_bytes = _WARM_CACHE.get("data_js_bytes") if blob_configured() else None
        cached_etag = _WARM_CACHE.get("data_js_etag") if blob_configured() else None
    if cached_bytes is not None and cached_etag is not None:
        raw_js, etag = cached_bytes, cached_etag
    else:
        raw_js, etag = _build_data_js_entry(payload)
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "private, no-cache"})
    return Response(
        content=raw_js,
        media_type="application/javascript; charset=utf-8",
        headers={"ETag": etag, "Cache-Control": "private, no-cache"},
    )


@app.get("/api/status")
def api_status(request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    store = _get_store()
    data_dir = _cloud_data_dir()
    payload = _load_or_init_payload(data_dir, store)
    meta = _read_cloud_meta(store)
    comp = payload.get("completeness") or {}
    return JSONResponse({
        "ok": True,
        "server_mode": True,
        "cloud_mode": True,
        "completeness": comp,
        "auto_sync": _build_cloud_auto_sync(comp, meta),
    })


@app.get("/api/payload")
def api_payload(request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    store = _get_store()
    data_dir = _cloud_data_dir()
    payload = _load_or_init_payload(data_dir, store)
    return JSONResponse({"ok": True, "payload": payload})


@app.post("/api/starred-prefs")
async def api_starred_prefs(request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    body = await request.json()
    raw_prefs = body.get("prefs") if isinstance(body, dict) and "prefs" in body else body
    data_dir = _cloud_data_dir()
    store = _get_store()
    with _SYNC_LOCK:
        if blob_configured():
            store.hydrate_data_dir(data_dir)
        saved = save_starred_prefs(data_dir, raw_prefs)
        payload = _inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
        meta = _read_cloud_meta(store)
        _persist_all(data_dir, store, payload, meta)
    return JSONResponse({
        "ok": True,
        "prefs": saved,
        "payload": payload,
        "message": "已儲存星號路段管理設定至雲端。",
    })


@app.post("/api/compare_remote")
def api_compare_remote(request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    data_dir = _cloud_data_dir()
    store = _get_store()
    with _SYNC_LOCK:
        if blob_configured():
            store.hydrate_data_dir(data_dir)
        remote = compare_with_remote(data_dir)
        comp = compute_completeness(data_dir)
    return JSONResponse({
        "ok": True,
        "remote": remote,
        "completeness": comp,
        "message": "已完成 Garmin 與 Strava 遠端即時比對。",
    })


@app.post("/api/sync/smart")
def api_sync_smart(request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    try:
        return JSONResponse(_run_cloud_sync_step(reason="manual"))
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)


@app.post("/api/auto_sync/stop")
def api_auto_sync_stop(request: Request):
    if denied := _auth_guard(request, is_html=False):
        return denied
    return JSONResponse({
        "ok": True,
        "cloud_mode": True,
        "message": "雲端模式由 Vercel 每 15 分鐘排程接力，無需手動停止背景執行緒。",
    })


@app.get("/api/cron/sync")
def api_cron_sync(request: Request):
    cron_secret = os.environ.get("CRON_SECRET", "").strip()
    if not cron_secret:
        return JSONResponse({"ok": False, "error": "CRON_SECRET not configured"}, status_code=503)
    auth = request.headers.get("authorization", "")
    if not auth.startswith("Bearer ") or not hmac.compare_digest(auth[7:].strip(), cron_secret):
        return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
    try:
        res = _run_cloud_sync_step(reason="schedule")
        return JSONResponse({"ok": True, "mode": res["mode"], "message": res["message"]})
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)


@app.get("/")
@app.get("/{page_name}")
def dashboard_page(request: Request, page_name: str = "index.html"):
    route_key = "/" if not page_name else f"/{page_name}"
    filename = _ALLOWED_PAGES.get(route_key)
    if filename is None:
        return HTMLResponse("Not Found", status_code=404)
    if denied := _auth_guard(request, is_html=True):
        return denied
    return FileResponse(_DASH_DIR / filename, media_type="text/html; charset=utf-8", headers={"Cache-Control": "private, no-cache"})
