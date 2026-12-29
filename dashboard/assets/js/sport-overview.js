/* 運動統計「總覽與趨勢」週／月／年切換、運動目標進度與時數趨勢圖表模組 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico, ssGet, ssSet } = GS.core;
  const { bindHorizontalSwipe } = GS.swipe;

  const KIND_META = {
    week: { label: "週", icon: "bike", spanHint: "週一～週日", ssKey: "gs_sp_ov_week_off" },
    month: { label: "月", icon: "calendar", spanHint: "1 號～月底", ssKey: "gs_sp_ov_month_off" },
    year: { label: "年", icon: "trophy", spanHint: "1/1～12/31", ssKey: "gs_sp_ov_year_off" },
  };
  const KIND_ORDER = ["week", "month", "year"];

  function fmtLocalIso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function parseIsoDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function computeWindowStats(acts, startIso, endIso) {
    let sec = 0, km = 0, elev = 0, count = 0;
    for (const a of acts) {
      const d = a.date || (a.start_date_local || "").slice(0, 10);
      if (d >= startIso && d <= endIso) {
        count += 1;
        sec += Number(a.moving_seconds || 0);
        km += Number(a.distance_km || 0);
        elev += Number(a.elevation_gain_m || 0);
      }
    }
    return {
      range: `${startIso} ~ ${endIso}`,
      hours: (sec / 3600).toFixed(1),
      km: km.toFixed(1),
      elevation_m: Math.round(elev),
      count,
    };
  }

  function getWeekBounds(offset) {
    const now = new Date();
    const dow = (now.getDay() + 6) % 7;
    const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow + offset * 7);
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    const title = offset === 0
      ? "本週"
      : (offset === -1 ? "上週" : `前 ${Math.abs(offset)} 週`);
    return { startIso: fmtLocalIso(mon), endIso: fmtLocalIso(sun), title };
  }

  function getMonthBounds(offset) {
    const now = new Date();
    const mStart = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const mEnd = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0);
    const title = `${mStart.getFullYear()} 年 ${mStart.getMonth() + 1} 月`;
    return { startIso: fmtLocalIso(mStart), endIso: fmtLocalIso(mEnd), title };
  }

  function getYearBounds(offset) {
    const yr = new Date().getFullYear() + offset;
    const title = `${yr} 年`;
    return { startIso: `${yr}-01-01`, endIso: `${yr}-12-31`, title };
  }

  function boundsFor(kind, offset) {
    if (kind === "month") return getMonthBounds(offset);
    if (kind === "year") return getYearBounds(offset);
    return getWeekBounds(offset);
  }

  function computeGoalActual(acts, startIso, endIso, goal) {
    const matchFn = GS.settingsModal?.matchesGoalSport || ((a, sp) => !sp || sp === "ALL" || (a.type || "") === sp);
    let sec = 0, km = 0, elev = 0, count = 0;
    for (const a of acts) {
      const d = a.date || (a.start_date_local || "").slice(0, 10);
      if (d < startIso || d > endIso) continue;
      if (!matchFn(a, goal.sport)) continue;
      count += 1;
      sec += Number(a.moving_seconds || 0);
      km += Number(a.distance_km || 0);
      elev += Number(a.elevation_gain_m || 0);
    }
    if (goal.metric === "elevation_m") return Math.round(elev);
    if (goal.metric === "hours") return Math.round((sec / 3600) * 10) / 10;
    if (goal.metric === "count") return count;
    return Math.round(km * 10) / 10;
  }

  function offsetFromTrendItem(kind, item) {
    if (!item) return null;
    const now = new Date();
    if (kind === "week") {
      const targetMon = parseIsoDate(item.week_start);
      if (!targetMon) return null;
      const dow = (now.getDay() + 6) % 7;
      const curMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
      const tUtc = Date.UTC(targetMon.getFullYear(), targetMon.getMonth(), targetMon.getDate());
      const cUtc = Date.UTC(curMon.getFullYear(), curMon.getMonth(), curMon.getDate());
      return Math.round((tUtc - cUtc) / (7 * 86400000));
    }
    if (kind === "month") {
      const m = /^(\d{4})-(\d{2})$/.exec(String(item.month || ""));
      if (!m) return null;
      return (Number(m[1]) - now.getFullYear()) * 12 + (Number(m[2]) - 1 - now.getMonth());
    }
    const yr = Number(item.year);
    return Number.isFinite(yr) ? (yr - now.getFullYear()) : null;
  }

  function renderPeriodGoalsHtml(acts, startIso, endIso, periodKind) {
    const allGoals = GS.settingsModal?.getSportGoals?.() || [];
    const matched = allGoals.filter(g => g && g.period === periodKind);
    const metaLabel = KIND_META[periodKind]?.label || "";
    if (!matched.length) {
      return `
        <div class="ov-goals-slot">
          <div class="ov-goal-empty">
            <span>尚未設定${esc(metaLabel)}運動目標</span>
            <button type="button" class="btn btn-sm" data-ov-goal-cfg="1">＋ 設定目標</button>
          </div>
        </div>`;
    }
    const fmtSpec = GS.settingsModal?.formatGoalSpec;
    const r = 23, circ = 2 * Math.PI * r;
    const rings = matched.map((g, idx) => {
      const f = fmtSpec ? fmtSpec(g) : { sportLabel: g.sport, metricLabel: g.metric, unit: "", tgtText: String(g.target) };
      const actual = computeGoalActual(acts, startIso, endIso, g);
      const target = Math.max(0.0001, Number(g.target || 0));
      const pct = Math.round((actual / target) * 100);
      const frac = Math.min(1, Math.max(0, actual / target));
      const dashLen = frac > 0 ? Math.max(2.5, frac * circ) : 0;
      const hit = actual >= target;
      const fmtNum = v => (g.metric === "elevation_m" || g.metric === "count")
        ? Math.round(v).toLocaleString()
        : (Math.round(v * 10) / 10).toLocaleString();
      const actText = fmtNum(actual);
      const remText = fmtNum(Math.max(0, target - actual));
      const gradId = `ov-ring-grad-${periodKind}-${idx}`;
      const arcStroke = hit ? `url(#${gradId})` : "var(--strava)";
      const badgeHtml = hit
        ? `<span class="ov-goal-badge">✦ 已達標</span>`
        : `<span class="ov-goal-badge is-pending">差 ${esc(remText)} ${esc(f.unit)}</span>`;
      return `
        <div class="ov-goal-ring-card${hit ? " is-hit" : ""}">
          <div class="ov-ring-box">
            <svg class="ov-ring-svg" viewBox="0 0 60 60" aria-hidden="true">
              <defs>
                <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stop-color="#10b981" />
                  <stop offset="55%" stop-color="#38bdf8" />
                  <stop offset="100%" stop-color="#facc15" />
                </linearGradient>
              </defs>
              <circle cx="30" cy="30" r="${r}" fill="none" stroke="var(--border-strong)" stroke-width="5.5" />
              <circle class="ov-ring-arc" cx="30" cy="30" r="${r}" fill="none" stroke="${arcStroke}" stroke-width="5.5" stroke-linecap="round" stroke-dasharray="${dashLen.toFixed(2)} ${circ.toFixed(2)}" transform="rotate(-90 30 30)" />
            </svg>
            <div class="ov-ring-pct">${pct}%</div>
          </div>
          <div class="ov-goal-info">
            <div class="ov-goal-title" title="${esc(`${f.sportLabel} · ${f.metricLabel}`)}">${esc(f.sportLabel)} · ${esc(f.metricLabel)}</div>
            <div class="ov-goal-stat${hit ? " is-hit" : ""}"><strong>${esc(actText)}</strong> / ${esc(f.tgtText)} ${esc(f.unit)}</div>
            ${badgeHtml}
          </div>
        </div>`;
    }).join("");
    return `<div class="ov-goals-slot"><div class="ov-goals-wrap">${rings}</div></div>`;
  }

  function buildYearlyTrend(acts) {
    const byYear = new Map();
    for (const a of Array.isArray(acts) ? acts : []) {
      const yr = String(a.date || a.start_date_local || "").slice(0, 4);
      if (!/^\d{4}$/.test(yr)) continue;
      if (!byYear.has(yr)) byYear.set(yr, { sec: 0, km: 0, count: 0 });
      const cur = byYear.get(yr);
      cur.sec += Number(a.moving_seconds || 0);
      cur.km += Number(a.distance_km || 0);
      cur.count += 1;
    }
    return [...byYear.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([yr, v]) => ({
        year: yr,
        label: `${yr}年`,
        hours: Math.round((v.sec / 3600) * 10) / 10,
        km: Math.round(v.km * 10) / 10,
        count: v.count,
      }));
  }

  function mountWindowCards(container, acts, earliestDate, stravaData) {
    if (!container) return;
    const list = Array.isArray(acts) ? acts : [];
    const s = stravaData || {};
    const yearly = buildYearlyTrend(list);
    const minIso = parseIsoDate(earliestDate) ? String(earliestDate).slice(0, 10) : "";

    const trendSpecs = {
      week: {
        title: "每週運動時數（近 12 週）",
        chartId: "chart-weekly",
        items: s.weekly_12 || [],
        color: "#0d9488",
        tipFormatter: d => `${d.week_start} 週：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
        matchFn: (d, startIso) => d.week_start === startIso,
      },
      month: {
        title: "每月運動時數（近 12 個月）",
        chartId: "chart-monthly",
        items: s.monthly_12 || [],
        color: "#ea580c",
        tipFormatter: d => `${d.month}：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
        matchFn: (d, startIso) => d.month === startIso.slice(0, 7),
      },
      year: {
        title: "每年運動時數（歷年累計）",
        chartId: "chart-yearly",
        items: yearly,
        color: "#4f46e5",
        tipFormatter: d => `${d.year} 年：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
        matchFn: (d, startIso) => String(d.year) === startIso.slice(0, 4),
      },
    };

    const savedKind = ssGet("gs_sp_ov_kind");
    let kind = KIND_META[savedKind] ? savedKind : "week";
    const offsets = {
      week: Math.min(0, Number(ssGet(KIND_META.week.ssKey) || 0) || 0),
      month: Math.min(0, Number(ssGet(KIND_META.month.ssKey) || 0) || 0),
      year: Math.min(0, Number(ssGet(KIND_META.year.ssKey) || 0) || 0),
    };

    const canPrev = () => !minIso || boundsFor(kind, offsets[kind]).startIso > minIso;
    const canNext = () => offsets[kind] < 0;

    container.innerHTML = `
      <div class="card ov-swipe-card" id="ov-window-card">
        <div class="ov-card-head">
          <div class="kpi-head" style="margin-bottom:0">
            <span class="kpi-ico-chip tint-strava" id="ov-head-ico"></span>
            <div class="kpi-label" id="ov-head-title"></div>
          </div>
          <div class="ov-card-controls">
            <div class="ov-mode-switch" id="ov-mode-switch" role="group" aria-label="切換統計週期">
              ${KIND_ORDER.map(k => `<button type="button" class="ov-mode-btn" data-ov-kind="${k}">${KIND_META[k].label}</button>`).join("")}
            </div>
            <div class="ov-card-nav">
              <button type="button" class="ov-card-btn" data-ov-goal-cfg="1" title="設定運動目標" aria-label="設定運動目標">${ico("sliders")}</button>
              <button type="button" class="ov-card-btn" data-ov-act="prev" aria-label="上一期">${ico("chevron-left")}</button>
              <button type="button" class="ov-card-btn" data-ov-act="next" aria-label="下一期">${ico("chevron-right")}</button>
            </div>
          </div>
        </div>
        <div class="ov-card-pane" id="ov-card-pane"></div>
        <div class="ov-trend-zone" id="ov-trend-zone"></div>
      </div>`;

    const hostEl = container.querySelector("#ov-window-card");
    const headIcoEl = container.querySelector("#ov-head-ico");
    const headTitleEl = container.querySelector("#ov-head-title");
    const prevBtn = container.querySelector('[data-ov-act="prev"]');
    const nextBtn = container.querySelector('[data-ov-act="next"]');
    const paneEl = container.querySelector("#ov-card-pane");
    const trendZoneEl = container.querySelector("#ov-trend-zone");
    if (!hostEl || !paneEl || !trendZoneEl) return;

    let animTimer = null;

    const updateMatchHighlight = startIso => {
      const sp = trendSpecs[kind];
      const matchIdx = (sp.items || []).findIndex(d => sp.matchFn(d, startIso));
      trendZoneEl.querySelectorAll(".svg-pt").forEach((pt, idx) => {
        pt.classList.toggle("is-period-match", idx === matchIdx);
      });
    };

    const renderUpper = (dir = "") => {
      const meta = KIND_META[kind];
      const { startIso, endIso, title } = boundsFor(kind, offsets[kind]);
      const stats = computeWindowStats(list, startIso, endIso);

      if (headIcoEl) headIcoEl.innerHTML = ico(meta.icon);
      if (headTitleEl) headTitleEl.textContent = title;
      if (prevBtn) prevBtn.disabled = !canPrev();
      if (nextBtn) nextBtn.disabled = !canNext();
      hostEl.querySelectorAll("[data-ov-kind]").forEach(b => {
        const on = b.dataset.ovKind === kind;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });

      paneEl.classList.remove("dragging", "cal-enter");
      paneEl.style.transition = "";
      paneEl.style.transform = "";
      paneEl.style.opacity = "";
      paneEl.style.removeProperty("--enter-x");
      paneEl.innerHTML = `
        <div class="kpi-val" style="margin-top:10px">${stats.hours}<span class="kpi-unit">小時</span></div>
        <div class="kpi-foot">${stats.count} 次活動 · ${stats.km} km · 爬升 ${stats.elevation_m.toLocaleString()} m</div>
        <div class="kpi-foot" style="margin-top:4px;opacity:0.78;font-size:0.72rem">${esc(stats.range)}（${meta.spanHint}）</div>
        ${renderPeriodGoalsHtml(list, startIso, endIso, kind)}`;

      paneEl.querySelectorAll("[data-ov-goal-cfg]").forEach(btn => {
        btn.addEventListener("click", e => {
          e.stopPropagation();
          GS.settingsModal?.open?.("goals");
        });
      });

      if (dir) {
        if (animTimer) { clearTimeout(animTimer); animTimer = null; }
        paneEl.style.setProperty("--enter-x", dir === "prev" ? "-24%" : "24%");
        void paneEl.offsetWidth;
        paneEl.classList.add("cal-enter");
        animTimer = setTimeout(() => {
          paneEl.classList.remove("cal-enter");
          paneEl.style.removeProperty("--enter-x");
        }, 260);
      }

      updateMatchHighlight(startIso);
    };

    const renderTrendChart = () => {
      const sp = trendSpecs[kind];
      const chartHtml = GS.charts ? GS.charts.renderBarChart(sp.chartId, sp.items, {
        valueKey: "hours",
        labelKey: "label",
        color: sp.color,
        unit: "小時",
        tipFormatter: sp.tipFormatter,
      }) : "";
      trendZoneEl.innerHTML = `
        <div class="chart-head-row">
          <div class="kpi-label">${esc(sp.title)}</div>
          <span class="section-sub">單位：小時</span>
        </div>
        ${chartHtml}`;

      if (GS.charts) {
        GS.charts.bindChartTips(trendZoneEl);
        const wrap = trendZoneEl.querySelector(".chart-wrap");
        if (wrap) {
          wrap._onSelect = idx => {
            const item = (sp.items || [])[idx];
            const targetOff = offsetFromTrendItem(kind, item);
            if (targetOff === null || targetOff > 0 || targetOff === offsets[kind]) return;
            offsets[kind] = targetOff;
            ssSet(KIND_META[kind].ssKey, targetOff);
            renderUpper("");
          };
        }
      }
      const { startIso } = boundsFor(kind, offsets[kind]);
      updateMatchHighlight(startIso);
    };

    const step = delta => {
      if (delta < 0 && !canPrev()) return false;
      if (delta > 0 && !canNext()) return false;
      offsets[kind] += delta;
      ssSet(KIND_META[kind].ssKey, offsets[kind]);
      renderUpper(delta < 0 ? "prev" : "next");
      return true;
    };

    hostEl.querySelectorAll("[data-ov-kind]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const nextKind = btn.dataset.ovKind;
        if (!KIND_META[nextKind] || nextKind === kind) return;
        kind = nextKind;
        ssSet("gs_sp_ov_kind", kind);
        renderUpper("");
        renderTrendChart();
      });
    });

    hostEl.querySelector('[data-ov-goal-cfg]')?.addEventListener("click", e => {
      e.stopPropagation();
      GS.settingsModal?.open?.("goals");
    });
    prevBtn?.addEventListener("click", e => {
      e.stopPropagation();
      step(-1);
    });
    nextBtn?.addEventListener("click", e => {
      e.stopPropagation();
      step(1);
    });

    let suppressClick = false;
    hostEl.addEventListener("click", e => {
      if (suppressClick) {
        e.preventDefault();
        e.stopPropagation();
        suppressClick = false;
      }
    }, true);

    bindHorizontalSwipe({
      paneEl: hostEl,
      getDragEl: () => paneEl,
      canPrev,
      canNext,
      onPrev: () => step(-1),
      onNext: () => step(1),
      shouldIgnoreTarget: t => Boolean(t && t.closest && t.closest(".ov-card-btn, .ov-mode-btn, .ov-mode-switch, [data-ov-goal-cfg], .ov-trend-zone, .chart-wrap")),
      onSuppressClick: () => {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 60);
      },
    });

    renderUpper("");
    renderTrendChart();
  }

  GS.sportOverview = { mountWindowCards };
})();
