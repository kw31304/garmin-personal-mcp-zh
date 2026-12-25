/* 健康趨勢：歐姆龍體組成分析圖表、匯入工具與量測明細模組 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, ssGet, ssSet, esc, ico, fmtVal } = GS.core;
  const { renderBarChart, renderLineChart, bindChartTips } = GS.charts;

  const METRIC_SPECS = {
    weight: {
      label: "體重",
      unit: "kg",
      series: [{ key: "weight_kg", label: "體重", color: "#fc5200" }],
      fmtTip: r => `${r.measured_at}：${r.weight_kg} kg${r.body_fat_pct != null ? ` · 體脂 ${r.body_fat_pct}%` : ""}${r.skeletal_muscle_pct != null ? ` · 骨骼肌 ${r.skeletal_muscle_pct}%` : ""}${r.bmi != null ? ` · BMI ${r.bmi}` : ""}`,
    },
    comp: {
      label: "體脂／骨骼肌",
      unit: "%",
      series: [
        { key: "body_fat_pct", label: "體脂率", color: "#ea580c" },
        { key: "skeletal_muscle_pct", label: "骨骼肌率", color: "#059669" },
      ],
      fmtTip: r => `${r.measured_at}：體脂 ${r.body_fat_pct ?? "—"}%${r.body_fat_kg != null ? ` (${r.body_fat_kg}kg)` : ""} · 骨骼肌 ${r.skeletal_muscle_pct ?? "—"}%${r.skeletal_muscle_kg != null ? ` (${r.skeletal_muscle_kg}kg)` : ""}`,
    },
    vfat: {
      label: "內臟脂肪",
      unit: "",
      series: [{ key: "visceral_fat", label: "內臟脂肪程度", color: "#d97706" }],
      fmtTip: r => `${r.measured_at}：內臟脂肪 ${r.visceral_fat ?? "—"} · 體重 ${r.weight_kg} kg`,
    },
    age: {
      label: "身體年齡",
      unit: "歲",
      series: [{ key: "body_age", label: "身體年齡", color: "#4f46e5" }],
      fmtTip: r => `${r.measured_at}：身體年齡 ${r.body_age ?? "—"} 歲 · 體脂 ${r.body_fat_pct ?? "—"}%`,
    },
    bmr: {
      label: "基礎代謝",
      unit: "kcal",
      series: [{ key: "bmr_kcal", label: "基礎代謝", color: "#0284c7" }],
      fmtTip: r => `${r.measured_at}：基礎代謝 ${r.bmr_kcal ?? "—"} kcal · 骨骼肌 ${r.skeletal_muscle_pct ?? "—"}%`,
    },
  };

  function getBodySource(g) {
    const bc = (g && g.body_comp) || {};
    const records = Array.isArray(bc.records) ? bc.records : [];
    const daily = Array.isArray(bc.daily) ? bc.daily : [];
    if (records.length) {
      return { isOmron: true, count: records.length, range: bc.range || "", models: bc.models || [], records, daily, latest: bc.latest || records[records.length - 1] };
    }
    const gWeights = Array.isArray(g && g.weight) ? g.weight : [];
    const mapped = gWeights.map(w => ({
      measured_at: w.date,
      date: w.date,
      weight_kg: w.kg,
      bmi: w.bmi,
      body_fat_pct: w.body_fat_pct,
    }));
    return {
      isOmron: false,
      count: mapped.length,
      range: mapped.length ? `${mapped[0].date} ~ ${mapped[mapped.length - 1].date}` : "",
      models: [],
      records: mapped,
      daily: mapped,
      latest: mapped.length ? mapped[mapped.length - 1] : null,
    };
  }

  function filterByRange(rows, rangeKey) {
    if (!rows.length || rangeKey === "all") return rows;
    const latestDate = rows[rows.length - 1].date;
    const ref = new Date(`${latestDate}T00:00:00`);
    if (Number.isNaN(ref.getTime())) return rows;
    const days = rangeKey === "3m" ? 90 : 365;
    ref.setDate(ref.getDate() - days);
    const cutoff = ref.toISOString().slice(0, 10);
    const sliced = rows.filter(r => r.date >= cutoff);
    return sliced.length >= 2 ? sliced : rows;
  }

  function renderOmronRecordsRows(records, showAll) {
    if (!records.length) return "";
    const desc = [...records].reverse();
    const shown = showAll ? desc : desc.slice(0, 8);
    const rowsHtml = shown.map(r => {
      const subParts = [
        r.body_fat_pct != null ? `體脂 ${r.body_fat_pct}%${r.body_fat_kg != null ? `(${r.body_fat_kg}kg)` : ""}` : null,
        r.skeletal_muscle_pct != null ? `骨骼肌 ${r.skeletal_muscle_pct}%${r.skeletal_muscle_kg != null ? `(${r.skeletal_muscle_kg}kg)` : ""}` : null,
        r.visceral_fat != null ? `內臟 ${r.visceral_fat}` : null,
        r.bmr_kcal != null ? `BMR ${r.bmr_kcal}` : null,
        r.body_age != null ? `${r.body_age}歲` : null,
      ].filter(Boolean).join(" · ");
      return `
        <div class="body-rec-row">
          <div class="body-rec-top">
            <span class="body-rec-dt">${esc(r.measured_at)}</span>
            <strong class="body-rec-wt">${r.weight_kg} kg${r.bmi != null ? ` <small>BMI ${r.bmi}</small>` : ""}</strong>
          </div>
          ${subParts ? `<div class="body-rec-sub">${esc(subParts)}</div>` : ""}
        </div>`;
    }).join("");
    const toggleBtn = desc.length > 8
      ? `<div class="seg-att-more-wrap"><button type="button" class="btn btn-sm" id="hl-omron-more-btn">${showAll ? "收合至最近 8 筆" : `展開全部 ${desc.length} 筆量測紀錄`}</button></div>`
      : "";
    return `<div class="body-rec-list">${rowsHtml}</div>${toggleBtn}`;
  }

  function renderBodySubpanelHtml(g, { vo2List, vo2ChartHtml, vo2SubMeta }) {
    const src = getBodySource(g);
    const latest = src.latest;
    const vo2Latest = vo2List.length ? vo2List[vo2List.length - 1] : null;
    const fa = g.fitness_age;
    const firstRec = src.records.length >= 2 ? src.records[0] : null;
    const wtDiff = (latest && firstRec) ? (latest.weight_kg - firstRec.weight_kg).toFixed(1) : null;
    const wtDiffBadge = wtDiff !== null
      ? `<span class="badge ${Number(wtDiff) <= 0 ? "ok" : "warn"}">${Number(wtDiff) > 0 ? `+${wtDiff}` : wtDiff} kg</span>`
      : "";

    const curMetric = METRIC_SPECS[ssGet("gs_omron_metric")] ? ssGet("gs_omron_metric") : "weight";
    const curRange = ["3m", "1y", "all"].includes(ssGet("gs_omron_range")) ? ssGet("gs_omron_range") : "1y";
    const metricTabs = Object.entries(METRIC_SPECS)
      .filter(([k]) => src.isOmron || k === "weight")
      .map(([k, sp]) => `<button type="button" class="btn btn-sm seg-list-sortpill${curMetric === k ? " active" : ""}" data-om-metric="${k}">${sp.label}</button>`)
      .join("");
    const rangeTabs = [
      { k: "3m", l: "近 3 月" },
      { k: "1y", l: "近 1 年" },
      { k: "all", l: "全部" },
    ].map(r => `<button type="button" class="btn btn-sm seg-list-sortpill${curRange === r.k ? " active" : ""}" data-om-range="${r.k}">${r.l}</button>`).join("");

    return `
      <div class="grid-4">
        <div class="card card-accent">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-indigo">⚖</span>
            <div class="kpi-label">體重與體脂（最新）</div>
          </div>
          <div class="kpi-val">${latest ? fmtVal(latest.weight_kg, "kg") : fmtVal(null)}</div>
          <div class="kpi-foot">${latest ? `${wtDiffBadge} ${esc(latest.date)} · BMI ${latest.bmi ?? "—"} · 體脂 ${latest.body_fat_pct ?? "—"}%` : "尚無資料"}</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-green">✦</span>
            <div class="kpi-label">骨骼肌與內臟脂肪</div>
          </div>
          <div class="kpi-val">${latest && latest.skeletal_muscle_pct != null ? fmtVal(latest.skeletal_muscle_pct, "%") : fmtVal(null)}</div>
          <div class="kpi-foot">${latest && latest.skeletal_muscle_pct != null ? `${latest.skeletal_muscle_kg != null ? `${latest.skeletal_muscle_kg} kg · ` : ""}內臟 ${latest.visceral_fat ?? "—"} · BMR ${latest.bmr_kcal ?? "—"} kcal` : "匯入歐姆龍報表後顯示"}</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-amber">◷</span>
            <div class="kpi-label">身體年齡／體能年齡</div>
          </div>
          <div class="kpi-val" style="color:var(--green)">${latest && latest.body_age != null ? fmtVal(latest.body_age, "歲") : (fa && fa.fitness_age !== null ? fmtVal(fa.fitness_age, "歲") : fmtVal(null))}</div>
          <div class="kpi-foot">${fa ? `Garmin 體能 ${fa.fitness_age ?? "—"} 歲 · 實際 ${fa.chronological_age ?? "—"} 歲` : (latest && latest.body_age != null ? `歐姆龍 ${esc(latest.model || "HBF")}` : "尚無資料")}</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip">${ico("heart-pulse")}</span>
            <div class="kpi-label">VO2 Max 最大攝氧量</div>
          </div>
          <div class="kpi-val">${vo2Latest ? fmtVal(vo2Latest.value, "") : fmtVal(null)}</div>
          <div class="kpi-foot">${vo2Latest ? `${esc(vo2Latest.date)} · ${esc(vo2Latest.sport)}（共 ${g.vo2_max.length} 筆）` : "尚無資料"}</div>
        </div>
      </div>

      <div class="card" id="hl-omron-card" style="margin-top:16px">
        <div class="chart-head-row" style="gap:10px">
          <div>
            <div class="kpi-label">${src.isOmron ? "歐姆龍體組成長期趨勢" : "體重與體組成紀錄"}</div>
            <span class="section-sub">${src.count ? `共 ${src.count} 筆${src.range ? ` · ${esc(src.range)}` : ""}${src.models.length ? ` · ${esc(src.models.join(", "))}` : ""}` : "請至「資料完整度」分頁匯入歐姆龍 CSV 報表"}</span>
          </div>
        </div>
        ${src.records.length ? `
          <div class="body-ctl-bar">
            <div class="body-ctl-group">${metricTabs}</div>
            <div class="body-ctl-group">${rangeTabs}</div>
          </div>
          <div class="chart-series-legend" id="hl-omron-legend" style="margin-bottom:4px"></div>
          <div id="hl-omron-chart-box"></div>
          <div id="hl-omron-rec-wrap"></div>
        ` : `<div class="empty-note">尚未匯入歐姆龍體組成報表，請前往「資料完整度」分頁統一匯入 CSV。</div>`}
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
      </div>`;
  }

  function mountBodySubpanel(el, g) {
    const src = getBodySource(g);
    let curMetric = METRIC_SPECS[ssGet("gs_omron_metric")] ? ssGet("gs_omron_metric") : "weight";
    if (!src.isOmron) curMetric = "weight";
    let curRange = ["3m", "1y", "all"].includes(ssGet("gs_omron_range")) ? ssGet("gs_omron_range") : "1y";
    let showAllRows = false;

    const renderOmronChartAndRows = () => {
      const chartBox = el.querySelector("#hl-omron-chart-box");
      const legendEl = el.querySelector("#hl-omron-legend");
      const recWrap = el.querySelector("#hl-omron-rec-wrap");
      if (!chartBox) return;
      const spec = METRIC_SPECS[curMetric] || METRIC_SPECS.weight;
      if (legendEl) {
        legendEl.innerHTML = spec.series
          .map(s => `<span><span class="cat-bar-dot" style="background:${s.color}"></span>${esc(s.label)}${spec.unit ? ` (${esc(spec.unit)})` : ""}</span>`)
          .join("");
      }
      const filtered = filterByRange(src.daily.length ? src.daily : src.records, curRange)
        .map(r => ({ ...r, label: r.date.slice(2, 7) }));
      chartBox.innerHTML = renderLineChart("chart-omron-body", filtered, spec.series, spec.unit, {
        height: 220,
        padL: 42,
        padR: 12,
        tipFormatter: spec.fmtTip,
      });
      bindChartTips(chartBox);
      if (recWrap) {
        recWrap.innerHTML = renderOmronRecordsRows(src.records, showAllRows);
        recWrap.querySelector("#hl-omron-more-btn")?.addEventListener("click", () => {
          showAllRows = !showAllRows;
          renderOmronChartAndRows();
        });
      }
    };

    if (src.records.length) {
      el.querySelectorAll("[data-om-metric]").forEach(btn => {
        btn.addEventListener("click", () => {
          curMetric = btn.dataset.omMetric;
          ssSet("gs_omron_metric", curMetric);
          el.querySelectorAll("[data-om-metric]").forEach(b => b.classList.toggle("active", b.dataset.omMetric === curMetric));
          renderOmronChartAndRows();
        });
      });
      el.querySelectorAll("[data-om-range]").forEach(btn => {
        btn.addEventListener("click", () => {
          curRange = btn.dataset.omRange;
          ssSet("gs_omron_range", curRange);
          el.querySelectorAll("[data-om-range]").forEach(b => b.classList.toggle("active", b.dataset.omRange === curRange));
          renderOmronChartAndRows();
        });
      });
      renderOmronChartAndRows();
    }
  }

  GS.healthBody = { renderBodySubpanelHtml, mountBodySubpanel };
})();
