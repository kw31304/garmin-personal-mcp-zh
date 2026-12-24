/* 星號路段追蹤工作區：KPI 摘要、群組篩選、趨勢圖與地圖整合協調器 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { ssGet, ssSet, esc, ico, fmtClimbCat, setDocScrollY } = GS.core;
  const { renderLineChart, bindChartTips } = GS.charts;
  const {
    fmtDurSec, normalizeStarredPrefs, getStarredPrefs,
    persistStarredPrefs, resolveStarredSegments,
  } = GS.starredPrefs;
  const { prepareSegmentMap, mountSegmentMap } = GS.starredMap;
  const { createStarredEditor } = GS.starredModal;
  const { ATT_SORT_COLS, renderOverviewTable, renderAttemptsTable } = GS.starredTable;

  function mountStarredWorkspace(el, rawStarredSegs) {
    if (!el || !Array.isArray(rawStarredSegs) || !rawStarredSegs.length) return;

    let curPrefs = getStarredPrefs();
    let curGroupFilter = ssGet("gs_starred_group") || "__all__";
    let showHidden = ssGet("gs_starred_show_hidden") === "1";
    let curStarredId = ssGet("gs_starred_id");
    let curMetric = ssGet("gs_starred_metric") || "";
    let activeMapCleanup = null;
    let activeDetailSeq = 0;

    let curAttSortKey = ssGet("gs_starred_sort_key");
    if (!ATT_SORT_COLS.some(c => c.key === curAttSortKey)) curAttSortKey = "date";
    let curAttSortDir = ssGet("gs_starred_sort_dir");
    if (curAttSortDir !== "asc" && curAttSortDir !== "desc") {
      curAttSortDir = ATT_SORT_COLS.find(c => c.key === curAttSortKey).def;
    }

    const kpiBox = el.querySelector("#starred-kpis");
    const pillsBox = el.querySelector("#starred-group-pills");
    const selEl = el.querySelector("#starred-select");
    const quickEditBox = el.querySelector("#starred-quick-edit");
    const mgrPanel = el.querySelector("#starred-mgr-panel");
    if (mgrPanel && document.body && document.body.appendChild && mgrPanel.parentElement !== document.body) {
      document.body.appendChild(mgrPanel);
    }
    const detailBox = el.querySelector("#starred-detail-box");
    const overviewBox = el.querySelector("#starred-overview");
    const metricBtns = [...el.querySelectorAll(".seg-metric-btn")];

    const hasSegTotalGain = seg =>
      seg.total_elevation_gain !== null && seg.total_elevation_gain !== undefined && Number(seg.total_elevation_gain) > 0;
    const fmtGroupBadge = seg => seg.group
      ? `<span class="badge" style="border:1px solid ${esc(seg.group.color)};color:${esc(seg.group.color)}"><span class="grp-dot" style="background:${esc(seg.group.color)};margin-right:4px"></span>${esc(seg.group.name)}</span>`
      : "";

    const getSegState = () => {
      const allSegs = resolveStarredSegments(rawStarredSegs, curPrefs);
      const hiddenCount = allSegs.filter(x => x.hidden).length;
      const basePool = showHidden ? allSegs : allSegs.filter(x => !x.hidden);
      if (curGroupFilter !== "__all__" && curGroupFilter !== "__ungrouped__" && !curPrefs.groups.some(g => g.id === curGroupFilter)) {
        curGroupFilter = "__all__";
        ssSet("gs_starred_group", curGroupFilter);
      }
      const filtered = basePool.filter(x => {
        if (curGroupFilter === "__all__") return true;
        if (curGroupFilter === "__ungrouped__") return !x.group_id;
        return x.group_id === curGroupFilter;
      });
      const visibleSegs = filtered.length ? filtered : basePool;
      if (!curStarredId || !visibleSegs.some(x => x.id === curStarredId)) {
        curStarredId = (visibleSegs[0] || allSegs[0])?.id || "";
        if (curStarredId) ssSet("gs_starred_id", curStarredId);
      }
      return { allSegs, basePool, visibleSegs, hiddenCount };
    };

    let openAttKey = null;
    let openOverviewSid = null;
    let editor = null;

    const renderStarredKpis = ({ allSegs, visibleSegs, hiddenCount }) => {
      if (!kpiBox) return;
      const isGroup = curGroupFilter !== "__all__";
      const curGrp = isGroup ? curPrefs.groups.find(g => g.id === curGroupFilter) : null;
      const scopeLabel = curGrp ? curGrp.name : (curGroupFilter === "__ungrouped__" ? "未分組路段" : "已標記星號路段");
      const scopeAtts = visibleSegs.reduce((acc, x) => acc + (x.attempt_count || 0), 0);
      const scopeActive = visibleSegs.filter(x => (x.attempt_count || 0) > 0).length;
      const scopeDist = Math.round(visibleSegs.reduce((acc, x) => acc + (x.distance_km || 0), 0) * 10) / 10;
      const scopeGain = Math.round(visibleSegs.reduce((acc, x) => acc + (hasSegTotalGain(x) ? Number(x.total_elevation_gain) : (x.elev_diff || 0)), 0));
      const uphill = visibleSegs.filter(x => x.is_uphill && ((x.official_pr && x.official_pr.vam) || x.vam_best));
      const topSeg = uphill.length
        ? uphill.reduce((best, cur) => {
            const bv = (best.official_pr && best.official_pr.vam) || best.vam_best || 0;
            const cv = (cur.official_pr && cur.official_pr.vam) || cur.vam_best || 0;
            return cv > bv ? cur : best;
          })
        : null;
      const topVal = topSeg ? ((topSeg.official_pr && topSeg.official_pr.vam) || topSeg.vam_best) : null;
      kpiBox.innerHTML = `
        <div class="card card-accent">
          <div class="kpi-head">
            <span class="kpi-ico-chip">★</span>
            <div class="kpi-label">${curGrp ? `<span class="grp-dot" style="background:${esc(curGrp.color)};margin-right:5px"></span>` : ""}${esc(scopeLabel)}</div>
          </div>
          <div class="kpi-val">${visibleSegs.length}<span class="kpi-unit">條</span></div>
          <div class="kpi-foot">${scopeActive} 條有挑戰紀錄${hiddenCount && !showHidden ? ` · 已隱藏 ${hiddenCount} 條` : ` · 合計 ${allSegs.length} 條`}</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-strava">${ico("bike")}</span>
            <div class="kpi-label">${isGroup ? "群組累計挑戰" : "累計挑戰次數"}</div>
          </div>
          <div class="kpi-val">${scopeAtts}<span class="kpi-unit">次</span></div>
          <div class="kpi-foot">合計距離 ${scopeDist} km · 總爬升 ${scopeGain.toLocaleString()} m</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-amber">▲</span>
            <div class="kpi-label">最高爬坡 VAM（星號 PR）</div>
          </div>
          <div class="kpi-val" style="color:var(--amber)">${topVal || '<span style="color:var(--muted)">—</span>'}<span class="kpi-unit">${topVal ? "m/h" : ""}</span></div>
          <div class="kpi-foot">${topSeg ? esc(topSeg.display_name) : "尚無爬坡星號路段"}</div>
        </div>`;
    };

    const renderGroupPills = ({ basePool, hiddenCount }) => {
      if (!pillsBox) return;
      const ungroupedCnt = basePool.filter(x => !x.group_id).length;
      const pills = [
        `<button type="button" class="grp-pill grp-pill-icon${editor?.isMgrOpen() ? " active" : ""}" id="starred-mgr-btn" title="管理路段／群組（自訂名稱、群組與目標時間）" aria-label="管理路段／群組">${ico("sliders", "ico ico-sm")}</button>`,
        `<button type="button" class="grp-pill${curGroupFilter === "__all__" ? " active" : ""}" data-grp="__all__">全部 (${basePool.length})</button>`,
        ...curPrefs.groups.map(g => {
          const cnt = basePool.filter(x => x.group_id === g.id).length;
          return `<button type="button" class="grp-pill${curGroupFilter === g.id ? " active" : ""}" data-grp="${esc(g.id)}"><span class="grp-dot" style="background:${esc(g.color)}"></span>${esc(g.name)} (${cnt})</button>`;
        }),
      ];
      if (curPrefs.groups.length > 0 || curGroupFilter === "__ungrouped__") {
        pills.push(`<button type="button" class="grp-pill${curGroupFilter === "__ungrouped__" ? " active" : ""}" data-grp="__ungrouped__">未分組 (${ungroupedCnt})</button>`);
      }
      if (hiddenCount > 0) {
        pills.push(`<button type="button" class="grp-pill${showHidden ? " active" : ""}" id="starred-toggle-hidden">${showHidden ? `隱藏已封存 (${hiddenCount})` : `顯示已隱藏 (${hiddenCount})`}</button>`);
      }
      pillsBox.innerHTML = pills.join("");
      pillsBox.querySelector("#starred-mgr-btn")?.addEventListener("click", () => editor?.toggleMgr());
      pillsBox.querySelectorAll(".grp-pill[data-grp]").forEach(btn => {
        btn.addEventListener("click", () => {
          curGroupFilter = btn.dataset.grp;
          ssSet("gs_starred_group", curGroupFilter);
          openAttKey = null;
          refreshStarredWorkspace({ rebuildMgr: false, rebuildQuick: false });
        });
      });
      pillsBox.querySelector("#starred-toggle-hidden")?.addEventListener("click", () => {
        showHidden = !showHidden;
        ssSet("gs_starred_show_hidden", showHidden ? "1" : "0");
        refreshStarredWorkspace({ rebuildMgr: false, rebuildQuick: false });
      });
    };

    const renderStarredSelect = ({ visibleSegs }) => {
      if (!selEl) return;
      const optHtml = seg => {
        const pin = seg.pinned ? "★ " : "";
        const hid = seg.hidden ? " [隱藏]" : "";
        return `<option value="${esc(seg.id)}"${seg.id === curStarredId ? " selected" : ""}>${pin}${esc(seg.display_name)}${hid}（${seg.distance_km} km · ${seg.average_grade}% · ${seg.attempt_count} 次）</option>`;
      };
      if (curPrefs.groups.length && curGroupFilter === "__all__") {
        const parts = [];
        curPrefs.groups.forEach(g => {
          const items = visibleSegs.filter(x => x.group_id === g.id);
          if (items.length) parts.push(`<optgroup label="${esc(g.name)}">${items.map(optHtml).join("")}</optgroup>`);
        });
        const ungrouped = visibleSegs.filter(x => !x.group_id);
        if (ungrouped.length) parts.push(`<optgroup label="未分組">${ungrouped.map(optHtml).join("")}</optgroup>`);
        selEl.innerHTML = parts.join("");
      } else {
        selEl.innerHTML = visibleSegs.map(optHtml).join("");
      }
      selEl.value = curStarredId;
    };

    const renderStarredOverview = ({ visibleSegs }) => {
      renderOverviewTable({
        overviewBox,
        visibleSegs,
        curStarredId,
        openOverviewSid,
        setOpenOverviewSid: v => { openOverviewSid = v; },
        onSelectSegment: sid => {
          if (!sid) return;
          curStarredId = sid;
          openAttKey = null;
          ssSet("gs_starred_id", curStarredId);
          if (selEl) selEl.value = curStarredId;
          renderStarredDetail(getSegState());
          renderStarredOverview(getSegState());
          setDocScrollY(0, true);
        },
      });
    };

    const renderStarredDetail = ({ allSegs, visibleSegs }, { metricOnly = false } = {}) => {
      if (!detailBox) return;
      const seg = visibleSegs.find(x => x.id === curStarredId) || allSegs.find(x => x.id === curStarredId) || visibleSegs[0] || allSegs[0];
      if (!seg) return;
      if (!seg.is_uphill && curMetric === "vam") curMetric = "speed";
      const activeMetric = curMetric || (seg.is_uphill ? "vam" : "speed");
      ssSet("gs_starred_metric", activeMetric);

      metricBtns.forEach(b => {
        const m = b.dataset.metric;
        b.style.display = (m === "vam" && !seg.is_uphill) ? "none" : "";
        b.classList.toggle("active", m === activeMetric);
      });

      const cat = fmtClimbCat(seg.climb_category);
      const pr = seg.official_pr || seg.best_local;
      const atts = seg.attempts || [];

      let targetLineSpec = null;
      if (seg.target_seconds > 0) {
        if (activeMetric === "min") {
          targetLineSpec = { value: Math.round((seg.target_seconds / 60) * 100) / 100, label: `目標 ${seg.target_time}`, color: "#10b981" };
        } else if (activeMetric === "vam" && seg.is_uphill && seg.elev_diff > 0) {
          const tVam = Math.round(seg.elev_diff / (seg.target_seconds / 3600));
          targetLineSpec = { value: tVam, label: `目標 ${tVam} m/h (${seg.target_time})`, color: "#10b981" };
        } else if (activeMetric === "speed" && seg.distance_m > 0) {
          const tSpd = Math.round(((seg.distance_m / 1000) / (seg.target_seconds / 3600)) * 10) / 10;
          targetLineSpec = { value: tSpd, label: `目標 ${tSpd} km/h (${seg.target_time})`, color: "#10b981" };
        }
      }

      let chartHtml = `<div class="empty-note">本機已有 ${atts.length} 次挑戰紀錄（累積 2 次以上即可繪製歷次趨勢折線圖）。</div>`;
      if (atts.length >= 2) {
        const metricSpec = activeMetric === "vam"
          ? { key: "vam", label: "VAM", color: "#f59e0b", unit: "m/h" }
          : activeMetric === "min"
            ? { key: "elapsed_min", label: "耗時", color: "#38bdf8", unit: "分" }
            : { key: "avg_speed_kmh", label: "均速", color: "#fc5200", unit: "km/h" };
        const chartItems = atts.map(a => ({
          date: a.date, label: a.date.slice(2, 7), vam: a.vam, elapsed_min: a.elapsed_min,
          avg_speed_kmh: a.avg_speed_kmh, elapsed_time: a.elapsed_time, avg_hr: a.avg_hr, activity_name: a.activity_name,
        }));
        chartHtml = renderLineChart("chart-starred", chartItems, [
          { key: metricSpec.key, label: metricSpec.label, color: metricSpec.color },
        ], metricSpec.unit, {
          targetLine: targetLineSpec,
          tipFormatter: d => `${d.date} ${d.activity_name}：${d.elapsed_time}${d.vam ? ` ｜ VAM ${d.vam} m/h` : ""} ｜ ${d.avg_speed_kmh ?? "—"} km/h${d.avg_hr ? ` ｜ ${Math.round(d.avg_hr)} bpm` : ""}`,
        });
      }

      if (metricOnly) {
        const chartBox = detailBox.querySelector("#starred-chart-box");
        if (chartBox) { chartBox.innerHTML = chartHtml; bindChartTips(chartBox); return; }
      }

      if (typeof activeMapCleanup === "function") { activeMapCleanup(); activeMapCleanup = null; }
      const detailSeq = ++activeDetailSeq;

      let targetFoot = "";
      if (seg.target_time) {
        if (pr && pr.elapsed_seconds) {
          const diff = pr.elapsed_seconds - seg.target_seconds;
          targetFoot = diff <= 0 ? ` ｜ 目標 ${seg.target_time}（已達標 ✓）` : ` ｜ 目標 ${seg.target_time}（距 PR 差 ${fmtDurSec(diff)}）`;
        } else {
          targetFoot = ` ｜ 目標 ${seg.target_time}`;
        }
      }

      const mapCtx = prepareSegmentMap(seg);
      const isQuickOpen = Boolean(editor?.isQuickEditOpen());

      detailBox.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            ${seg.pinned ? `<span class="pin-star" title="已釘選">★</span>` : ""}
            <a class="act-link" href="${esc(seg.url)}" target="_blank" rel="noopener noreferrer" style="font-weight:700;font-size:0.96rem">${esc(seg.display_name)}${ico("external-link", "ico-raw")}</a>
            <button type="button" class="btn btn-sm${isQuickOpen ? " active" : ""}" id="starred-quick-edit-btn" style="padding:3px 8px;min-height:26px;font-size:0.74rem">${isQuickOpen ? "收合編輯" : "✎ 快速編輯"}</button>
            ${fmtGroupBadge(seg)}
            ${cat ? `<span class="badge badge-strava">${esc(cat)}</span>` : ""}
            <span class="kpi-foot" style="margin:0">${seg.distance_km} km · 均坡 ${seg.average_grade}%${seg.max_grade !== null && seg.max_grade !== undefined ? ` · 最大 ${seg.max_grade}%` : ""}${hasSegTotalGain(seg) ? ` · 總爬升 ${seg.total_elevation_gain} m` : ""} · 海拔差異 ${seg.elev_diff > 0 ? `+${seg.elev_diff}` : seg.elev_diff} m${seg.kom ? ` · KOM ${esc(seg.kom)}` : ""}</span>
          </div>
          <div class="kpi-foot" style="margin:0">
            官方 PR：${pr ? `${pr.url ? `<a class="act-link" href="${esc(pr.url)}" target="_blank" rel="noopener noreferrer"><strong>${esc(pr.elapsed_time)}</strong></a>` : `<strong>${esc(pr.elapsed_time)}</strong>`}（${esc(pr.date || "—")}${pr.vam ? ` · VAM ${pr.vam} m/h` : ""}）` : "尚無 PR"}${esc(targetFoot)}
          </div>
        </div>
        ${seg.has_custom_name || seg.note ? `
          <div class="kpi-foot" style="margin:-4px 0 8px">
            ${seg.has_custom_name ? `Strava 原名：${esc(seg.original_name)}` : ""}
            ${seg.note ? `${seg.has_custom_name ? " ｜ " : ""}備註：${esc(seg.note)}` : ""}
          </div>` : ""}
        <div class="seg-detail-grid${mapCtx.hasMapPts ? "" : " no-map"}">
          ${mapCtx.mapSectionHtml}
          <div id="starred-chart-box">${chartHtml}</div>
        </div>
        ${atts.length ? `
          <details style="margin-top:12px" open>
            <summary style="cursor:pointer;font-weight:600;font-size:0.82rem;color:var(--muted)">歷次挑戰明細（共 ${atts.length} 次 · 點擊標題欄可排序）</summary>
            ${atts.some(a => a.pr_rank) ? `<div class="kpi-foot" style="margin:6px 0 4px">註：PR 徽章為該次騎乘當下獲得的 Strava 成就快照，之後破紀錄不會回頭改寫舊紀錄，因此同路段可能出現多個同級 PR。</div>` : ""}
            <div id="att-list-wrap" style="margin-top:8px"></div>
          </details>` : ""}
      `;

      const renderAtt = () => {
        const wrap = detailBox.querySelector("#att-list-wrap");
        if (!wrap) return;
        renderAttemptsTable({
          wrap,
          atts,
          sortKey: curAttSortKey,
          sortDir: curAttSortDir,
          getOpenAttKey: () => openAttKey,
          setOpenAttKey: v => { openAttKey = v; },
          onSortChange: (key, toggleIfSame) => {
            const col = ATT_SORT_COLS.find(c => c.key === key);
            if (!col) return;
            if (curAttSortKey === key) {
              if (!toggleIfSame) return;
              curAttSortDir = curAttSortDir === "asc" ? "desc" : "asc";
            } else {
              curAttSortKey = key;
              curAttSortDir = col.def;
            }
            ssSet("gs_starred_sort_key", curAttSortKey);
            ssSet("gs_starred_sort_dir", curAttSortDir);
            renderAtt();
          },
        });
      };

      renderAtt();
      bindChartTips(detailBox);

      if (mapCtx.hasMapPts) {
        activeMapCleanup = mountSegmentMap(detailBox, mapCtx, () => detailSeq === activeDetailSeq);
      }

      detailBox.querySelector("#starred-quick-edit-btn")?.addEventListener("click", () => {
        const opened = editor?.toggleQuickEdit();
        const qBtn = detailBox.querySelector("#starred-quick-edit-btn");
        if (qBtn) {
          qBtn.classList.toggle("active", Boolean(opened));
          qBtn.textContent = opened ? "收合編輯" : "✎ 快速編輯";
        }
      });
    };

    const refreshStarredWorkspace = ({ rebuildMgr = true, rebuildQuick = true } = {}) => {
      const st = getSegState();
      renderStarredKpis(st);
      renderGroupPills(st);
      renderStarredSelect(st);
      if (rebuildQuick) editor?.renderQuickEditPanel(st);
      renderStarredDetail(st);
      renderStarredOverview(st);
      if (rebuildMgr) editor?.renderManagerPanel();
    };

    editor = createStarredEditor({
      el, rawStarredSegs, quickEditBox, mgrPanel,
      getPrefs: () => curPrefs,
      getCurStarredId: () => curStarredId,
      getGroupFilter: () => curGroupFilter,
      setGroupFilter: gid => { curGroupFilter = gid; ssSet("gs_starred_group", curGroupFilter); },
      getSegState,
      onCommitPrefs: (nextPrefs, opts, setStatus) => {
        curPrefs = normalizeStarredPrefs(nextPrefs);
        persistStarredPrefs(curPrefs, setStatus);
        refreshStarredWorkspace(opts);
      },
      onCloseQuickEdit: () => renderStarredDetail(getSegState()),
    });

    if (selEl) {
      selEl.addEventListener("change", () => {
        curStarredId = selEl.value;
        openAttKey = null;
        ssSet("gs_starred_id", curStarredId);
        const st = getSegState();
        editor.renderQuickEditPanel(st);
        renderStarredDetail(st);
        renderStarredOverview(st);
      });
    }
    metricBtns.forEach(btn => {
      btn.addEventListener("click", () => {
        curMetric = btn.dataset.metric;
        ssSet("gs_starred_metric", curMetric);
        renderStarredDetail(getSegState(), { metricOnly: true });
      });
    });

    refreshStarredWorkspace({ rebuildMgr: true, rebuildQuick: true });
    GS.cleanupActivePage = () => {
      if (activeMapCleanup) { activeMapCleanup(); activeMapCleanup = null; }
    };
  }

  GS.starred = { mount: mountStarredWorkspace };
})();
