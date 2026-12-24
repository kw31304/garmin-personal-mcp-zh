"""Vercel 雲端儀錶板密碼 Cookie 驗證與登入頁面渲染工具。"""
from __future__ import annotations

import hashlib
import hmac
import html
import os
import time
from urllib.parse import quote

from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

COOKIE_NAME = "gs_session"
SESSION_TTL_SEC = 30 * 86400
ALLOWED_PAGES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/sport.html": "sport.html",
    "/health.html": "health.html",
    "/sync.html": "sync.html",
}


def get_passcode() -> str:
    return os.environ.get("DASHBOARD_PASSCODE", "").strip()


def is_passcode_configured() -> bool:
    return bool(get_passcode())


def _signing_key(passcode: str) -> bytes:
    seed = f"gs-cookie-v1:{passcode}:{os.environ.get('CRON_SECRET', '')}:{os.environ.get('VERCEL_PROJECT_ID', '')}"
    return hashlib.sha256(seed.encode("utf-8")).digest()


def issue_session_cookie(passcode: str, ttl_sec: int = SESSION_TTL_SEC) -> str:
    exp_ts = int(time.time()) + ttl_sec
    sig = hmac.new(_signing_key(passcode), str(exp_ts).encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{exp_ts}.{sig}"


def verify_session_cookie(cookie_val: str | None) -> bool:
    passcode = get_passcode()
    if not passcode or not cookie_val or "." not in cookie_val:
        return False
    exp_str, sig_hex = cookie_val.split(".", 1)
    if not exp_str.isdigit():
        return False
    if int(exp_str) <= int(time.time()):
        return False
    expected = hmac.new(_signing_key(passcode), exp_str.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig_hex, expected)


def is_https(request: Request) -> bool:
    if request.url.scheme == "https":
        return True
    return request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower() == "https"


def sanitize_next(raw_next: str | None) -> str:
    target = (raw_next or "").strip()
    if not target.startswith("/"):
        target = f"/{target}" if target else "/index.html"
    base = target.split("?", 1)[0]
    return target if base in ALLOWED_PAGES else "/index.html"


def render_login_html(next_path: str, error: str = "", status_code: int = 200) -> HTMLResponse:
    safe_next = html.escape(sanitize_next(next_path), quote=True)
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


def auth_guard(request: Request, is_html: bool = False) -> Response | None:
    if not is_passcode_configured():
        msg = "尚未設定 DASHBOARD_PASSCODE 環境變數，請至 Vercel Project Settings 新增後重新部署。"
        if is_html:
            return HTMLResponse(f"<h3>系統尚未就緒</h3><p>{msg}</p>", status_code=503)
        return JSONResponse({"ok": False, "error": msg}, status_code=503)

    if verify_session_cookie(request.cookies.get(COOKIE_NAME)):
        return None

    if is_html:
        target = request.url.path or "/index.html"
        if request.url.query:
            target = f"{target}?{request.url.query}"
        return RedirectResponse(f"/login?next={quote(target, safe='/')}", status_code=302)
    return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
