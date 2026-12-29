"""Vercel FastAPI 雲端進入點：密碼 Cookie 驗證、Private Blob 儲存與排程同步。"""
from __future__ import annotations

import hmac
import os
import sys
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Form, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response

_ROOT_DIR = Path(__file__).resolve().parent
_DASH_DIR = _ROOT_DIR / "dashboard"
_SRC_DIR = _ROOT_DIR / "src"
for _p in (str(_DASH_DIR), str(_SRC_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from blob_store import BlobStateStore, blob_configured, is_blob_quota_error
from github_store import github_storage_configured
from cloud_auth import (
    ALLOWED_PAGES,
    COOKIE_NAME,
    SESSION_TTL_SEC,
    auth_guard,
    get_passcode,
    is_https,
    is_passcode_configured,
    issue_session_cookie,
    render_login_html,
    sanitize_next,
    verify_session_cookie,
)
from cloud_sync import (
    _LOCAL_META,
    _LOCAL_PAYLOAD_CACHE,
    _SYNC_LOCK,
    _WARM_CACHE,
    _WARM_LOCK,
    build_cloud_auto_sync,
    build_data_js_entry,
    cloud_data_dir,
    get_store,
    inject_live_runtime_fields,
    load_or_init_payload,
    persist_all,
    read_cloud_meta,
    run_cloud_sync_step,
)
from completeness import compare_with_remote, compute_completeness
from garmin_personal_mcp.config import load_dotenv
from generate_dashboard import build_dashboard_payload
from omron_body import merge_omron_records, parse_omron_csv, save_target_weight
from sport_goals import load_sport_goals, save_sport_goals
from starred_prefs import save_starred_prefs

load_dotenv()
if blob_configured() or github_storage_configured():
    os.environ["FITNESS_DATA_DIR"] = "/tmp/gs-data"

app = FastAPI(title="Garmin × Strava Dashboard Cloud", docs_url=None, redoc_url=None)
app.add_middleware(GZipMiddleware, minimum_size=1024)


def _is_cloud_storage_configured() -> bool:
    return bool(github_storage_configured() or blob_configured())


def _load_or_init_payload(data_dir: Path, store: Any) -> dict[str, Any]:
    return load_or_init_payload(data_dir, store, is_blob_fn=_is_cloud_storage_configured)


def _run_cloud_sync_step(reason: str = "manual") -> dict[str, Any]:
    return run_cloud_sync_step(reason=reason, is_blob_fn=_is_cloud_storage_configured)


@app.get("/login")
def login_page(request: Request, next: str = "/index.html"):
    if verify_session_cookie(request.cookies.get(COOKIE_NAME)):
        return RedirectResponse(sanitize_next(next), status_code=303)
    if not is_passcode_configured():
        return HTMLResponse(
            "<h3>尚未設定 DASHBOARD_PASSCODE</h3><p>請於 Vercel Project Settings → Environment Variables 新增 <code>DASHBOARD_PASSCODE</code>。</p>",
            status_code=503,
        )
    return render_login_html(next)


@app.post("/login")
def login_submit(request: Request, passcode: str = Form(""), next: str = Form("/index.html")):
    expected = get_passcode()
    if not expected:
        return HTMLResponse("尚未設定 DASHBOARD_PASSCODE。", status_code=503)
    if not hmac.compare_digest(passcode.strip(), expected):
        return render_login_html(next, error="密碼錯誤，請再試一次。", status_code=401)
    resp = RedirectResponse(sanitize_next(next), status_code=303)
    resp.set_cookie(
        key=COOKIE_NAME,
        value=issue_session_cookie(expected),
        max_age=SESSION_TTL_SEC,
        httponly=True,
        samesite="lax",
        secure=is_https(request),
        path="/",
    )
    return resp


@app.post("/api/logout")
def logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(COOKIE_NAME, path="/")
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
    if denied := auth_guard(request, is_html=False):
        return denied
    cc = "private, max-age=86400" if request.query_params.get("v") else "private, no-cache"
    return FileResponse(_DASH_DIR / "assets" / "app.js", media_type="application/javascript; charset=utf-8", headers={"Cache-Control": cc})


@app.get("/assets/js/{js_name}")
def module_js(js_name: str, request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    js_dir = (_DASH_DIR / "assets" / "js").resolve()
    target = (js_dir / js_name).resolve()
    if not target.is_relative_to(js_dir) or target.suffix != ".js" or not target.is_file():
        return JSONResponse({"error": "Not found"}, status_code=404)
    cc = "private, max-age=86400" if request.query_params.get("v") else "private, no-cache"
    return FileResponse(target, media_type="application/javascript; charset=utf-8", headers={"Cache-Control": cc})


@app.get("/assets/data.js")
def dynamic_data_js(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    store = get_store()
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    payload = _load_or_init_payload(data_dir, store)
    with _WARM_LOCK:
        cached_bytes = _WARM_CACHE.get("data_js_bytes") if _is_cloud_storage_configured() else None
        cached_etag = _WARM_CACHE.get("data_js_etag") if _is_cloud_storage_configured() else None
    if cached_bytes is not None and cached_etag is not None:
        raw_js, etag = cached_bytes, cached_etag
    else:
        raw_js, etag = build_data_js_entry(payload)
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "private, no-cache"})
    return Response(
        content=raw_js,
        media_type="application/javascript; charset=utf-8",
        headers={"ETag": etag, "Cache-Control": "private, no-cache"},
    )


@app.get("/api/status")
def api_status(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    store = get_store()
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    payload = _load_or_init_payload(data_dir, store)
    meta = read_cloud_meta(store, _is_cloud_storage_configured)
    comp = payload.get("completeness") or {}
    cloud_error = payload.get("cloud_error") or meta.get("cloud_error") or ""
    auto_sync = build_cloud_auto_sync(comp, meta)
    if cloud_error:
        auto_sync["state"] = "error"
        auto_sync["phase"] = cloud_error
    return JSONResponse({
        "ok": True,
        "server_mode": True,
        "cloud_mode": True,
        "cloud_error": cloud_error or None,
        "completeness": comp,
        "auto_sync": auto_sync,
    })


@app.get("/api/payload")
def api_payload(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    store = get_store()
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    payload = _load_or_init_payload(data_dir, store)
    return JSONResponse({"ok": True, "payload": payload})


@app.post("/api/starred-prefs")
async def api_starred_prefs(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    body = await request.json()
    raw_prefs = body.get("prefs") if isinstance(body, dict) and "prefs" in body else body
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    store = get_store()
    with _SYNC_LOCK:
        try:
            if _is_cloud_storage_configured():
                store.hydrate_data_dir(data_dir)
            saved = save_starred_prefs(data_dir, raw_prefs)
            payload = inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
            meta = read_cloud_meta(store, _is_cloud_storage_configured)
            persist_all(data_dir, store, payload, meta, _is_cloud_storage_configured)
        except Exception as exc:
            if is_blob_quota_error(exc):
                return JSONResponse({"ok": False, "error": str(exc), "cloud_error": str(exc)}, status_code=503)
            raise
    return JSONResponse({
        "ok": True,
        "prefs": saved,
        "payload": payload,
        "message": "已儲存星號路段管理設定至雲端。",
    })


@app.post("/api/body/import-omron")
async def api_import_omron(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    body = await request.json()
    csv_text = body.get("csv_text", "") if isinstance(body, dict) else ""
    parsed = parse_omron_csv(str(csv_text))
    if not parsed:
        return JSONResponse({"ok": False, "error": "CSV 中找不到有效的歐姆龍體組成紀錄，請確認欄位格式。"}, status_code=400)
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    store = get_store()
    with _SYNC_LOCK:
        try:
            if _is_cloud_storage_configured():
                store.hydrate_data_dir(data_dir)
            merged = merge_omron_records(data_dir, parsed)
            payload = inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
            meta = read_cloud_meta(store, _is_cloud_storage_configured)
            persist_all(data_dir, store, payload, meta, _is_cloud_storage_configured)
        except Exception as exc:
            if is_blob_quota_error(exc):
                return JSONResponse({"ok": False, "error": str(exc), "cloud_error": str(exc)}, status_code=503)
            raise
    return JSONResponse({
        "ok": True,
        "added": merged["added"],
        "updated": merged["updated"],
        "total": merged["total"],
        "payload": payload,
        "message": f"歐姆龍體組成匯入完成：新增 {merged['added']} 筆、更新 {merged['updated']} 筆（總計 {merged['total']} 筆）。",
    })


@app.post("/api/body/target-weight")
async def api_body_target_weight(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    body = await request.json()
    raw_tw = body.get("target_weight_kg") if isinstance(body, dict) else None
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    store = get_store()
    with _SYNC_LOCK:
        try:
            if _is_cloud_storage_configured():
                store.hydrate_data_dir(data_dir)
            saved = save_target_weight(data_dir, raw_tw)
            payload = inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
            meta = read_cloud_meta(store, _is_cloud_storage_configured)
            persist_all(data_dir, store, payload, meta, _is_cloud_storage_configured)
        except Exception as exc:
            if is_blob_quota_error(exc):
                return JSONResponse({"ok": False, "error": str(exc), "cloud_error": str(exc)}, status_code=503)
            raise
    return JSONResponse({
        "ok": True,
        "target_weight_kg": saved,
        "payload": payload,
        "message": f"已設定目標體重 {saved} kg。" if saved is not None else "已清除目標體重設定。",
    })


@app.get("/api/sport-goals")
def api_get_sport_goals(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    store = get_store()
    with _SYNC_LOCK:
        try:
            if _is_cloud_storage_configured():
                store.hydrate_data_dir(data_dir)
        except Exception as exc:
            if is_blob_quota_error(exc):
                return JSONResponse({"ok": False, "error": str(exc), "cloud_error": str(exc)}, status_code=503)
            raise
        return JSONResponse({"ok": True, "goals": load_sport_goals(data_dir)})


@app.post("/api/sport-goals")
async def api_save_sport_goals(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    body = await request.json()
    raw_goals = body.get("goals") if isinstance(body, dict) and "goals" in body else body
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    store = get_store()
    with _SYNC_LOCK:
        try:
            if _is_cloud_storage_configured():
                store.hydrate_data_dir(data_dir)
            saved = save_sport_goals(data_dir, raw_goals)
            payload = inject_live_runtime_fields(build_dashboard_payload(data_dir=data_dir))
            meta = read_cloud_meta(store, _is_cloud_storage_configured)
            persist_all(data_dir, store, payload, meta, _is_cloud_storage_configured)
        except Exception as exc:
            if is_blob_quota_error(exc):
                return JSONResponse({"ok": False, "error": str(exc), "cloud_error": str(exc)}, status_code=503)
            raise
    return JSONResponse({
        "ok": True,
        "goals": saved,
        "payload": payload,
        "message": f"已儲存 {len(saved)} 項運動目標至雲端。" if saved else "已清除雲端運動目標設定。",
    })


@app.post("/api/compare_remote")
def api_compare_remote(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    data_dir = cloud_data_dir(_is_cloud_storage_configured)
    store = get_store()
    with _SYNC_LOCK:
        try:
            if _is_cloud_storage_configured():
                store.hydrate_data_dir(data_dir)
        except Exception as exc:
            if is_blob_quota_error(exc):
                return JSONResponse({"ok": False, "error": str(exc), "cloud_error": str(exc)}, status_code=503)
            raise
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
    if denied := auth_guard(request, is_html=False):
        return denied
    try:
        return JSONResponse(_run_cloud_sync_step(reason="manual"))
    except Exception as exc:
        if is_blob_quota_error(exc):
            return JSONResponse({"ok": False, "error": str(exc), "cloud_error": str(exc)}, status_code=503)
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)


@app.post("/api/auto_sync/stop")
def api_auto_sync_stop(request: Request):
    if denied := auth_guard(request, is_html=False):
        return denied
    return JSONResponse({
        "ok": True,
        "cloud_mode": True,
        "message": "雲端模式由 Vercel 每 2 小時排程接力，無需手動停止背景執行緒。",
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
        if is_blob_quota_error(exc):
            return JSONResponse({"ok": False, "error": str(exc), "cloud_error": str(exc)}, status_code=503)
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)


@app.get("/")
@app.get("/{page_name}")
def dashboard_page(request: Request, page_name: str = "index.html"):
    route_key = "/" if not page_name else f"/{page_name}"
    filename = ALLOWED_PAGES.get(route_key)
    if filename is None:
        return HTMLResponse("Not Found", status_code=404)
    if denied := auth_guard(request, is_html=True):
        return denied
    return FileResponse(_DASH_DIR / filename, media_type="text/html; charset=utf-8", headers={"Cache-Control": "private, no-cache"})
