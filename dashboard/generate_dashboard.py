#!/usr/bin/env python3
"""Garmin + Strava 多頁靜態儀錶板 HTML、合併樣式束與 assets/data.js 產生器。"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
from datetime import date, datetime
from pathlib import Path
from typing import Any

_DASH_DIR = Path(__file__).resolve().parent
_SRC_DIR = _DASH_DIR.parent / "src"
for _p in (str(_DASH_DIR), str(_SRC_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from agg_garmin import aggregate_garmin
from agg_strava import aggregate_strava
from completeness import compute_completeness
from garmin_personal_mcp.config import get_data_dir, load_dotenv

PAGES: list[tuple[str, str, str, str, str]] = [
    ("index.html", "calendar", "訓練日曆", "page-calendar", "Garmin 健康指標與 Strava 運動紀錄整合於同一張日曆"),
    ("sport.html", "sport", "運動統計", "page-sport", "追蹤運動里程碑、訓練趨勢、活動清單與星號路段表現"),
    ("health.html", "health", "健康趨勢", "page-health", "掌握睡眠品質、恢復壓力指標、EPOC 負荷與身體組成"),
    ("sync.html", "sync", "資料完整度", "page-sync", "檢視 Garmin 與 Strava 本機快取覆蓋狀態並執行智慧同步"),
]

PAGE_SUBTABS: dict[str, list[tuple[str, str, str | None]]] = {
    "sport": [
        ("sp-overview", "總覽與趨勢", "trending-up"),
        ("sp-history", "歷史活動清單", "list"),
        ("sp-records", "運動統計與最佳", "trophy"),
        ("sp-starred", "星號路段", "star"),
    ],
    "health": [
        ("hl-sleep", "睡眠分析", "moon"),
        ("hl-recovery", "恢復與壓力", "heart-pulse"),
        ("hl-body", "步數與身體組成", "footprints"),
    ],
}

PAGE_TEMPLATE = """<!DOCTYPE html>
<html lang="zh-Hant" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-visual">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="運動健康">
<title>{page_title} － Garmin 健康 ＋ Strava 運動</title>
<link rel="icon" type="image/svg+xml" href="icons/favicon.svg">
<link rel="apple-touch-icon" href="icons/favicon.svg">
<link rel="manifest" href="manifest.webmanifest">
<script>
try{{var t=localStorage.getItem("gs_theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t;}}catch(_){{}}
</script>
<link rel="stylesheet" href="assets/styles.css?v={asset_v}">{extra_head}
</head>
<body data-page="{page_key}">
<div class="ambient-bg" aria-hidden="true"></div>
<div class="app-shell" id="app-shell" tabindex="-1">
  <div class="wrap">
    <header class="header">
      <div class="header-inner">
        <div class="brand">
          <div class="brand-avatar" aria-hidden="true"><span class="dot-strava"></span><span class="dot-garmin"></span></div>
          <h1>Garmin × Strava</h1>
        </div>
        <div class="header-status">
          <span class="status-orb" aria-hidden="true"></span>
          <div class="meta-line" id="meta-line"></div>
        </div>
        <div class="header-controls">
          <button class="nav-pill hdr-search-btn" id="hdr-search-btn" type="button" title="搜尋歷史活動" aria-label="搜尋歷史活動" aria-expanded="false"><img src="icons/search.svg" alt="" class="ico"></button>
          <button class="nav-pill nav-sync-btn" id="hdr-sync-btn" type="button"><img src="icons/refresh-cw.svg" alt="" class="ico"><span>同步</span></button>
          <button class="icon-btn" id="theme-toggle" type="button" title="切換深色／淺色主題" aria-label="切換主題"><img src="icons/moon.svg" alt="" class="ico"></button>
          <button class="icon-btn" id="hdr-settings-btn" type="button" title="個人設定" aria-label="個人設定"><img src="icons/sliders.svg" alt="" class="ico"></button>
        </div>
      </div>
    </header>

    <div class="spatial-frame">
      <aside class="side-rail" aria-label="側邊主導覽">
        <a class="rail-item{active_calendar}" data-nav="calendar" href="index.html" aria-label="訓練日曆"><img src="icons/calendar.svg" alt="" class="ico"><span class="rail-tip">訓練日曆</span></a>
        <a class="rail-item{active_sport}" data-nav="sport" href="sport.html" aria-label="運動統計"><img src="icons/bike.svg" alt="" class="ico"><span class="rail-tip">運動統計</span></a>
        <a class="rail-item{active_health}" data-nav="health" href="health.html" aria-label="健康趨勢"><img src="icons/heart-pulse.svg" alt="" class="ico"><span class="rail-tip">健康趨勢</span></a>
        <a class="rail-item{active_sync}" data-nav="sync" href="sync.html" aria-label="資料完整度"><img src="icons/database.svg" alt="" class="ico"><span class="rail-tip">資料完整度</span></a>
      </aside>

      <div class="glass-stage">
        <div class="page-head">
          <div class="page-head-copy">
            <h2 class="page-title">{page_title}</h2>
            <p class="page-subtitle">{page_subtitle}</p>
          </div>
          <div class="subtabs page-subtabs" id="bottom-subtabs" role="tablist" aria-label="子分頁">{subtabs_html}</div>
        </div>

        <main id="{root_id}"></main>
      </div>
    </div>
  </div>
</div>

<nav class="bottom-nav" aria-label="主要分頁">
  <div class="bottom-dock">
    <div class="bottom-nav-inner">
      <a class="bottom-nav-item{active_calendar}" data-nav="calendar" href="index.html"><img src="icons/calendar.svg" alt="" class="ico"><span>訓練日曆</span></a>
      <a class="bottom-nav-item{active_sport}" data-nav="sport" href="sport.html"><img src="icons/bike.svg" alt="" class="ico"><span>運動統計</span></a>
      <a class="bottom-nav-item{active_health}" data-nav="health" href="health.html"><img src="icons/heart-pulse.svg" alt="" class="ico"><span>健康趨勢</span></a>
      <a class="bottom-nav-item{active_sync}" data-nav="sync" href="sync.html"><img src="icons/database.svg" alt="" class="ico"><span>資料完整度</span></a>
    </div>
  </div>
</nav>
<script>
try{{var _p=document.body.dataset.page,_s=sessionStorage.getItem("gs_subtab_"+_p);if(_s){{var _b=document.querySelectorAll("#bottom-subtabs .subtab-btn");if(Array.prototype.some.call(_b,function(x){{return x.dataset.sub===_s;}}))_b.forEach(function(x){{x.classList.toggle("active",x.dataset.sub===_s);}});}}}}catch(_){{}}
</script>

<script src="assets/data.js"></script>{extra_scripts}
<script src="assets/app.js?v={asset_v}"></script>
</body>
</html>
"""

PAGE_SCRIPTS: dict[str, list[str]] = {
    "calendar": [
        "assets/js/core.js",
        "assets/js/swipe.js",
        "assets/js/sync.js",
        "assets/js/settings-modal.js",
        "assets/js/starred-geo.js",
        "assets/js/cal-modal.js",
        "assets/js/page-calendar.js",
    ],
    "sport": [
        "assets/js/core.js",
        "assets/js/charts.js",
        "assets/js/swipe.js",
        "assets/js/sync.js",
        "assets/js/settings-modal.js",
        "assets/js/starred-prefs.js",
        "assets/js/starred-geo.js",
        "assets/js/starred-elev.js",
        "assets/js/starred-map.js",
        "assets/js/starred-modal.js",
        "assets/js/starred-table.js",
        "assets/js/starred-detail-modal.js",
        "assets/js/starred-ui.js",
        "assets/js/cal-modal.js",
        "assets/js/sport-overview-data.js",
        "assets/js/sport-overview.js",
        "assets/js/sport-milestones.js",
        "assets/js/page-sport.js",
    ],
    "health": [
        "assets/js/core.js",
        "assets/js/charts.js",
        "assets/js/swipe.js",
        "assets/js/sync.js",
        "assets/js/settings-modal.js",
        "assets/js/health-body.js",
        "assets/js/page-health.js",
    ],
    "sync": [
        "assets/js/core.js",
        "assets/js/sync.js",
        "assets/js/settings-modal.js",
    ],
}


def build_dashboard_payload(data_dir: Path | None = None) -> dict[str, Any]:
    """Assemble the complete pre-aggregated dashboard JSON payload."""
    load_dotenv()
    root_data = data_dir or get_data_dir()
    today = date.today()
    return {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "google_maps_api_key": os.environ.get("GOOGLE_MAPS_API_KEY", "").strip(),
        "strava": aggregate_strava(root_data, today),
        "garmin": aggregate_garmin(root_data, today),
        "completeness": compute_completeness(root_data, today),
    }


def _build_styles_css(out_dir: Path) -> None:
    """Assemble dashboard/assets/styles.css from ordered modules under assets/css/."""
    css_dir = out_dir / "assets" / "css"
    if not css_dir.is_dir():
        return
    parts = sorted(css_dir.glob("*.css"))
    if not parts:
        return
    banner = "/* 由 dashboard/assets/css/*.css 自動合併產出 — 請編輯 assets/css/ 下的模組原始檔 */\n\n"
    bundled = banner + "\n".join(p.read_text(encoding="utf-8").rstrip() for p in parts) + "\n"
    (out_dir / "assets" / "styles.css").write_text(bundled, encoding="utf-8")


def _compute_asset_version(out_dir: Path) -> str:
    """Return a deterministic short content hash for CSS and modular JS assets."""
    h = hashlib.sha256()
    assets_dir = out_dir / "assets"
    candidates: list[Path] = [assets_dir / "styles.css", assets_dir / "app.js"]
    css_dir = assets_dir / "css"
    if css_dir.is_dir():
        candidates.extend(sorted(css_dir.glob("*.css")))
    js_dir = assets_dir / "js"
    if js_dir.is_dir():
        candidates.extend(sorted(js_dir.glob("*.js")))
    for p in candidates:
        if p.is_file():
            h.update(p.name.encode("utf-8"))
            h.update(p.read_bytes())
    return h.hexdigest()[:8]


def _sync_static_assets(out_dir: Path) -> None:
    if out_dir.resolve() == _DASH_DIR.resolve():
        return
    for sub in ("assets", "icons"):
        src_sub = _DASH_DIR / sub
        dst_sub = out_dir / sub
        if src_sub.is_dir():
            for f in src_sub.rglob("*"):
                if not f.is_file():
                    continue
                rel = f.relative_to(src_sub)
                if sub == "assets" and rel.as_posix() == "data.js":
                    continue
                dst_file = dst_sub / rel
                dst_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(f, dst_file)
    manifest_src = _DASH_DIR / "manifest.webmanifest"
    if manifest_src.is_file():
        shutil.copy2(manifest_src, out_dir / "manifest.webmanifest")


def generate_dashboard_bundle(
    output_path: Path | None = None,
    data_dir: Path | None = None,
) -> tuple[Path, dict[str, Any]]:
    """Write assets/data.js and all multi-page HTML files, returning ``(index_path, payload)``."""
    target = output_path or (_DASH_DIR / "index.html")
    out_dir = target.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    _sync_static_assets(out_dir)
    _build_styles_css(out_dir)

    payload = build_dashboard_payload(data_dir=data_dir)
    data_js = out_dir / "assets" / "data.js"
    data_js.parent.mkdir(parents=True, exist_ok=True)
    data_js.write_text(
        "window.DASHBOARD_DATA = " + json.dumps(payload, ensure_ascii=False) + ";\n",
        encoding="utf-8",
    )

    asset_v = _compute_asset_version(out_dir)

    for filename, page_key, title, root_id, subtitle in PAGES:
        subtabs = PAGE_SUBTABS.get(page_key, [])
        subtab_parts: list[str] = []
        for i, (sid, slabel, sicon) in enumerate(subtabs):
            act_cls = " active" if i == 0 else ""
            ico_cls = " subtab-icon" if sicon else ""
            inner = f'<img src="icons/{sicon}.svg" alt="" class="ico">' if sicon else slabel
            subtab_parts.append(
                f'<button type="button" class="subtab-btn{ico_cls}{act_cls}" data-sub="{sid}" '
                f'title="{slabel}" aria-label="{slabel}" aria-selected="{"true" if i == 0 else "false"}">{inner}</button>'
            )
        subtabs_html = "".join(subtab_parts)
        script_tags = [f'<script src="{src}?v={asset_v}"></script>' for src in PAGE_SCRIPTS.get(page_key, [])]
        extra_scripts = ("\n" + "\n".join(script_tags)) if script_tags else ""
        page_path = out_dir / filename
        page_path.write_text(
            PAGE_TEMPLATE.format(
                page_title=title,
                page_subtitle=subtitle,
                page_key=page_key,
                root_id=root_id,
                subtabs_html=subtabs_html,
                extra_head="",
                extra_scripts=extra_scripts,
                asset_v=asset_v,
                active_calendar=" active" if page_key == "calendar" else "",
                active_sport=" active" if page_key == "sport" else "",
                active_health=" active" if page_key == "health" else "",
                active_sync=" active" if page_key == "sync" else "",
            ),
            encoding="utf-8",
        )
    return target, payload


def generate_dashboard(output_path: Path | None = None, data_dir: Path | None = None) -> Path:
    """Write assets/data.js and all multi-page HTML files into the dashboard directory."""
    target, _ = generate_dashboard_bundle(output_path=output_path, data_dir=data_dir)
    return target


if __name__ == "__main__":
    out = generate_dashboard()
    print(f"Multi-page dashboard generated in {out.parent} (data.js: {(out.parent / 'assets' / 'data.js').stat().st_size} bytes)")
