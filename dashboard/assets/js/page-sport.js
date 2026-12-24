/* 分頁 2：運動統計（運動總覽、趨勢分析、歷史清單、個人最佳與星號路段） */
(() => {
  const GS = (window.GS = window.GS || {});
  const {
    DATA, ssGet, ssSet, esc, ico, sportColor, actLink, fitLink, bindSubtabs,
  } = GS.core;
  const { renderBarChart, renderDonutBreakdown, bindChartTips } = GS.charts;
  const { buildStageAnimMeta, finishStageTransition, bindHorizontalSwipe } = GS.swipe;

  const _NOW = new Date();
  const CUR_YEAR = String(_NOW.getFullYear());
  const CUR_MONTH = String(_NOW.getMonth() + 1).padStart(2, "0");
  const CUR_YM = `${CUR_YEAR}-${CUR_MONTH}`;
  let HIST_YM = CUR_YM;
  let HIST_QUERY = "";
  let HIST_PAGE = 1;
  let HIST_FILTERED = [];
  let HIST_OFFSET = 0;
  const HIST_PAGE_SIZE = 10;

  function loadHistoryState() {
    const params = typeof URLSearchParams === "function" ? new URLSearchParams(location.search || "") : null;
    if (params) {
      if (params.has("sub") && params.get("sub")) ssSet("gs_subtab_sport", params.get("sub"));
      if (params.has("q")) ssSet("gs_hist_q", params.get("q") || "");
      if (params.get("all") === "1") ssSet("gs_hist_ym", "");
    }
    const ssYm = ssGet("gs_hist_ym");
    const ssQ = ssGet("gs_hist_q");
    const ssP = ssGet("gs_hist_page");
    HIST_YM = ssYm !== null ? ssYm : CUR_YM;
    HIST_QUERY = ssQ !== null ? ssQ : "";
    HIST_PAGE = ssP ? Math.max(1, Number(ssP) || 1) : 1;
  }
  loadHistoryState();

  function saveHistoryState() {
    ssSet("gs_hist_ym", HIST_YM);
    ssSet("gs_hist_q", HIST_QUERY);
    ssSet("gs_hist_page", HIST_PAGE);
  }

  function getAllStravaActivities() {
    const byDate = (DATA.strava && DATA.strava.calendar_by_date) || {};
    const list = Object.values(byDate).flat();
    if (!list.length) return (DATA.strava && DATA.strava.recent_10) || [];
    list.sort((a, b) => (b.start_date_local || b.date || "").localeCompare(a.start_date_local || a.date || ""));
    return list;
  }

  function applyHistFilter(opts = {}) {
    if (opts.ym !== undefined) {
      HIST_YM = opts.ym;
      const ymEl = document.getElementById("hist-ym");
      if (ymEl) ymEl.value = opts.ym;
    }
    if (opts.query !== undefined) {
      HIST_QUERY = String(opts.query || "");
      GS.core.syncHeaderSearchBtn?.();
    }
    HIST_PAGE = 1;
    saveHistoryState();
    renderHistoryList();
  }

  function renderHistoryList(anim) {
    const sumEl = document.getElementById("hist-summary");
    const listEl = document.getElementById("hist-list");
    if (!sumEl || !listEl) return;

    const all = getAllStravaActivities();
    const q = HIST_QUERY.trim().toLowerCase();
    const filtered = all.filter(a => {
      const d = a.date || "";
      if (HIST_YM && !d.startsWith(HIST_YM)) return false;
      if (q) {
        const hay = `${a.name || ""} ${a.type || ""} ${a.location || ""} ${d}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalPages = Math.max(1, Math.ceil(filtered.length / HIST_PAGE_SIZE));
    if (HIST_PAGE > totalPages) HIST_PAGE = totalPages;
    if (HIST_PAGE < 1) HIST_PAGE = 1;
    const startIdx = (HIST_PAGE - 1) * HIST_PAGE_SIZE;
    const shown = filtered.slice(startIdx, startIdx + HIST_PAGE_SIZE);
    HIST_FILTERED = filtered;
    HIST_OFFSET = startIdx;

    const totSec = filtered.reduce((acc, a) => acc + Number(a.moving_seconds || 0), 0);
    const totKm = filtered.reduce((acc, a) => acc + Number(a.distance_km || 0), 0);
    const totElev = filtered.reduce((acc, a) => acc + Number(a.elevation_gain_m || 0), 0);

    sumEl.innerHTML = `符合 <strong>${filtered.length}</strong> / ${all.length} 筆 ｜ ${(totSec / 3600).toFixed(1)} 小時 ｜ ${totKm.toFixed(1)} km ｜ 爬升 ${Math.round(totElev).toLocaleString()} m`;

    const qBadgeEl = document.getElementById("hist-q-badge");
    if (qBadgeEl) {
      const qTrim = HIST_QUERY.trim();
      qBadgeEl.innerHTML = qTrim
        ? `<button type="button" class="btn btn-sm hist-q-chip" id="hist-clear-q" title="清除關鍵字搜尋">${ico("search", "ico ico-sm")}<span>${esc(qTrim)}</span>${ico("x", "ico ico-sm")}</button>`
        : "";
      qBadgeEl.querySelector("#hist-clear-q")?.addEventListener("click", () => applyHistFilter({ query: "" }));
    }

    if (!shown.length) {
      HIST_FILTERED = [];
      HIST_OFFSET = 0;
      const canBroaden = Boolean(HIST_QUERY.trim() && HIST_YM);
      listEl.innerHTML = `<div class="empty-note">查無符合條件的 Strava 活動。${canBroaden ? `<button type="button" class="btn btn-sm" id="hist-search-all-btn" style="margin-left:8px">搜尋全部時期</button>` : ""}</div>`;
      listEl.querySelector("#hist-search-all-btn")?.addEventListener("click", () => applyHistFilter({ ym: "" }));
      return;
    }

    const rowsHtml = shown.map((a, idx) => {
      const d = a.date || (a.start_date_local || "").slice(0, 10);
      const t = (a.start_date_local || "").slice(11, 16);
      const dateTxt = HIST_YM ? d.slice(5) : d;
      const timeText = [dateTxt, t].filter(Boolean).join(" ");
      const locHtml = a.location
        ? `<span class="cal-event-loc" title="${esc(a.location)}">${esc(a.location)}</span>`
        : "";
      return `
        <button type="button" class="cal-event-row" data-hist-idx="${idx}" title="${esc([d, t, a.location].filter(Boolean).join(" · "))}">
          <span class="cal-event-bar" style="background:${sportColor(a.type)}"></span>
          <span class="cal-event-name">${esc(a.name || a.type || "未命名活動")}</span>
          <span class="cal-event-meta">
            <span class="cal-event-time">${esc(timeText)}</span>${locHtml}
            <span class="cal-event-chev" aria-hidden="true">${ico("chevron-right", "ico ico-sm")}</span>
          </span>
        </button>`;
    }).join("");

    const paneInnerHtml = `<div class="cal-event-list hist-event-list">${rowsHtml}</div>`;

    if (totalPages <= 1) {
      listEl.innerHTML = paneInnerHtml;
      return;
    }

    const pagerHtml = `
      <div class="pager pager-compact" role="navigation" aria-label="活動分頁">
        <button class="page-btn" data-page="${HIST_PAGE - 1}" ${HIST_PAGE <= 1 ? "disabled" : ""} aria-label="上一頁">${ico("chevron-left", "ico ico-sm")}</button>
        <span class="pager-frac" aria-live="polite">${HIST_PAGE}/${totalPages}</span>
        <button class="page-btn" data-page="${HIST_PAGE + 1}" ${HIST_PAGE >= totalPages ? "disabled" : ""} aria-label="下一頁">${ico("chevron-right", "ico ico-sm")}</button>
      </div>`;

    const { enterStyle, enterCls, outHtml } = buildStageAnimMeta(anim, "hist-pane hist-pane-out");
    listEl.innerHTML = `
      <div class="hist-stage" id="hist-stage">
        ${outHtml}
        <div class="hist-pane${enterCls}" id="hist-pane-active" style="${enterStyle}">${paneInnerHtml}</div>
      </div>
      ${pagerHtml}
    `;

    const histStage = listEl.querySelector("#hist-stage");
    const histPane = listEl.querySelector("#hist-pane-active");
    finishStageTransition(histStage, histPane, anim, ".hist-pane-out");

    const goHistPage = (targetPage, dragMeta) => {
      if (targetPage < 1 || targetPage > totalPages || targetPage === HIST_PAGE) return false;
      const dir = targetPage < HIST_PAGE ? "prev" : "next";
      const prevHtml = histPane ? histPane.innerHTML : "";
      const prevHeight = histPane ? (histPane.offsetHeight || 0) : 0;
      HIST_PAGE = targetPage;
      saveHistoryState();
      renderHistoryList({
        dir,
        fromOffset: dragMeta ? dragMeta.offset : 0,
        fromOpacity: dragMeta ? dragMeta.opacity : 0.92,
        prevHtml,
        prevHeight,
      });
      return true;
    };

    listEl.querySelectorAll(".page-btn[data-page]").forEach(btn => {
      btn.addEventListener("click", () => goHistPage(Number(btn.dataset.page)));
    });

    let suppressHistClick = false;
    histPane?.addEventListener("click", e => {
      if (suppressHistClick) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation?.();
        suppressHistClick = false;
      }
    }, true);

    bindHorizontalSwipe({
      paneEl: histPane,
      canPrev: () => HIST_PAGE > 1,
      canNext: () => HIST_PAGE < totalPages,
      onPrev: snapMeta => goHistPage(HIST_PAGE - 1, snapMeta),
      onNext: snapMeta => goHistPage(HIST_PAGE + 1, snapMeta),
      shouldIgnoreTarget: target => {
        const tw = target?.closest?.(".table-wrap");
        return Boolean(tw && tw.scrollWidth > tw.clientWidth + 2);
      },
      onSuppressClick: () => {
        suppressHistClick = true;
        setTimeout(() => { suppressHistClick = false; }, 60);
      },
    });
  }

  function renderSportPage() {
    const el = document.getElementById("page-sport");
    if (!el) return;
    loadHistoryState();
    document.querySelectorAll?.("body > #starred-mgr-panel").forEach(n => n.remove?.());
    const s = DATA.strava;
    const rh = s.ride_highlights;

    const windowsHtml = s.windows.map((w, idx) => `
      <div class="card${idx === 1 ? " card-accent" : ""}">
        <div class="kpi-head">
          <span class="kpi-ico-chip${idx === 1 ? "" : " tint-strava"}">${ico("bike")}</span>
          <div class="kpi-label">近 ${w.days} 天</div>
        </div>
        <div class="kpi-val">${w.hours}<span class="kpi-unit">小時</span></div>
        <div class="kpi-foot">${w.count} 次活動 · ${w.km} km · 爬升 ${w.elevation_m.toLocaleString()} m</div>
        <div class="kpi-foot" style="margin-top:4px;opacity:0.78;font-size:0.72rem">${esc(w.range)}</div>
      </div>`).join("");

    const rideCardsHtml = rh ? `
      <div class="grid-4">
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-strava">${ico("bike")}</span>
            <div class="kpi-label">生涯騎乘總計</div>
          </div>
          <div class="kpi-val">${rh.total_km.toLocaleString()}<span class="kpi-unit">km</span></div>
          <div class="kpi-foot">${rh.total_count} 次 · ${rh.total_hours.toLocaleString()} 小時 · 爬升 ${rh.total_elevation_m.toLocaleString()} m</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-garmin">${ico("calendar")}</span>
            <div class="kpi-label">單次最長距離</div>
          </div>
          <div class="kpi-val" style="color:var(--strava)">${rh.longest_ride.distance_km}<span class="kpi-unit">km</span></div>
          <div class="kpi-foot">${actLink(rh.longest_ride)}${fitLink(rh.longest_ride)}（${esc(rh.longest_ride.date)}，${esc(rh.longest_ride.moving_time)}）</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-amber">▲</span>
            <div class="kpi-label">單次最大爬升</div>
          </div>
          <div class="kpi-val" style="color:var(--amber)">${rh.biggest_climb.elevation_gain_m}<span class="kpi-unit">m</span></div>
          <div class="kpi-foot">${actLink(rh.biggest_climb)}${fitLink(rh.biggest_climb)}（${esc(rh.biggest_climb.date)}，${rh.biggest_climb.distance_km} km）</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-green">⚡</span>
            <div class="kpi-label">100K 最快整場</div>
          </div>
          <div class="kpi-val">${rh.fastest_100k ? esc(rh.fastest_100k.moving_time) : '<span style="color:var(--muted)">尚無資料</span>'}</div>
          <div class="kpi-foot">${rh.fastest_100k ? `${actLink(rh.fastest_100k)}${fitLink(rh.fastest_100k)}（${esc(rh.fastest_100k.date)}，${rh.fastest_100k.distance_km} km / ${rh.fastest_100k.avg_speed_kmh} km/h）` : "尚無符合 95–108 km 區間之騎乘"}</div>
        </div>
      </div>` : `<div class="card empty-note">尚無資料</div>`;

    const pbHtml = s.run_pbs.map(p => `
      <div class="card">
        <div class="kpi-label">${esc(p.label)}（整場成績）</div>
        <div class="kpi-val">${p.best ? esc(p.best.moving_time) : '<span style="color:var(--muted);font-size:1rem">尚無資料</span>'}</div>
        <div class="kpi-foot">${p.best ? `${actLink(p.best, p.best.date)}${fitLink(p.best)} · ${p.best.distance_km} km · ${esc(p.best.avg_pace_per_km || "")}/km` : "未有該距離區間整場跑步紀錄"}</div>
      </div>`).join("");

    const share = s.sport_share_90d;
    const shareTotalHrs = Math.round(share.items.reduce((acc, it) => acc + Number(it.hours || 0), 0) * 10) / 10;
    const shareDonutItems = share.items.map(it => ({
      label: it.type,
      pct: it.pct,
      color: sportColor(it.type),
      tip: `${it.type}：${it.hours} 小時（${it.pct}% ／ ${it.count} 次）`,
    }));

    const allActs = getAllStravaActivities();
    const ymList = [...new Set([CUR_YM, ...allActs.map(a => (a.date || "").slice(0, 7)).filter(Boolean)])].sort().reverse();
    const years = [...new Set([CUR_YEAR, ...ymList.map(m => m.slice(0, 4)).filter(Boolean)])].sort().reverse();
    const monthOpts = ymList.map(ym => `<option value="${ym}" ${HIST_YM === ym ? "selected" : ""}>${ym.replace("-", " 年 ")} 月</option>`).join("");
    const yearOpts = years.map(y => `<option value="${y}" ${HIST_YM === y ? "selected" : ""}>${y} 年（全年）</option>`).join("");
    const ymOpts = `<option value="" ${HIST_YM === "" ? "selected" : ""}>全部時期</option><optgroup label="依月份">${monthOpts}</optgroup><optgroup label="依年份">${yearOpts}</optgroup>`;

    const rawStarredSegs = Array.isArray(s.starred_segments) ? s.starred_segments : [];

    const sportRecRows = s.sport_records.map(r => `
      <tr>
        <td><span class="badge">${esc(r.type)}</span></td>
        <td class="num">${r.count}</td>
        <td class="num">${r.hours} hr</td>
        <td class="num">${r.km.toLocaleString()} km</td>
        <td class="num">${r.elevation_m.toLocaleString()} m</td>
        <td class="num">${actLink(r.longest_dist, `${r.longest_dist.distance_km} km`)}${fitLink(r.longest_dist)}</td>
      </tr>`).join("");

    el.innerHTML = `
      <div id="sub-sp-overview" class="subpanel active">
        <div class="section-title">近況運動量<span class="section-sub">已同步 ${s.total_activities} 筆活動（${esc(s.earliest_date)} ~ ${esc(s.latest_date)}）</span></div>
        <div class="grid-3">${windowsHtml}</div>
        <div class="section-title">騎乘里程碑<span class="section-sub">依 Strava 全部騎乘活動計算（含 Ride / VirtualRide）</span></div>
        ${rideCardsHtml}
      </div>

      <div id="sub-sp-trends" class="subpanel">
        <div class="grid-2-asym">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">每週總運動時數（近 12 週）</div>
              <span class="section-sub">單位：小時</span>
            </div>
            ${renderBarChart("chart-weekly", s.weekly_12, {
              valueKey: "hours", labelKey: "label", color: "#0d9488", unit: "小時",
              tipFormatter: d => `${d.week_start} 週：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
            })}
          </div>
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">近 90 天運動種類占比</div>
              <span class="section-sub">${esc(share.range)}</span>
            </div>
            ${renderDonutBreakdown("donut-sport-90d", shareDonutItems, "近 90 天總計", `${shareTotalHrs}h`, `${share.items.reduce((a, b) => a + b.count, 0)} 次活動`)}
          </div>
        </div>
        <div class="${(DATA.garmin && DATA.garmin.epoc_summary) ? "grid-2" : ""}" style="margin-top:16px">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">每月總運動時數（近 12 個月）</div>
              <span class="section-sub">單位：小時</span>
            </div>
            ${renderBarChart("chart-monthly", s.monthly_12, {
              valueKey: "hours", labelKey: "label", color: "#ea580c", unit: "小時",
              tipFormatter: d => `${d.month}：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
            })}
          </div>
          ${(DATA.garmin && DATA.garmin.epoc_summary) ? `
            <div class="card">
              <div class="chart-head-row">
                <div class="kpi-label">Garmin 每週總 EPOC 運動負荷（近 12 週）</div>
                <span class="section-sub">高負荷 ≥600</span>
              </div>
              ${renderBarChart("chart-epoc-12w", DATA.garmin.epoc_weekly_12 || [], {
                valueKey: "epoc", labelKey: "label",
                color: d => (d.epoc || 0) >= 600 ? "#e11d48" : (d.epoc || 0) >= 300 ? "#d97706" : "#0284c7",
                unit: "EPOC",
                tipFormatter: d => `${d.week_start} 週：EPOC ${d.epoc}（${d.count} 筆 Garmin 活動）`,
              })}
            </div>` : ""}
        </div>
      </div>

      <div id="sub-sp-history" class="subpanel">
        <div class="section-title" style="margin-top:0;margin-bottom:12px">歷史活動清單<span class="section-sub" id="hist-summary"></span></div>
        <div class="ctl-row" style="margin-top:0;margin-bottom:10px">
          <select class="input-ctl" id="hist-ym" aria-label="篩選年份與月份">${ymOpts}</select>
          <button class="btn btn-sm" id="hist-cur-month">本月</button>
          <button class="btn btn-sm" id="hist-reset">全部</button>
          <span id="hist-q-badge"></span>
        </div>
        <div id="hist-list"></div>
      </div>

      <div id="sub-sp-records" class="subpanel">
        <div class="grid-2">
          <div class="card table-wrap">
            <div class="section-title" style="margin-top:0">各運動項目累計<span class="section-sub">Strava 全部歷史</span></div>
            <table>
              <thead><tr><th>種類</th><th class="num">次數</th><th class="num">總時數</th><th class="num">總距離</th><th class="num">總爬升</th><th class="num">單次最長</th></tr></thead>
              <tbody>${sportRecRows}</tbody>
            </table>
          </div>
          <div>
            <div class="grid-kpi">${pbHtml}</div>
          </div>
        </div>
      </div>

      <div id="sub-sp-starred" class="subpanel">
        ${rawStarredSegs.length ? `
          <div class="grid-3" id="starred-kpis"></div>
          <div class="grp-pills-bar" id="starred-group-pills"></div>

          <div class="card" style="margin-top:14px">
            <div class="ctl-row" style="margin-top:0;margin-bottom:14px;justify-content:space-between">
              <select class="input-ctl" id="starred-select" style="flex:1;min-width:200px"></select>
              <div class="seg-metric-tabs" id="starred-metric-tabs">
                <button type="button" class="btn btn-sm seg-metric-btn" data-metric="vam">VAM (m/h)</button>
                <button type="button" class="btn btn-sm seg-metric-btn" data-metric="speed">均速 (km/h)</button>
                <button type="button" class="btn btn-sm seg-metric-btn" data-metric="min">耗時 (分)</button>
              </div>
            </div>
            <div id="starred-quick-edit" style="display:none"></div>
            <div id="starred-detail-box"></div>
          </div>

          <div class="section-title">全部星號路段總覽<span class="section-sub">桌面點擊列查看上方趨勢；手機點擊卡片展開細項</span></div>
          <div class="card" id="starred-overview"></div>
          <div id="starred-mgr-panel" class="mgr-modal-backdrop" style="display:none" role="dialog" aria-modal="true" aria-label="星號路段管理系統"></div>
        ` : `<div class="card empty-note">尚未同步 Strava 星號路段資料；請在「資料完整度」分頁點擊「同步」抓取 /segments/starred。</div>`}
      </div>
    `;

    bindChartTips(el);
    bindSubtabs(el, [
      { id: "sp-overview", label: "總覽里程碑", icon: "flag" },
      { id: "sp-trends", label: "趨勢圖表", icon: "trending-up" },
      { id: "sp-history", label: "歷史活動清單", icon: "list" },
      { id: "sp-records", label: "運動統計與最佳", icon: "trophy" },
      { id: "sp-starred", label: "星號路段", icon: "star" },
    ]);
    renderHistoryList();

    el.querySelector("#hist-list")?.addEventListener("click", e => {
      const row = e.target.closest(".cal-event-row[data-hist-idx]");
      if (!row || !GS.calModal || typeof GS.calModal.open !== "function") return;
      const absIdx = HIST_OFFSET + Number(row.dataset.histIdx || 0);
      const act = HIST_FILTERED[absIdx];
      if (!act) return;
      const dIso = act.date || (act.start_date_local || "").slice(0, 10);
      GS.calModal.open({
        mode: "activity",
        dateIso: dIso,
        actIdx: absIdx,
        items: HIST_FILTERED,
        healthByDate: (DATA.garmin && DATA.garmin.calendar_by_date) || null,
      });
    });

    if (rawStarredSegs.length && GS.starred && typeof GS.starred.mount === "function") {
      GS.starred.mount(el, rawStarredSegs);
    }

    el.querySelector("#hist-ym")?.addEventListener("change", e => applyHistFilter({ ym: e.target.value }));
    el.querySelector("#hist-cur-month")?.addEventListener("click", () => applyHistFilter({ ym: CUR_YM, query: "" }));
    el.querySelector("#hist-reset")?.addEventListener("click", () => applyHistFilter({ ym: "", query: "" }));
    if (window._gsHistSearchHandler && typeof window.removeEventListener === "function") {
      window.removeEventListener("gs:histsearch", window._gsHistSearchHandler);
    }
    window._gsHistSearchHandler = ev => {
      if (!document.getElementById("hist-list")) return;
      const d = (ev && ev.detail) || {};
      applyHistFilter(d.resetDates ? { query: d.query || "", ym: "" } : { query: d.query || "" });
    };
    window.addEventListener?.("gs:histsearch", window._gsHistSearchHandler);
  }

  GS.pages.sport = renderSportPage;
})();
