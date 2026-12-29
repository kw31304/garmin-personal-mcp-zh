/* 運動統計「總覽里程碑」整合週／月／年切換與左右滑動統計卡片 */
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
      ? "近 1 週（本週）"
      : (offset === -1 ? "上週" : `前 ${Math.abs(offset)} 週`);
    return { startIso: fmtLocalIso(mon), endIso: fmtLocalIso(sun), title };
  }

  function getMonthBounds(offset) {
    const now = new Date();
    const mStart = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const mEnd = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0);
    const title = offset === 0
      ? "近 1 個月（本月）"
      : `${mStart.getFullYear()} 年 ${mStart.getMonth() + 1} 月`;
    return { startIso: fmtLocalIso(mStart), endIso: fmtLocalIso(mEnd), title };
  }

  function getYearBounds(offset) {
    const yr = new Date().getFullYear() + offset;
    const title = offset === 0 ? `本年度（${yr} 年）` : `${yr} 年`;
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

  function renderPeriodGoalsHtml(acts, startIso, endIso, periodKind) {
    const allGoals = GS.settingsModal?.getSportGoals?.() || [];
    const matched = allGoals.filter(g => g && g.period === periodKind);
    const metaLabel = KIND_META[periodKind]?.label || "";
    if (!matched.length) {
      return `
        <div class="ov-goal-empty">
          <span>尚未設定${esc(metaLabel)}運動目標</span>
          <button type="button" class="btn btn-sm" data-ov-goal-cfg="1">＋ 設定目標</button>
        </div>`;
    }
    const fmtSpec = GS.settingsModal?.formatGoalSpec;
    const rows = matched.map(g => {
      const f = fmtSpec ? fmtSpec(g) : { sportLabel: g.sport, metricLabel: g.metric, unit: "", tgtText: String(g.target) };
      const actual = computeGoalActual(acts, startIso, endIso, g);
      const target = Math.max(0.0001, Number(g.target || 0));
      const pct = Math.round((actual / target) * 100);
      const barW = Math.min(100, Math.max(actual > 0 ? 3 : 0, pct));
      const hit = actual >= target;
      const actText = (g.metric === "elevation_m" || g.metric === "count")
        ? Math.round(actual).toLocaleString()
        : (Math.round(actual * 10) / 10).toLocaleString();
      return `
        <div class="ov-goal-row">
          <div class="ov-goal-head">
            <span class="ov-goal-title">${esc(f.sportLabel)} · ${esc(f.metricLabel)}</span>
            <span class="ov-goal-stat${hit ? " is-hit" : ""}"><strong>${esc(actText)}</strong> / ${esc(f.tgtText)} ${esc(f.unit)}（${pct}%${hit ? " 已達標 ✓" : ""}）</span>
          </div>
          <div class="ov-goal-track"><div class="ov-goal-fill${hit ? " is-hit" : ""}" style="width:${barW}%"></div></div>
        </div>`;
    }).join("");
    return `<div class="ov-goals-wrap">${rows}</div>`;
  }

  function mountWindowCards(container, acts, earliestDate) {
    if (!container) return;
    const list = Array.isArray(acts) ? acts : [];
    const minIso = parseIsoDate(earliestDate) ? String(earliestDate).slice(0, 10) : "";
    container.innerHTML = `<div class="card ov-swipe-card" id="ov-window-card"></div>`;
    const hostEl = container.querySelector("#ov-window-card");
    if (!hostEl) return;

    const savedKind = ssGet("gs_sp_ov_kind");
    let kind = KIND_META[savedKind] ? savedKind : "week";
    const offsets = {
      week: Math.min(0, Number(ssGet(KIND_META.week.ssKey) || 0) || 0),
      month: Math.min(0, Number(ssGet(KIND_META.month.ssKey) || 0) || 0),
      year: Math.min(0, Number(ssGet(KIND_META.year.ssKey) || 0) || 0),
    };

    const canPrev = () => !minIso || boundsFor(kind, offsets[kind]).startIso > minIso;
    const canNext = () => offsets[kind] < 0;

    let suppressClick = false;
    const render = (dir = "") => {
      const meta = KIND_META[kind];
      const off = offsets[kind];
      const { startIso, endIso, title } = boundsFor(kind, off);
      const stats = computeWindowStats(list, startIso, endIso);
      const switchHtml = KIND_ORDER.map(k => `
        <button type="button" class="ov-mode-btn${kind === k ? " active" : ""}" data-ov-kind="${k}" aria-pressed="${kind === k ? "true" : "false"}">${KIND_META[k].label}</button>`
      ).join("");

      hostEl.innerHTML = `
        <div class="ov-card-head">
          <div class="kpi-head" style="margin-bottom:0">
            <span class="kpi-ico-chip tint-strava">${ico(meta.icon)}</span>
            <div class="kpi-label">${esc(title)}</div>
          </div>
          <div class="ov-card-controls">
            <div class="ov-mode-switch" role="group" aria-label="切換統計週期">${switchHtml}</div>
            <div class="ov-card-nav">
              <button type="button" class="ov-card-btn" data-ov-goal-cfg="1" title="設定運動目標" aria-label="設定運動目標">${ico("sliders")}</button>
              <button type="button" class="ov-card-btn" data-ov-act="prev" ${canPrev() ? "" : "disabled"} aria-label="上一期">${ico("chevron-left")}</button>
              <button type="button" class="ov-card-btn" data-ov-act="next" ${canNext() ? "" : "disabled"} aria-label="下一期">${ico("chevron-right")}</button>
            </div>
          </div>
        </div>
        <div class="ov-card-pane${dir ? " cal-enter" : ""}" style="${dir ? `--enter-x:${dir === "prev" ? "-24%" : "24%"}` : ""}">
          <div class="kpi-val" style="margin-top:10px">${stats.hours}<span class="kpi-unit">小時</span></div>
          <div class="kpi-foot">${stats.count} 次活動 · ${stats.km} km · 爬升 ${stats.elevation_m.toLocaleString()} m</div>
          <div class="kpi-foot" style="margin-top:4px;opacity:0.78;font-size:0.72rem">${esc(stats.range)}（${meta.spanHint}）</div>
          ${renderPeriodGoalsHtml(list, startIso, endIso, kind)}
        </div>`;

      const pane = hostEl.querySelector(".ov-card-pane");
      if (dir && pane) {
        setTimeout(() => pane.classList.remove("cal-enter"), 260);
      }

      const step = delta => {
        if (delta < 0 && !canPrev()) return false;
        if (delta > 0 && !canNext()) return false;
        offsets[kind] += delta;
        ssSet(meta.ssKey, offsets[kind]);
        render(delta < 0 ? "prev" : "next");
        return true;
      };

      hostEl.querySelectorAll("[data-ov-kind]").forEach(btn => {
        btn.addEventListener("click", e => {
          e.stopPropagation();
          const nextKind = btn.dataset.ovKind;
          if (!KIND_META[nextKind] || nextKind === kind) return;
          kind = nextKind;
          ssSet("gs_sp_ov_kind", kind);
          render();
        });
      });

      hostEl.querySelectorAll("[data-ov-goal-cfg]").forEach(btn => {
        btn.addEventListener("click", e => {
          e.stopPropagation();
          GS.settingsModal?.open?.("goals");
        });
      });

      hostEl.querySelector('[data-ov-act="prev"]')?.addEventListener("click", e => {
        e.stopPropagation();
        step(-1);
      });
      hostEl.querySelector('[data-ov-act="next"]')?.addEventListener("click", e => {
        e.stopPropagation();
        step(1);
      });

      if (typeof hostEl._unbindSwipe === "function") hostEl._unbindSwipe();
      hostEl._unbindSwipe = bindHorizontalSwipe({
        paneEl: hostEl,
        getDragEl: () => hostEl.querySelector(".ov-card-pane"),
        canPrev,
        canNext,
        onPrev: () => step(-1),
        onNext: () => step(1),
        shouldIgnoreTarget: t => Boolean(t && t.closest && t.closest(".ov-card-btn, .ov-mode-btn, .ov-mode-switch, [data-ov-goal-cfg]")),
        onSuppressClick: () => {
          suppressClick = true;
          setTimeout(() => { suppressClick = false; }, 60);
        },
      });
    };

    hostEl.addEventListener("click", e => {
      if (suppressClick) {
        e.preventDefault();
        e.stopPropagation();
        suppressClick = false;
      }
    }, true);

    render();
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

  function mountTrendHoursCard(cardEl, stravaData, allActs) {
    if (!cardEl || !GS.charts) return;
    const { renderBarChart, bindChartTips } = GS.charts;
    const s = stravaData || {};
    const yearly = buildYearlyTrend(allActs);
    const specs = {
      week: {
        title: "每週總運動時數（近 12 週）",
        chartId: "chart-weekly",
        items: s.weekly_12 || [],
        color: "#0d9488",
        tipFormatter: d => `${d.week_start} 週：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
      },
      month: {
        title: "每月總運動時數（近 12 個月）",
        chartId: "chart-monthly",
        items: s.monthly_12 || [],
        color: "#ea580c",
        tipFormatter: d => `${d.month}：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
      },
      year: {
        title: "每年總運動時數（歷年累計）",
        chartId: "chart-yearly",
        items: yearly,
        color: "#4f46e5",
        tipFormatter: d => `${d.year} 年：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
      },
    };
    const saved = ssGet("gs_sp_trend_kind");
    let kind = specs[saved] ? saved : "week";

    const render = () => {
      const sp = specs[kind];
      const allGoals = GS.settingsModal?.getSportGoals?.() || [];
      const hrGoal = allGoals.find(g => g && g.period === kind && g.metric === "hours" && (!g.sport || g.sport === "ALL"));
      const switchHtml = KIND_ORDER.map(k => `
        <button type="button" class="ov-mode-btn${kind === k ? " active" : ""}" data-tr-kind="${k}" aria-pressed="${kind === k ? "true" : "false"}">${KIND_META[k].label}</button>`
      ).join("");
      cardEl.innerHTML = `
        <div class="chart-head-row">
          <div class="kpi-label">${esc(sp.title)}</div>
          <div class="ov-card-controls">
            <span class="section-sub">單位：小時</span>
            <div class="ov-mode-switch" role="group" aria-label="切換運動時數週期">${switchHtml}</div>
          </div>
        </div>
        ${renderBarChart(sp.chartId, sp.items, {
          valueKey: "hours",
          labelKey: "label",
          color: sp.color,
          unit: "小時",
          targetLine: hrGoal ? { value: hrGoal.target, label: `目標 ${hrGoal.target} 小時`, color: "#10b981" } : null,
          tipFormatter: sp.tipFormatter,
        })}`;
      bindChartTips(cardEl);
      cardEl.querySelectorAll("[data-tr-kind]").forEach(btn => {
        btn.addEventListener("click", () => {
          const next = btn.dataset.trKind;
          if (!specs[next] || next === kind) return;
          kind = next;
          ssSet("gs_sp_trend_kind", kind);
          render();
        });
      });
    };

    render();
  }

  GS.sportOverview = { mountWindowCards, mountTrendHoursCard };
})();
