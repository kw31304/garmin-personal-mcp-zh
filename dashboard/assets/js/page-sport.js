/* Page 2: Sport Statistics (Overview, Trends, History, Records & Starred Segments) */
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
  let HIST_YEAR = CUR_YEAR;
  let HIST_MONTH = CUR_MONTH;
  let HIST_QUERY = "";
  let HIST_PAGE = 1;
  const HIST_PAGE_SIZE = 10;

  function loadHistoryState() {
    const ssY = ssGet("gs_hist_year");
    const ssM = ssGet("gs_hist_month");
    const ssQ = ssGet("gs_hist_q");
    const ssP = ssGet("gs_hist_page");
    HIST_YEAR = ssY !== null ? ssY : CUR_YEAR;
    HIST_MONTH = ssM !== null ? ssM : CUR_MONTH;
    HIST_QUERY = ssQ !== null ? ssQ : "";
    HIST_PAGE = ssP ? Math.max(1, Number(ssP) || 1) : 1;
  }
  loadHistoryState();

  function saveHistoryState() {
    ssSet("gs_hist_year", HIST_YEAR);
    ssSet("gs_hist_month", HIST_MONTH);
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

  function buildPageTokens(cur, total) {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const keep = new Set([1, 2, total - 1, total, cur - 1, cur, cur + 1].filter(p => p >= 1 && p <= total));
    const sorted = [...keep].sort((a, b) => a - b);
    const tokens = [];
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i] - sorted[i - 1] > 1) tokens.push("...");
      tokens.push(sorted[i]);
    }
    return tokens;
  }

  function renderHistoryList(anim) {
    const sumEl = document.getElementById("hist-summary");
    const listEl = document.getElementById("hist-list");
    if (!sumEl || !listEl) return;

    const all = getAllStravaActivities();
    const q = HIST_QUERY.trim().toLowerCase();
    const filtered = all.filter(a => {
      const d = a.date || "";
      if (HIST_YEAR && !d.startsWith(HIST_YEAR)) return false;
      if (HIST_MONTH && d.slice(5, 7) !== HIST_MONTH) return false;
      if (q) {
        const hay = `${a.name || ""} ${a.type || ""} ${d}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalPages = Math.max(1, Math.ceil(filtered.length / HIST_PAGE_SIZE));
    if (HIST_PAGE > totalPages) HIST_PAGE = totalPages;
    if (HIST_PAGE < 1) HIST_PAGE = 1;
    const startIdx = (HIST_PAGE - 1) * HIST_PAGE_SIZE;
    const shown = filtered.slice(startIdx, startIdx + HIST_PAGE_SIZE);

    const totSec = filtered.reduce((acc, a) => acc + Number(a.moving_seconds || 0), 0);
    const totKm = filtered.reduce((acc, a) => acc + Number(a.distance_km || 0), 0);
    const totElev = filtered.reduce((acc, a) => acc + Number(a.elevation_gain_m || 0), 0);

    sumEl.innerHTML = `符合 <strong>${filtered.length}</strong> / ${all.length} 筆 ｜ ${(totSec / 3600).toFixed(1)} 小時 ｜ ${totKm.toFixed(1)} km ｜ 爬升 ${Math.round(totElev).toLocaleString()} m`;

    if (!shown.length) {
      listEl.innerHTML = `<div class="empty-note">查無符合條件的 Strava 活動。</div>`;
      return;
    }

    const desktopRows = shown.map(a => `
      <tr>
        <td>${esc(a.date)}</td>
        <td><span class="badge badge-strava">${esc(a.type)}</span></td>
        <td>${actLink(a)}${fitLink(a)}</td>
        <td class="num">${a.distance_km} km</td>
        <td class="num">${esc(a.moving_time)}</td>
        <td class="num">${a.elevation_gain_m} m</td>
        <td class="num">${a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : "—"}</td>
        <td class="num">${a.avg_watts ? `${Math.round(a.avg_watts)} W` : "—"}</td>
      </tr>`).join("");

    const mobileCards = shown.map(a => `
      <div class="act-card">
        <div class="act-card-top">
          <span class="badge badge-strava">${esc(a.type)}</span>
          <span style="font-size:0.78rem;color:var(--muted)">${esc(a.date)}</span>
        </div>
        <div class="act-card-name">${actLink(a)}${fitLink(a)}</div>
        <div class="act-card-metrics">
          <div>距離<strong>${a.distance_km} km</strong></div>
          <div>時間<strong>${esc(a.moving_time)}</strong></div>
          <div>爬升<strong>${a.elevation_gain_m} m</strong></div>
          <div>均心<strong>${a.avg_hr ? Math.round(a.avg_hr) + " bpm" : "—"}</strong></div>
          <div>均功<strong>${a.avg_watts ? Math.round(a.avg_watts) + " W" : "—"}</strong></div>
          <div>負荷<strong>${a.suffer_score ? Math.round(a.suffer_score) : "—"}</strong></div>
        </div>
      </div>`).join("");

    const paneInnerHtml = `
      <div class="desktop-table table-wrap">
        <table>
          <thead><tr><th>日期</th><th>種類</th><th>名稱</th><th class="num">距離</th><th class="num">移動時間</th><th class="num">爬升</th><th class="num">均心</th><th class="num">均功</th></tr></thead>
          <tbody>${desktopRows}</tbody>
        </table>
      </div>
      <div class="mobile-list">${mobileCards}</div>
    `;

    if (totalPages <= 1) {
      listEl.innerHTML = paneInnerHtml;
      return;
    }

    const tokens = buildPageTokens(HIST_PAGE, totalPages);
    const btnHtml = tokens.map(t =>
      t === "..."
        ? `<span class="page-ellipsis">……</span>`
        : `<button class="page-btn ${t === HIST_PAGE ? "active" : ""}" data-page="${t}">${t}</button>`
    ).join("");
    const pagerHtml = `
      <div class="pager" role="navigation" aria-label="活動分頁">
        <button class="page-btn" data-page="${HIST_PAGE - 1}" ${HIST_PAGE <= 1 ? "disabled" : ""} aria-label="上一頁">${ico("chevron-left", "ico ico-sm")}</button>
        ${btnHtml}
        <button class="page-btn" data-page="${HIST_PAGE + 1}" ${HIST_PAGE >= totalPages ? "disabled" : ""} aria-label="下一頁">${ico("chevron-right", "ico ico-sm")}</button>
      </div>
      <div class="hist-swipe-hint">左右滑動／拖曳可切換分頁（第 ${HIST_PAGE} / ${totalPages} 頁）</div>`;

    const { enterStyle, enterCls, outHtml } = buildStageAnimMeta(anim, "hist-pane hist-pane-out");
    listEl.innerHTML = `
      <div class="hist-stage" id="hist-stage">
        ${outHtml}
        <div class="hist-pane${enterCls}" id="hist-pane-active" style="${enterStyle}">${paneInnerHtml}</div>
        <div class="cal-swipe-badge" id="hist-swipe-badge"></div>
      </div>
      ${pagerHtml}
    `;

    const histStage = listEl.querySelector("#hist-stage");
    const histPane = listEl.querySelector("#hist-pane-active");
    const histBadge = listEl.querySelector("#hist-swipe-badge");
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
      badgeEl: histBadge,
      canPrev: () => HIST_PAGE > 1,
      canNext: () => HIST_PAGE < totalPages,
      prevLabel: () => `◀ 第 ${HIST_PAGE - 1} 頁`,
      nextLabel: () => `第 ${HIST_PAGE + 1} 頁 ▶`,
      edgePrevLabel: "已是第 1 頁",
      edgeNextLabel: "已是最後一頁",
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
    const years = [...new Set([CUR_YEAR, ...allActs.map(a => (a.date || "").slice(0, 4)).filter(Boolean)])].sort().reverse();
    const yearOpts = `<option value="">全部年份</option>` + years.map(y => `<option value="${y}" ${HIST_YEAR === y ? "selected" : ""}>${y} 年</option>`).join("");
    const monthOpts = `<option value="">全部月份</option>` + Array.from({ length: 12 }, (_, i) => {
      const mm = String(i + 1).padStart(2, "0");
      return `<option value="${mm}" ${HIST_MONTH === mm ? "selected" : ""}>${mm} 月</option>`;
    }).join("");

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
        <div class="card">
          <div class="section-title" style="margin-top:0;margin-bottom:14px">歷史活動清單<span class="section-sub" id="hist-summary"></span></div>
          <div class="ctl-row" style="margin-top:0;margin-bottom:14px">
            <select class="input-ctl" id="hist-year">${yearOpts}</select>
            <select class="input-ctl" id="hist-month">${monthOpts}</select>
            <input class="input-ctl" type="search" id="hist-q" value="${esc(HIST_QUERY)}" placeholder="搜尋活動名稱或種類（如 烏來、Ride）..." style="flex:1;min-width:180px;border-radius:999px;padding-left:14px" />
            <button class="btn btn-sm" id="hist-cur-month">本月</button>
            <button class="btn btn-sm" id="hist-reset">全部</button>
          </div>
          <div id="hist-list"></div>
        </div>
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

    if (rawStarredSegs.length && GS.starred && typeof GS.starred.mount === "function") {
      GS.starred.mount(el, rawStarredSegs);
    }

    el.querySelector("#hist-year")?.addEventListener("change", e => { HIST_YEAR = e.target.value; HIST_PAGE = 1; saveHistoryState(); renderHistoryList(); });
    el.querySelector("#hist-month")?.addEventListener("change", e => { HIST_MONTH = e.target.value; HIST_PAGE = 1; saveHistoryState(); renderHistoryList(); });
    el.querySelector("#hist-q")?.addEventListener("input", e => { HIST_QUERY = e.target.value; HIST_PAGE = 1; saveHistoryState(); renderHistoryList(); });
    el.querySelector("#hist-cur-month")?.addEventListener("click", () => {
      HIST_YEAR = CUR_YEAR; HIST_MONTH = CUR_MONTH; HIST_QUERY = ""; HIST_PAGE = 1;
      saveHistoryState();
      el.querySelector("#hist-year").value = CUR_YEAR;
      el.querySelector("#hist-month").value = CUR_MONTH;
      el.querySelector("#hist-q").value = "";
      renderHistoryList();
    });
    el.querySelector("#hist-reset")?.addEventListener("click", () => {
      HIST_YEAR = ""; HIST_MONTH = ""; HIST_QUERY = ""; HIST_PAGE = 1;
      saveHistoryState();
      el.querySelector("#hist-year").value = "";
      el.querySelector("#hist-month").value = "";
      el.querySelector("#hist-q").value = "";
      renderHistoryList();
    });
  }

  GS.pages.sport = renderSportPage;
})();
