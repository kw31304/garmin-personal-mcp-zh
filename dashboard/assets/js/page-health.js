/* Page 3: Health Trends (Sleep, Recovery & Stress, Body Composition) */
(() => {
  const GS = (window.GS = window.GS || {});
  const {
    DATA, ssGet, ssSet, esc, ico, fmtVal, fmtTeLabel,
    actLink, fitLink, saveScrollNow, jumpToCalendarDate, bindSubtabs,
  } = GS.core;
  const { renderBarChart, renderLineChart, renderDonutBreakdown, bindChartTips } = GS.charts;

  function renderHealthPage() {
    const el = document.getElementById("page-health");
    if (!el) return;
    const g = DATA.garmin;
    const sl30 = g.sleep.summary_30d;
    const thisM = g.sleep.this_month;
    const prevM = g.sleep.prev_month;
    const rec = g.recovery_30d_summary;
    const sleepDiff = (thisM.stats && prevM.stats) ? (thisM.stats.avg_hours - prevM.stats.avg_hours).toFixed(2) : null;
    const stageTotal = sl30 ? (sl30.deep_h + sl30.rem_h + sl30.light_h) : 0;
    const pct = x => stageTotal > 0 ? (x / stageTotal * 100).toFixed(1) : "0";
    const weightLatest = g.weight.length ? g.weight[g.weight.length - 1] : null;
    const vo2List = Array.isArray(g.vo2_max) ? g.vo2_max : [];
    const vo2Latest = vo2List.length ? vo2List[vo2List.length - 1] : null;
    const fa = g.fitness_age;

    const vo2Sports = [...new Set(vo2List.map(v => v.sport).filter(Boolean))];
    const vo2Palette = ["#00b4d8", "#10b981", "#f59e0b", "#818cf8"];
    let vo2ChartHtml = `<div class="empty-note">尚無資料</div>`;
    let vo2SubMeta = "";
    if (vo2List.length) {
      const vo2Vals = vo2List.map(v => Number(v.value));
      const vo2Min = Math.min(...vo2Vals), vo2Max = Math.max(...vo2Vals);
      vo2SubMeta = `（共 ${vo2List.length} 筆 ｜ 區間 ${vo2Min}–${vo2Max}）`;
      if (vo2Sports.length <= 1) {
        const vo2Items = vo2List.map(v => ({
          date: v.date,
          label: v.date.slice(2, 7),
          sport: v.sport || "VO2",
          value: v.value,
        }));
        vo2ChartHtml = renderLineChart("chart-vo2", vo2Items, [
          { key: "value", label: vo2Sports[0] || "VO2 Max", color: "#00b4d8" },
        ], "", {
          tipFormatter: d => `${d.date}（${d.sport}）：VO2 Max ${d.value}`,
        });
      } else {
        const dateMap = new Map();
        vo2List.forEach(v => {
          if (!dateMap.has(v.date)) dateMap.set(v.date, { date: v.date, label: v.date.slice(2, 7) });
          dateMap.get(v.date)[v.sport] = v.value;
        });
        const vo2Items = [...dateMap.values()].sort((a, b) => a.date.localeCompare(b.date));
        const vo2Series = vo2Sports.map((sp, i) => ({
          key: sp,
          label: sp,
          color: vo2Palette[i % vo2Palette.length],
        }));
        vo2ChartHtml = renderLineChart("chart-vo2", vo2Items, vo2Series, "");
      }
    }

    const sleepDonutItems = sl30 ? [
      { label: "深睡 Deep", pct: Number(pct(sl30.deep_h)), color: "#4f46e5", tip: `深睡：平均 ${sl30.deep_h} hr（${pct(sl30.deep_h)}%）` },
      { label: "快速動眼 REM", pct: Number(pct(sl30.rem_h)), color: "#ea580c", tip: `REM：平均 ${sl30.rem_h} hr（${pct(sl30.rem_h)}%）` },
      { label: "淺睡 Light", pct: Number(pct(sl30.light_h)), color: "#0284c7", tip: `淺睡：平均 ${sl30.light_h} hr（${pct(sl30.light_h)}%）` },
    ] : [];
    const sleepDeltaBadge = sleepDiff !== null
      ? `<span class="badge ${Number(sleepDiff) >= 0 ? "badge-green" : "badge-rose"}">${Number(sleepDiff) >= 0 ? "↑ +" : "↓ "}${sleepDiff} hr</span>`
      : "";

    el.innerHTML = `
      <div id="sub-hl-sleep" class="subpanel active">
        <div class="grid-4">
          <div class="card card-accent">
            <div class="kpi-head">
              <span class="kpi-ico-chip">${ico("moon")}</span>
              <div class="kpi-label">近 30 天平均睡眠</div>
            </div>
            <div class="kpi-val">${sl30 ? fmtVal(sl30.avg_hours, "hr") : fmtVal(null)}</div>
            <div class="kpi-foot">${sl30 ? `共 ${sl30.nights} 晚 · 平均分數 ${sl30.avg_score ?? "尚無"}` : "尚無資料"}</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-indigo">${ico("calendar")}</span>
              <div class="kpi-label">本月 vs 上月睡眠</div>
            </div>
            <div class="kpi-val">${thisM.stats ? fmtVal(thisM.stats.avg_hours, "hr") : fmtVal(null)}</div>
            <div class="kpi-foot">${sleepDeltaBadge} ${prevM.stats ? `上月 ${prevM.stats.avg_hours} hr` : "上月尚無資料"}</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-green">${ico("heart-pulse")}</span>
              <div class="kpi-label">近 30 天 HRV</div>
            </div>
            <div class="kpi-val" style="color:var(--green)">${fmtVal(rec.avg_hrv, "ms")}</div>
            <div class="kpi-foot">最新 ${rec.latest_hrv ?? "—"} ms${rec.latest_hrv_status ? ` (${esc(rec.latest_hrv_status)})` : ""} · 靜心 ${rec.avg_resting_hr ?? "—"} bpm</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-garmin">✦</span>
              <div class="kpi-label">日均步數與壓力</div>
            </div>
            <div class="kpi-val">${rec.avg_steps !== null ? rec.avg_steps.toLocaleString() : '<span style="color:var(--muted)">尚無資料</span>'}<span class="kpi-unit">${rec.avg_steps !== null ? "步" : ""}</span></div>
            <div class="kpi-foot">近 30 天平均壓力：${rec.avg_stress ?? "尚無資料"}</div>
          </div>
        </div>

        <div class="grid-2-asym" style="margin-top:16px">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">每晚睡眠時數（近 30 天）</div>
              <span class="section-sub">${esc(g.range_30d)}</span>
            </div>
            ${renderBarChart("chart-sleep-h", g.days_30, {
              valueKey: "sleep_h", labelKey: "label",
              color: d => (d.sleep_h || 0) >= 7 ? "#0d9488" : (d.sleep_h || 0) >= 6 ? "#4f46e5" : "#d97706",
              unit: "小時",
              tipFormatter: d => `${d.date}：${d.sleep_h ?? "無"} 小時（分數 ${d.sleep_score ?? "無"}）`,
            })}
          </div>
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">睡眠階段平均組成</div>
              <span class="section-sub">近 30 天</span>
            </div>
            ${sl30 ? renderDonutBreakdown("donut-sleep-stages", sleepDonutItems, "平均睡眠", `${sl30.avg_hours}h`, `分數 ${sl30.avg_score ?? "—"}`) : `<div class="empty-note">尚無資料</div>`}
          </div>
        </div>

        <div class="card" style="margin-top:16px">
          <div class="chart-head-row">
            <div class="kpi-label">睡眠分數趨勢（近 30 天）</div>
            <div class="chart-series-legend"><span><span class="cat-bar-dot" style="background:#0284c7"></span>睡眠分數</span></div>
          </div>
          ${renderLineChart("chart-sleep-score", g.days_30, [{ key: "sleep_score", label: "分數", color: "#0284c7" }], "分")}
        </div>
      </div>

      <div id="sub-hl-recovery" class="subpanel">
        ${g.epoc_summary ? `
          <div class="grid-3">
            <div class="card card-accent">
              <div class="kpi-head">
                <span class="kpi-ico-chip">${ico("heart-pulse")}</span>
                <div class="kpi-label">近 7 天 EPOC 總負荷</div>
              </div>
              <div class="kpi-val">${g.epoc_summary.load_7d}</div>
              <div class="kpi-foot">28 天總計 ${g.epoc_summary.load_28d} · 週均 ${g.epoc_summary.weekly_avg_28d}</div>
            </div>
            <div class="card">
              <div class="kpi-head">
                <span class="kpi-ico-chip tint-green">⚖</span>
                <div class="kpi-label">急慢性負荷比（ACWR）</div>
              </div>
              <div class="kpi-val" style="color:${g.epoc_summary.acwr !== null ? (g.epoc_summary.acwr > 1.5 ? "var(--rose)" : g.epoc_summary.acwr >= 0.8 ? "var(--green)" : "var(--amber)") : "var(--muted)"}">${g.epoc_summary.acwr ?? "—"}</div>
              <div class="kpi-foot">建議甜區 0.80–1.30（7日負荷 ÷ 28日週均）</div>
            </div>
            <div class="card">
              <div class="kpi-head">
                <span class="kpi-ico-chip tint-amber">⚡</span>
                <div class="kpi-label">最新單日 EPOC 負荷</div>
              </div>
              <div class="kpi-val" style="color:var(--amber)">${g.epoc_summary.latest_epoc ?? "—"}</div>
              <div class="kpi-foot">${esc(g.epoc_summary.latest_date || "—")}${g.epoc_summary.latest_te_lbl ? ` · ${esc(fmtTeLabel(g.epoc_summary.latest_te_lbl))}` : ""}</div>
            </div>
          </div>
        ` : ""}
        <div class="hl-sync-bar" id="hl-rec-sync-bar">點選或左右滑動任一圖表，所有指標將上下同步對齊同一天</div>
        <div class="hl-sync-stack">
          ${g.epoc_summary ? `
            <div class="card hl-sync-card">
              <div class="chart-head-row">
                <div class="kpi-label">每日運動負荷 EPOC（近 30 天）</div>
              </div>
              ${renderBarChart("chart-epoc-30d", g.days_30, {
                valueKey: "epoc", labelKey: "label",
                height: 156, padL: 36, padR: 12, syncGroup: "hl-recovery",
                color: d => (d.epoc || 0) >= 200 ? "#e11d48" : (d.epoc || 0) >= 100 ? "#d97706" : "#0284c7",
                unit: "EPOC",
                tipFormatter: d => `${d.date}：EPOC ${d.epoc ?? 0}（近7日累積 ${d.epoc_7d ?? 0}）`,
              })}
            </div>
            <div class="card hl-sync-card">
              <div class="chart-head-row">
                <div class="kpi-label">7 日滾動累積負荷 EPOC</div>
                <div class="chart-series-legend"><span><span class="cat-bar-dot" style="background:#7c3aed"></span>7日負荷</span></div>
              </div>
              ${renderLineChart("chart-epoc-7d", g.days_30, [{ key: "epoc_7d", label: "7日負荷", color: "#7c3aed" }], "EPOC", {
                height: 156, padL: 36, padR: 12, slotCenter: true, syncGroup: "hl-recovery",
              })}
            </div>
          ` : ""}
          <div class="card hl-sync-card">
            <div class="chart-head-row">
              <div class="kpi-label">夜間平均 HRV 與靜止心率</div>
              <div class="chart-series-legend">
                <span><span class="cat-bar-dot" style="background:#059669"></span>HRV (ms)</span>
                <span><span class="cat-bar-dot" style="background:#e11d48"></span>靜止心率</span>
              </div>
            </div>
            ${renderLineChart("chart-hrv", g.days_30, [
              { key: "hrv", label: "HRV", color: "#059669" },
              { key: "resting_hr", label: "靜止心率", color: "#e11d48" },
            ], "", { height: 156, padL: 36, padR: 12, slotCenter: true, syncGroup: "hl-recovery" })}
          </div>
          <div class="card hl-sync-card">
            <div class="chart-head-row">
              <div class="kpi-label">Body Battery 每日最高／最低</div>
              <div class="chart-series-legend">
                <span><span class="cat-bar-dot" style="background:#0284c7"></span>最高</span>
                <span><span class="cat-bar-dot" style="background:#d97706"></span>最低</span>
              </div>
            </div>
            ${renderLineChart("chart-bb", g.days_30, [
              { key: "bb_high", label: "最高", color: "#0284c7" },
              { key: "bb_low", label: "最低", color: "#d97706" },
            ], "", { height: 156, padL: 36, padR: 12, slotCenter: true, syncGroup: "hl-recovery" })}
          </div>
          <div class="card hl-sync-card">
            <div class="chart-head-row">
              <div class="kpi-label">每日壓力分數趨勢（近 30 天）</div>
              <div class="chart-series-legend"><span><span class="cat-bar-dot" style="background:#ea580c"></span>平均壓力</span></div>
            </div>
            ${renderLineChart("chart-stress", g.days_30, [{ key: "stress", label: "壓力", color: "#ea580c" }], "分", {
              height: 156, padL: 36, padR: 12, slotCenter: true, syncGroup: "hl-recovery",
            })}
          </div>
        </div>
      </div>

      <div id="sub-hl-body" class="subpanel">
        <div class="grid-3">
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-indigo">⚖</span>
              <div class="kpi-label">體重與體脂（最新）</div>
            </div>
            <div class="kpi-val">${weightLatest ? fmtVal(weightLatest.kg, "kg") : fmtVal(null)}</div>
            <div class="kpi-foot">${weightLatest ? `${esc(weightLatest.date)} · BMI ${weightLatest.bmi ?? "—"} · 體脂 ${weightLatest.body_fat_pct ?? "—"}%` : "尚無資料"}</div>
          </div>
          <div class="card card-accent">
            <div class="kpi-head">
              <span class="kpi-ico-chip">${ico("heart-pulse")}</span>
              <div class="kpi-label">VO2 Max 最大攝氧量</div>
            </div>
            <div class="kpi-val">${vo2Latest ? fmtVal(vo2Latest.value, "") : fmtVal(null)}</div>
            <div class="kpi-foot">${vo2Latest ? `${esc(vo2Latest.date)} · ${esc(vo2Latest.sport)}（共 ${g.vo2_max.length} 筆）` : "尚無資料"}</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-green">✦</span>
              <div class="kpi-label">Garmin 體能年齡</div>
            </div>
            <div class="kpi-val" style="color:var(--green)">${fa && fa.fitness_age !== null ? fmtVal(fa.fitness_age, "歲") : fmtVal(null)}</div>
            <div class="kpi-foot">${fa ? `實際年齡 ${fa.chronological_age ?? "—"} 歲 · 目標 ${fa.achievable_age ?? "—"} 歲` : "尚無資料"}</div>
          </div>
        </div>
        <div class="grid-2" style="margin-top:16px">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">VO2 Max 歷史趨勢</div>
              <span class="section-sub">${esc(vo2SubMeta)}</span>
            </div>
            ${vo2ChartHtml}
            ${vo2List.length ? `<div class="vo2-match" id="vo2-strava-match"></div>` : ""}
          </div>
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">每日步數趨勢（近 30 天）</div>
              <span class="section-sub">達標綠 · 一般藍</span>
            </div>
            ${renderBarChart("chart-steps", g.days_30, {
              valueKey: "steps", labelKey: "label",
              color: d => (d.steps || 0) >= (d.step_goal || 8000) ? "#0d9488" : "#0284c7",
              unit: "步",
              tipFormatter: d => `${d.date}：${(d.steps ?? 0).toLocaleString()} 步（目標 ${(d.step_goal ?? 0).toLocaleString()}）`,
            })}
          </div>
        </div>
      </div>
    `;
    bindChartTips(el);
    const recSyncBar = el.querySelector("#hl-rec-sync-bar");
    const recWraps = [...el.querySelectorAll('.chart-wrap[data-sync-group="hl-recovery"]')];
    if (recSyncBar && recWraps.length && Array.isArray(g.days_30) && g.days_30.length) {
      let lastSyncIdx = -1;
      const updateRecSyncBar = idx => {
        if (idx === lastSyncIdx || idx < 0 || idx >= g.days_30.length) return;
        lastSyncIdx = idx;
        const d = g.days_30[idx];
        const chips = [];
        if (g.epoc_summary) {
          chips.push(`<span class="hl-sync-chip">EPOC <strong>${d.epoc ?? 0}</strong></span>`);
          chips.push(`<span class="hl-sync-chip">7日 <strong>${d.epoc_7d ?? 0}</strong></span>`);
        }
        chips.push(`<span class="hl-sync-chip">HRV <strong>${d.hrv !== null && d.hrv !== undefined ? `${d.hrv} ms` : "—"}</strong></span>`);
        chips.push(`<span class="hl-sync-chip">靜心 <strong>${d.resting_hr !== null && d.resting_hr !== undefined ? `${d.resting_hr} bpm` : "—"}</strong></span>`);
        chips.push(`<span class="hl-sync-chip">BB <strong>${(d.bb_high !== null && d.bb_high !== undefined) || (d.bb_low !== null && d.bb_low !== undefined) ? `${d.bb_low ?? "—"}–${d.bb_high ?? "—"}` : "—"}</strong></span>`);
        chips.push(`<span class="hl-sync-chip">壓力 <strong>${d.stress !== null && d.stress !== undefined ? d.stress : "—"}</strong></span>`);
        recSyncBar.innerHTML = `<span class="hl-sync-date">${esc(d.date || "")}</span><div class="hl-sync-chips">${chips.join("")}</div>`;
      };
      recWraps.forEach(w => {
        w._onSelect = idx => updateRecSyncBar(idx);
      });
      if (typeof recWraps[0]._activateIdx === "function") {
        recWraps[0]._activateIdx(g.days_30.length - 1);
      }
    }
    if (vo2List.length) {
      const vo2Wrap = el.querySelector("#chart-vo2");
      const matchEl = el.querySelector("#vo2-strava-match");
      let lastMatchedDate = "";
      const renderVo2Match = dIso => {
        if (!matchEl || !dIso || dIso === lastMatchedDate) return;
        lastMatchedDate = dIso;
        ssSet("gs_vo2_date", dIso);
        const acts = (DATA.strava && DATA.strava.calendar_by_date && DATA.strava.calendar_by_date[dIso]) || [];
        const itemsHtml = acts.length
          ? acts.map(a => `
              <div class="vo2-match-item">
                <div class="vo2-match-row">
                  <span class="badge badge-strava">${esc(a.type)}</span>
                  <span>${actLink(a)}${fitLink(a)}</span>
                </div>
                <div class="vo2-match-meta">${a.distance_km} km · ${esc(a.moving_time)} · 爬升 ${a.elevation_gain_m} m${a.avg_hr ? ` · ${Math.round(a.avg_hr)} bpm` : ""}${a.avg_watts ? ` · ${Math.round(a.avg_watts)} W` : ""}</div>
              </div>`).join("")
          : `<div class="vo2-match-meta">${esc(dIso)}：當日無對應 Strava 運動紀錄</div>`;

        matchEl.innerHTML = `
          ${itemsHtml}
          <div class="vo2-match-actions">
            <button type="button" class="btn btn-sm" id="vo2-jump-cal">${ico("calendar", "ico ico-sm")} 在日曆中檢視</button>
            ${acts.length ? `<button type="button" class="btn btn-sm" id="vo2-jump-hist">${ico("bike", "ico ico-sm")} 在活動清單中檢視</button>` : ""}
          </div>
        `;
        matchEl.querySelector("#vo2-jump-cal")?.addEventListener("click", () => jumpToCalendarDate(dIso, "health"));
        matchEl.querySelector("#vo2-jump-hist")?.addEventListener("click", () => {
          saveScrollNow("health");
          ssSet("gs_subtab_sport", "sp-history");
          ssSet("gs_hist_year", dIso.slice(0, 4));
          ssSet("gs_hist_month", dIso.slice(5, 7));
          ssSet("gs_hist_q", dIso);
          ssSet("gs_hist_page", "1");
          ssSet("gs_scroll_sport_sp-history", 0);
          if (typeof GS.navigate === "function") {
            GS.navigate("sport.html", "sport");
          } else {
            location.href = "sport.html";
          }
        });
      };

      if (vo2Wrap) {
        vo2Wrap._onSelect = (_idx, dIso) => {
          if (dIso) renderVo2Match(dIso);
        };
      }
      const savedVo2Date = ssGet("gs_vo2_date");
      const ptsEls = vo2Wrap ? [...vo2Wrap.querySelectorAll(".svg-pt")] : [];
      const matchPtIdx = savedVo2Date ? ptsEls.findIndex(p => p.dataset.date === savedVo2Date) : -1;
      const initPtIdx = matchPtIdx >= 0 ? matchPtIdx : Math.max(0, ptsEls.length - 1);
      if (vo2Wrap && typeof vo2Wrap._activateIdx === "function" && ptsEls.length) {
        vo2Wrap._activateIdx(initPtIdx);
      } else {
        const fallbackDate = (savedVo2Date && vo2List.some(v => v.date === savedVo2Date))
          ? savedVo2Date
          : vo2List[vo2List.length - 1].date;
        renderVo2Match(fallbackDate);
      }
    }
    bindSubtabs(el, [
      { id: "hl-sleep", label: "睡眠分析", icon: "moon" },
      { id: "hl-recovery", label: "恢復與壓力", icon: "heart-pulse" },
      { id: "hl-body", label: "步數與身體組成", icon: "footprints" },
    ]);
  }

  GS.pages.health = renderHealthPage;
})();
