/* 運動統計「總覽與趨勢」週／月／年切換、運動目標圓環進度與多指標趨勢圖表模組 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico, ssGet, ssSet } = GS.core;
  const { bindHorizontalSwipe } = GS.swipe;
  const {
    KIND_META,
    KIND_ORDER,
    TREND_METRIC_META,
    TREND_METRIC_ORDER,
    TREND_BAR_COUNT,
    parseIsoDate,
    boundsFor,
    computeWindowStats,
    computeGoalActual,
    offsetFromTrendItem,
    buildTrendItems,
    formatTrendRangeLabel,
  } = GS.sportOverviewData;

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

  function mountWindowCards(container, acts, earliestDate, stravaData, opts) {
    if (!container) return;
    const list = Array.isArray(acts) ? acts : [];
    const minIso = parseIsoDate(earliestDate) ? String(earliestDate).slice(0, 10) : "";

    const trendMeta = {
      week: { prefix: "每週運動", chartId: "chart-weekly", color: "#0d9488", matchFn: (d, startIso) => d.week_start === startIso },
      month: { prefix: "每月運動", chartId: "chart-monthly", color: "#ea580c", matchFn: (d, startIso) => d.month === startIso.slice(0, 7) },
      year: { prefix: "每年運動", chartId: "chart-yearly", color: "#4f46e5", matchFn: (d, startIso) => String(d.year) === startIso.slice(0, 4) },
    };

    const savedKind = ssGet("gs_sp_ov_kind");
    let kind = KIND_META[savedKind] ? savedKind : "week";
    const savedMetric = ssGet("gs_sp_ov_metric");
    let metricKey = TREND_METRIC_META[savedMetric] ? savedMetric : "hours";

    const offsets = {
      week: Math.min(0, Number(ssGet(KIND_META.week.ssKey) || 0) || 0),
      month: Math.min(0, Number(ssGet(KIND_META.month.ssKey) || 0) || 0),
      year: Math.min(0, Number(ssGet(KIND_META.year.ssKey) || 0) || 0),
    };
    const chartEndOffsets = { week: 0, month: 0, year: 0 };

    const syncChartWindowToOffset = k => {
      const off = offsets[k];
      const prevEnd = chartEndOffsets[k];
      let nextEnd = prevEnd;
      if (off < nextEnd - TREND_BAR_COUNT + 1) nextEnd = off + TREND_BAR_COUNT - 1;
      if (off > nextEnd) nextEnd = off;
      nextEnd = Math.min(0, nextEnd);
      chartEndOffsets[k] = nextEnd;
      return nextEnd !== prevEnd;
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
              <button type="button" class="ov-card-btn" data-ov-act="today" title="回到今日" aria-label="回到今日">${ico("rotate-ccw")}</button>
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
    const todayBtn = container.querySelector('[data-ov-act="today"]');
    const prevBtn = container.querySelector('[data-ov-act="prev"]');
    const nextBtn = container.querySelector('[data-ov-act="next"]');
    const paneEl = container.querySelector("#ov-card-pane");
    const trendZoneEl = container.querySelector("#ov-trend-zone");
    if (!hostEl || !paneEl || !trendZoneEl) return;

    let animTimer = null;
    let activeTrendItems = [];

    const updateMatchHighlight = (startIso, syncActive = false) => {
      const tm = trendMeta[kind];
      const matchIdx = activeTrendItems.findIndex(d => tm.matchFn(d, startIso));
      trendZoneEl.querySelectorAll(".svg-pt").forEach((pt, idx) => {
        pt.classList.toggle("is-period-match", idx === matchIdx);
      });
      if (syncActive) {
        const wrap = trendZoneEl.querySelector(".chart-wrap");
        const svg = wrap && wrap.querySelector(".chart-svg");
        if (wrap && svg && svg.classList.contains("has-active")) {
          if (matchIdx >= 0 && typeof wrap._activateIdx === "function") {
            wrap._activateIdx(matchIdx, { skipSelect: true });
          } else if (typeof wrap._resetTip === "function") {
            wrap._resetTip();
          }
        }
      }
    };

    const renderUpper = (dir = "", syncActive = false) => {
      const meta = KIND_META[kind];
      const { startIso, endIso, title } = boundsFor(kind, offsets[kind]);
      const stats = computeWindowStats(list, startIso, endIso);

      if (headIcoEl) headIcoEl.innerHTML = ico(meta.icon);
      if (headTitleEl) headTitleEl.textContent = title;
      if (todayBtn) todayBtn.disabled = !canNext();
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
        <div class="ov-stat-grid">
          <button type="button" class="ov-stat-card" data-ov-drill="1" title="查看當期活動清單（運動時數）" aria-label="運動時數 ${stats.hours} 小時，查看當期活動清單">
            <span class="kpi-ico-chip tint-garmin">${ico("clock")}</span>
            <div class="ov-stat-val"><strong>${stats.hours}</strong><span>小時</span></div>
          </button>
          <button type="button" class="ov-stat-card" data-ov-drill="1" title="查看當期活動清單（運動距離）" aria-label="運動距離 ${stats.km} 公里，查看當期活動清單">
            <span class="kpi-ico-chip tint-strava">${ico("route")}</span>
            <div class="ov-stat-val"><strong>${stats.km}</strong><span>km</span></div>
          </button>
          <button type="button" class="ov-stat-card" data-ov-drill="1" title="查看當期活動清單（總爬升）" aria-label="總爬升 ${stats.elevation_m.toLocaleString()} 公尺，查看當期活動清單">
            <span class="kpi-ico-chip tint-amber">${ico("mountain")}</span>
            <div class="ov-stat-val"><strong>${stats.elevation_m.toLocaleString()}</strong><span>m</span></div>
          </button>
          <button type="button" class="ov-stat-card" data-ov-drill="1" title="查看當期活動清單（活動次數）" aria-label="活動次數 ${stats.count} 次，查看當期活動清單">
            <span class="kpi-ico-chip tint-green">${ico("hash")}</span>
            <div class="ov-stat-val"><strong>${stats.count}</strong><span>次</span></div>
          </button>
        </div>
        ${renderPeriodGoalsHtml(list, startIso, endIso, kind)}`;

      paneEl.querySelectorAll("[data-ov-drill]").forEach(btn => {
        btn.addEventListener("click", e => {
          e.stopPropagation();
          if (typeof opts?.onSelectPeriod === "function") {
            opts.onSelectPeriod({ kind, offset: offsets[kind], startIso, endIso, title });
          }
        });
      });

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

      updateMatchHighlight(startIso, syncActive);
    };

    const renderTrendChart = (restoreActive = false) => {
      const tm = trendMeta[kind];
      const mm = TREND_METRIC_META[metricKey] || TREND_METRIC_META.hours;
      activeTrendItems = buildTrendItems(kind, list, chartEndOffsets[kind], stravaData);
      const vals = activeTrendItems.map(d => Number(d[metricKey] || 0));
      const avgVal = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      const avgStr = metricKey === "elevation_m"
        ? Math.round(avgVal).toLocaleString()
        : (metricKey === "hours" ? avgVal.toFixed(2) : avgVal.toFixed(1));
      const avgLabel = kind === "week" ? "週平均" : (kind === "month" ? "月平均" : "年平均");

      const refLines = [];
      if (avgVal > 0) {
        refLines.push({
          value: avgVal,
          label: `${avgLabel} ${avgStr} ${mm.unit}`,
          color: "var(--muted)",
          dash: "5 4",
          align: "start",
        });
      }
      const goalMetric = metricKey === "km" ? "distance_km" : metricKey;
      const goalColors = ["#10b981", "#0284c7", "#d97706"];
      const allGoals = GS.settingsModal?.getSportGoals?.() || [];
      const matchingGoals = allGoals.filter(g => g && g.period === kind && g.metric === goalMetric && Number(g.target) > 0);
      const fmtSpec = GS.settingsModal?.formatGoalSpec;
      matchingGoals.forEach((g, idx) => {
        const f = fmtSpec ? fmtSpec(g) : { sportLabel: g.sport, tgtText: String(g.target), unit: mm.unit };
        const shortSport = String(f.sportLabel || "").replace(/（.*?）/g, "").replace(/\s*\(.*?\)/g, "").trim();
        refLines.push({
          value: Number(g.target),
          label: `${shortSport ? `${shortSport} ` : ""}目標 ${f.tgtText} ${f.unit}`,
          color: goalColors[idx % goalColors.length],
          dash: "4 3",
          align: "end",
        });
      });

      const maxVal = Math.max(...vals, ...refLines.map(r => r.value * 1.08), 1);
      const padL = maxVal >= 10000 ? 48 : (maxVal >= 1000 ? 42 : 36);
      const rangeLbl = formatTrendRangeLabel(kind, activeTrendItems);
      const titleText = `${tm.prefix}${mm.noun}${rangeLbl ? `（${rangeLbl}）` : ""}`;

      const chartHtml = GS.charts ? GS.charts.renderBarChart(tm.chartId, activeTrendItems, {
        valueKey: metricKey,
        labelKey: "label",
        color: tm.color,
        unit: mm.unit,
        padL,
        fixedTip: true,
        refLines,
        avgFormatter: () => (vals.length ? `${avgLabel}：${avgStr} ${mm.unit}` : `${avgLabel}：—`),
        tipFormatter: d => {
          const head = kind === "week" ? `${d.week_start} 週` : (kind === "month" ? d.month : `${d.year} 年`);
          return `${head}：${d.hours} 小時｜${d.km} km｜爬升 ${Math.round(d.elevation_m || 0).toLocaleString()} m（${d.count} 次）`;
        },
      }) : "";

      const metricBtns = TREND_METRIC_ORDER.map(mk => {
        const on = mk === metricKey;
        return `<button type="button" class="ov-mode-btn${on ? " active" : ""}" data-ov-metric="${mk}" aria-pressed="${on ? "true" : "false"}">${TREND_METRIC_META[mk].label}</button>`;
      }).join("");

      trendZoneEl.innerHTML = `
        <div class="chart-head-row">
          <div class="kpi-label">${esc(titleText)}</div>
          <div class="ov-mode-switch" role="group" aria-label="切換圖表指標">${metricBtns}</div>
        </div>
        ${chartHtml}`;

      trendZoneEl.querySelectorAll("[data-ov-metric]").forEach(btn => {
        btn.addEventListener("click", e => {
          e.stopPropagation();
          const nextMetric = btn.dataset.ovMetric;
          if (!TREND_METRIC_META[nextMetric] || nextMetric === metricKey) return;
          const wasActive = Boolean(trendZoneEl.querySelector(".chart-svg.has-active"));
          metricKey = nextMetric;
          ssSet("gs_sp_ov_metric", metricKey);
          renderTrendChart(wasActive);
        });
      });

      if (GS.charts) {
        GS.charts.bindChartTips(trendZoneEl);
        const wrap = trendZoneEl.querySelector(".chart-wrap");
        if (wrap) {
          wrap._onSelect = idx => {
            const targetOff = offsetFromTrendItem(kind, activeTrendItems[idx]);
            if (targetOff === null || targetOff > 0 || targetOff === offsets[kind]) return;
            offsets[kind] = targetOff;
            ssSet(KIND_META[kind].ssKey, targetOff);
            renderUpper("");
          };
        }
      }
      const { startIso } = boundsFor(kind, offsets[kind]);
      updateMatchHighlight(startIso);
      if (restoreActive) {
        const matchIdx = activeTrendItems.findIndex(d => tm.matchFn(d, startIso));
        const wrap = trendZoneEl.querySelector(".chart-wrap");
        if (wrap && matchIdx >= 0 && typeof wrap._activateIdx === "function") {
          wrap._activateIdx(matchIdx, { skipSelect: true });
        }
      }
    };

    const step = delta => {
      if (delta < 0 && !canPrev()) return false;
      if (delta > 0 && !canNext()) return false;
      const wasActive = Boolean(trendZoneEl.querySelector(".chart-svg.has-active"));
      offsets[kind] += delta;
      ssSet(KIND_META[kind].ssKey, offsets[kind]);
      const rangeChanged = syncChartWindowToOffset(kind);
      renderUpper(delta < 0 ? "prev" : "next", true);
      if (rangeChanged) renderTrendChart(wasActive);
      return true;
    };

    const goToday = () => {
      if (!canNext()) return false;
      const wasActive = Boolean(trendZoneEl.querySelector(".chart-svg.has-active"));
      offsets[kind] = 0;
      ssSet(KIND_META[kind].ssKey, 0);
      const rangeChanged = syncChartWindowToOffset(kind);
      renderUpper("next", true);
      if (rangeChanged) renderTrendChart(wasActive);
      return true;
    };

    hostEl.querySelectorAll("[data-ov-kind]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const nextKind = btn.dataset.ovKind;
        if (!KIND_META[nextKind] || nextKind === kind) return;
        kind = nextKind;
        ssSet("gs_sp_ov_kind", kind);
        syncChartWindowToOffset(kind);
        renderUpper("");
        renderTrendChart();
      });
    });

    todayBtn?.addEventListener("click", e => {
      e.stopPropagation();
      goToday();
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

    syncChartWindowToOffset(kind);
    renderUpper("");
    renderTrendChart();
  }

  GS.sportOverview = { mountWindowCards };
})();
