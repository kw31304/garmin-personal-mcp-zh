/* Starred Segments Workspace: KPIs, Group Filters, Detail Chart/Map, Attempts & Overview */
(() => {
  const GS = (window.GS = window.GS || {});
  const {
    ssGet, ssSet, esc, ico, fmtClimbCat, actLink, fitLink,
    setDocScrollY, jumpToCalendarDate,
  } = GS.core;
  const { renderLineChart, bindChartTips } = GS.charts;
  const {
    fmtDurSec, normalizeStarredPrefs, getStarredPrefs,
    persistStarredPrefs, resolveStarredSegments,
  } = GS.starredPrefs;
  const { prepareSegmentMap, mountSegmentMap } = GS.starredMap;
  const { createStarredEditor } = GS.starredModal;

  const ATT_SORT_COLS = [
    { key: "date", label: "日期", num: false, def: "desc", get: a => a.start_date_local || a.date || "" },
    { key: "elapsed", label: "完賽時間", num: true, def: "asc", get: a => a.elapsed_seconds },
    { key: "vam", label: "VAM", num: true, def: "desc", get: a => a.vam },
    { key: "speed", label: "均速", num: true, def: "desc", get: a => a.avg_speed_kmh },
    { key: "hr", label: "均心", num: true, def: "desc", get: a => a.avg_hr },
    { key: "watts", label: "均功", num: true, def: "desc", get: a => a.avg_watts },
  ];

  function sortAttempts(list, key, dir) {
    const spec = ATT_SORT_COLS.find(c => c.key === key) || ATT_SORT_COLS[0];
    const sign = dir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      const va = spec.get(a);
      const vb = spec.get(b);
      const na = va === null || va === undefined || va === "";
      const nb = vb === null || vb === undefined || vb === "";
      if (na && nb) return 0;
      if (na) return 1;
      if (nb) return -1;
      const cmp = (typeof va === "number" && typeof vb === "number")
        ? (va - vb)
        : String(va).localeCompare(String(vb), "zh-Hant", { numeric: true });
      if (cmp !== 0) return cmp * sign;
      return String(b.start_date_local || b.date || "").localeCompare(String(a.start_date_local || a.date || ""));
    });
  }

  function bindMobileAccordion(container, getOpenKey, setOpenKey) {
    if (!container) return;
    const syncAcc = () => {
      const cur = getOpenKey();
      container.querySelectorAll(".compact-acc-card").forEach(card => {
        const open = Boolean(cur) && card.dataset.accKey === cur;
        card.classList.toggle("open", open);
        const trig = card.querySelector(".compact-acc-line");
        if (trig) trig.setAttribute("aria-expanded", open ? "true" : "false");
      });
    };
    const toggleCard = card => {
      const key = card.dataset.accKey;
      setOpenKey(getOpenKey() === key ? null : key);
      syncAcc();
    };
    container.querySelectorAll(".compact-acc-card").forEach(card => {
      const trig = card.querySelector(".compact-acc-line");
      if (!trig) return;
      trig.addEventListener("click", e => {
        if (e.target && e.target.closest && e.target.closest("a, button")) return;
        toggleCard(card);
      });
      trig.addEventListener("keydown", e => {
        if (e.target && e.target.closest && e.target.closest("a, button")) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleCard(card);
        }
      });
    });
  }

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
    const fmtSegGain = seg =>
      hasSegTotalGain(seg) ? `${seg.total_elevation_gain} m` : (seg.elev_diff > 0 ? `+${seg.elev_diff} m` : "—");
    const fmtSegRankBadge = a => {
      if (a.kom_rank && a.kom_rank <= 10) {
        return `<span class="badge badge-amber" style="cursor:help" title="Strava 路段總排名 Top ${a.kom_rank}">TOP ${a.kom_rank}</span>`;
      }
      if (a.pr_rank) {
        return `<span class="badge badge-green" style="cursor:help" title="騎乘當下達成的個人 PR ${a.pr_rank} 成就（Strava 歷史快照，之後破紀錄不會回頭改寫舊紀錄）">PR ${a.pr_rank}</span>`;
      }
      return "";
    };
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
        if (ungrouped.length) {
          parts.push(`<optgroup label="未分組">${ungrouped.map(optHtml).join("")}</optgroup>`);
        }
        selEl.innerHTML = parts.join("");
      } else {
        selEl.innerHTML = visibleSegs.map(optHtml).join("");
      }
      selEl.value = curStarredId;
    };

    const renderStarredOverview = ({ visibleSegs }) => {
      if (!overviewBox) return;
      const rowsHtml = visibleSegs.map(seg => {
        const cat = fmtClimbCat(seg.climb_category);
        const pr = seg.official_pr || seg.best_local;
        const prVam = pr && pr.vam ? `${pr.vam} m/h` : (pr && pr.avg_speed_kmh ? `${pr.avg_speed_kmh} km/h` : "—");
        const lat = seg.latest;
        const latVam = lat && lat.vam ? `${lat.vam} m/h` : (lat && lat.avg_speed_kmh ? `${lat.avg_speed_kmh} km/h` : "—");
        const gainVal = fmtSegGain(seg);
        const origTip = seg.has_custom_name ? `原名：${seg.original_name}` : "";
        return `
          <tr class="starred-row${seg.id === curStarredId ? " active" : ""}" data-sid="${esc(seg.id)}"${seg.hidden ? ' style="opacity:0.62"' : ""}>
            <td>
              ${seg.pinned ? `<span class="pin-star" title="已釘選置頂">★</span>` : ""}
              ${seg.group ? `<span class="grp-dot" style="background:${esc(seg.group.color)};margin-right:5px" title="${esc(seg.group.name)}"></span>` : ""}
              <a class="act-link" href="${esc(seg.url)}" target="_blank" rel="noopener noreferrer" title="${esc(origTip)}">${esc(seg.display_name)}${ico("external-link", "ico-raw")}</a>
              ${cat ? `<span class="badge badge-strava" style="margin-left:4px">${esc(cat)}</span>` : ""}
              ${seg.target_time ? `<span class="badge badge-green" style="margin-left:4px" title="本地目標時間">目標 ${esc(seg.target_time)}</span>` : ""}
              ${seg.hidden ? `<span class="badge" style="margin-left:4px">隱藏</span>` : ""}
            </td>
            <td class="num">${seg.distance_km} km</td>
            <td class="num">${seg.average_grade}%</td>
            <td class="num" title="${seg.elev_diff > 0 ? `海拔差異 +${seg.elev_diff} m` : ""}">${gainVal}</td>
            <td class="num">${pr ? `<strong>${esc(pr.elapsed_time)}</strong> <span style="color:var(--muted);font-size:0.75rem">(${prVam})</span>` : "—"}</td>
            <td class="num">${lat ? `${esc(lat.elapsed_time)} <span style="color:var(--muted);font-size:0.75rem">(${lat.date} · ${latVam})</span>` : "—"}</td>
            <td class="num">${seg.attempt_count}</td>
          </tr>`;
      }).join("");

      const cardsHtml = visibleSegs.map(seg => {
        const cat = fmtClimbCat(seg.climb_category);
        const pr = seg.official_pr || seg.best_local;
        const lat = seg.latest;
        const gainVal = fmtSegGain(seg);
        const isOpen = openOverviewSid === seg.id;
        return `
          <div class="compact-acc-card starred-card${seg.id === curStarredId ? " active" : ""}${isOpen ? " open" : ""}" data-acc-key="${esc(seg.id)}"${seg.hidden ? ' style="opacity:0.65"' : ""}>
            <div class="compact-acc-line" role="button" tabindex="0" aria-expanded="${isOpen ? "true" : "false"}">
              ${seg.pinned ? `<span class="pin-star" aria-label="已釘選">★</span>` : ""}
              ${seg.group ? `<span class="grp-dot" style="background:${esc(seg.group.color)}"></span>` : ""}
              <span class="att-card-name">${esc(seg.display_name)}</span>
              ${cat ? `<span class="badge badge-strava">${esc(cat)}</span>` : ""}
              <span class="att-card-date">${seg.attempt_count}次</span>
              <strong class="att-card-time">${pr ? esc(pr.elapsed_time) : "—"}</strong>
              <span class="acc-chev" aria-hidden="true">▾</span>
            </div>
            <div class="compact-acc-body">
              ${seg.has_custom_name || seg.group || seg.target_time || seg.note ? `
                <div class="kpi-foot" style="margin:0 0 8px">
                  ${seg.has_custom_name ? `原名：${esc(seg.original_name)}` : ""}
                  ${seg.group ? `${seg.has_custom_name ? " · " : ""}群組：${esc(seg.group.name)}` : ""}
                  ${seg.target_time ? ` · 目標 ${esc(seg.target_time)}` : ""}
                  ${seg.note ? ` · ${esc(seg.note)}` : ""}
                </div>` : ""}
              <div class="act-card-metrics">
                <div>距離<strong>${seg.distance_km} km</strong></div>
                <div>均坡<strong>${seg.average_grade}%</strong></div>
                <div>總爬升<strong>${gainVal}</strong></div>
                <div>官方 PR<strong>${pr ? esc(pr.elapsed_time) : "—"}</strong></div>
                <div>PR VAM<strong>${pr && pr.vam ? `${pr.vam} m/h` : (pr && pr.avg_speed_kmh ? `${pr.avg_speed_kmh} km/h` : "—")}</strong></div>
                <div>最近<strong>${lat ? `${esc(lat.elapsed_time)} (${lat.date})` : "—"}</strong></div>
              </div>
              <div class="compact-acc-links" style="margin-top:8px">
                <span>${actLink({ url: seg.url, name: `Strava：${seg.display_name}` })}</span>
                <button type="button" class="btn btn-sm starred-jump-btn" data-jump-sid="${esc(seg.id)}" style="margin-left:auto">查看歷次趨勢 ↑</button>
              </div>
            </div>
          </div>`;
      }).join("");

      overviewBox.innerHTML = `
        <div class="desktop-table table-wrap">
          <table>
            <thead><tr><th>路段名稱</th><th class="num">距離</th><th class="num">均坡</th><th class="num">總爬升</th><th class="num">官方 PR（VAM/均速）</th><th class="num">最近表現</th><th class="num">次數</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div class="mobile-list">${cardsHtml}</div>
      `;
      const selectStarredSeg = sid => {
        if (!sid) return;
        curStarredId = sid;
        openAttKey = null;
        ssSet("gs_starred_id", curStarredId);
        if (selEl) selEl.value = curStarredId;
        renderStarredDetail(getSegState());
        renderStarredOverview(getSegState());
        setDocScrollY(0, true);
      };
      overviewBox.querySelectorAll(".starred-row[data-sid]").forEach(node => {
        node.addEventListener("click", e => {
          if (e.target && e.target.closest && e.target.closest("a")) return;
          selectStarredSeg(node.dataset.sid);
        });
      });
      overviewBox.querySelectorAll(".starred-jump-btn").forEach(btn => {
        btn.addEventListener("click", () => selectStarredSeg(btn.dataset.jumpSid));
      });
      bindMobileAccordion(overviewBox, () => openOverviewSid, v => { openOverviewSid = v; });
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
          const tMin = Math.round((seg.target_seconds / 60) * 100) / 100;
          targetLineSpec = { value: tMin, label: `目標 ${seg.target_time}`, color: "#10b981" };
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
          date: a.date,
          label: a.date.slice(2, 7),
          vam: a.vam,
          elapsed_min: a.elapsed_min,
          avg_speed_kmh: a.avg_speed_kmh,
          elapsed_time: a.elapsed_time,
          avg_hr: a.avg_hr,
          activity_name: a.activity_name,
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
        if (chartBox) {
          chartBox.innerHTML = chartHtml;
          bindChartTips(chartBox);
          return;
        }
      }

      if (typeof activeMapCleanup === "function") {
        activeMapCleanup();
        activeMapCleanup = null;
      }
      const detailSeq = ++activeDetailSeq;

      let targetFoot = "";
      if (seg.target_time) {
        if (pr && pr.elapsed_seconds) {
          const diff = pr.elapsed_seconds - seg.target_seconds;
          targetFoot = diff <= 0
            ? ` ｜ 目標 ${seg.target_time}（已達標 ✓）`
            : ` ｜ 目標 ${seg.target_time}（距 PR 差 ${fmtDurSec(diff)}）`;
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

      const renderAttList = () => {
        const wrap = detailBox.querySelector("#att-list-wrap");
        if (!wrap) return;
        const sortedAtts = sortAttempts(atts, curAttSortKey, curAttSortDir);
        const attTheadHtml = ATT_SORT_COLS.map(col => {
          const isAct = col.key === curAttSortKey;
          const ariaSort = isAct ? (curAttSortDir === "asc" ? "ascending" : "descending") : "none";
          const arrow = isAct ? (curAttSortDir === "asc" ? "▲" : "▼") : "⇅";
          return `<th${col.num ? ' class="num"' : ""} aria-sort="${ariaSort}"><button type="button" class="th-sort-btn${isAct ? " active" : ""}" data-sort="${col.key}" title="點擊依${col.label}排序"><span>${col.label}</span><span class="sort-ind" aria-hidden="true">${arrow}</span></button></th>`;
        }).join("");

        const hasAnyRank = sortedAtts.some(a => Boolean(fmtSegRankBadge(a)));
        const attRows = sortedAtts.map(a => {
          const rankBadge = fmtSegRankBadge(a);
          const timeHtml = hasAnyRank
            ? `<span class="att-time-cell"><strong>${esc(a.elapsed_time)}</strong><span class="att-pr-slot">${rankBadge}</span></span>`
            : `<strong>${esc(a.elapsed_time)}</strong>`;
          return `
          <tr>
            <td><a href="index.html" class="act-link att-cal-link" data-cal-date="${esc(a.date)}" title="點擊跳轉至訓練日曆檢視 ${esc(a.date)}">${esc(a.date)}</a></td>
            <td class="num">${timeHtml}</td>
            <td class="num">${a.vam ? `${a.vam} m/h` : "—"}</td>
            <td class="num">${a.avg_speed_kmh ? `${a.avg_speed_kmh} km/h` : "—"}</td>
            <td class="num">${a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : "—"}</td>
            <td class="num">${a.avg_watts ? `${Math.round(a.avg_watts)} W` : "—"}</td>
          </tr>`;
        }).join("");

        const attCards = sortedAtts.map(a => {
          const accKey = `${a.activity_id}_${a.start_date_local || a.date}_${a.elapsed_seconds}`;
          const isOpen = openAttKey === accKey;
          const rankBadge = fmtSegRankBadge(a);
          return `
        <div class="compact-acc-card${isOpen ? " open" : ""}" data-acc-key="${esc(accKey)}">
          <div class="compact-acc-line" role="button" tabindex="0" aria-expanded="${isOpen ? "true" : "false"}">
            <span class="att-card-date">${esc(a.date)}</span>
            <span class="att-card-name">${esc(a.activity_name)}</span>
            <strong class="att-card-time">${esc(a.elapsed_time)}</strong>
            ${hasAnyRank ? `<span class="att-pr-slot">${rankBadge}</span>` : ""}
            <span class="acc-chev" aria-hidden="true">▾</span>
          </div>
          <div class="compact-acc-body">
            <div class="compact-acc-links" style="margin-bottom:8px">
              <button type="button" class="btn btn-sm att-cal-link" data-cal-date="${esc(a.date)}">${ico("calendar", "ico ico-sm")}日曆</button>
              <span>${actLink({ url: a.url, name: a.activity_name })}</span>
              ${fitLink(a)}
            </div>
            <div class="act-card-metrics">
              <div>VAM<strong>${a.vam ? `${a.vam} m/h` : "—"}</strong></div>
              <div>均速<strong>${a.avg_speed_kmh ? `${a.avg_speed_kmh} km/h` : "—"}</strong></div>
              <div>均心<strong>${a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : "—"}</strong></div>
              <div>均功<strong>${a.avg_watts ? `${Math.round(a.avg_watts)} W` : "—"}</strong></div>
            </div>
          </div>
        </div>`;
        }).join("");

        wrap.innerHTML = `
          <div class="desktop-table table-wrap">
            <table>
              <thead><tr>${attTheadHtml}</tr></thead>
              <tbody>${attRows}</tbody>
            </table>
          </div>
          <div class="mobile-list">
            <div class="att-mobile-sort">
              <select class="input-ctl" id="att-sort-key" style="flex:1" aria-label="排序欄位">
                ${ATT_SORT_COLS.map(c => `<option value="${c.key}"${c.key === curAttSortKey ? " selected" : ""}>排序：${c.label}</option>`).join("")}
              </select>
              <button type="button" class="btn btn-sm" id="att-sort-dir">${curAttSortDir === "asc" ? "▲ 升冪" : "▼ 降冪"}</button>
            </div>
            ${attCards}
          </div>
        `;

        const applyAttSort = (key, toggleIfSame = false) => {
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
          renderAttList();
        };

        wrap.querySelectorAll(".th-sort-btn").forEach(btn => {
          btn.addEventListener("click", () => applyAttSort(btn.dataset.sort, true));
        });
        wrap.querySelector("#att-sort-key")?.addEventListener("change", e => applyAttSort(e.target.value, false));
        wrap.querySelector("#att-sort-dir")?.addEventListener("click", () => applyAttSort(curAttSortKey, true));
        wrap.querySelectorAll(".att-cal-link").forEach(link => {
          link.addEventListener("click", e => {
            e.preventDefault();
            jumpToCalendarDate(link.dataset.calDate, "sport");
          });
        });
        bindMobileAccordion(wrap, () => openAttKey, v => { openAttKey = v; });
      };

      renderAttList();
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
      el,
      rawStarredSegs,
      quickEditBox,
      mgrPanel,
      getPrefs: () => curPrefs,
      getCurStarredId: () => curStarredId,
      getGroupFilter: () => curGroupFilter,
      setGroupFilter: gid => {
        curGroupFilter = gid;
        ssSet("gs_starred_group", curGroupFilter);
      },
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
      if (activeMapCleanup) {
        activeMapCleanup();
        activeMapCleanup = null;
      }
    };
  }

  GS.starred = { mount: mountStarredWorkspace };
})();
