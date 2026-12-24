/* 星號路段總覽無框清單與挑戰紀錄整理模組 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico, fmtClimbCat } = GS.core;

  const ATT_SORT_COLS = [
    { key: "date", label: "日期", def: "desc", get: a => a.start_date_local || a.date || "" },
    { key: "elapsed_seconds", label: "完賽時間", def: "asc", get: a => a.elapsed_seconds },
    { key: "vam", label: "VAM", def: "desc", get: a => a.vam },
    { key: "avg_speed_kmh", label: "均速", def: "desc", get: a => a.avg_speed_kmh },
    { key: "avg_hr", label: "均心", def: "desc", get: a => a.avg_hr },
    { key: "avg_watts", label: "均功", def: "desc", get: a => a.avg_watts },
  ];

  const LIST_SORT_OPTIONS = [
    { key: "default", label: "預設" },
    { key: "recent", label: "最近" },
    { key: "attempts", label: "次數" },
    { key: "gain", label: "爬升" },
    { key: "dist", label: "距離" },
  ];

  function sortAttempts(atts, sortKey, sortDir) {
    const spec = ATT_SORT_COLS.find(c => c.key === sortKey) || ATT_SORT_COLS[0];
    const dir = sortDir === "asc" ? 1 : -1;
    return [...atts].sort((a, b) => {
      const va = spec.get(a);
      const vb = spec.get(b);
      if (spec.key === "date") {
        return String(va || "").localeCompare(String(vb || "")) * dir;
      }
      const aOk = va !== null && va !== undefined && va !== "" && !Number.isNaN(Number(va));
      const bOk = vb !== null && vb !== undefined && vb !== "" && !Number.isNaN(Number(vb));
      if (!aOk && !bOk) return String(b.date || "").localeCompare(String(a.date || ""));
      if (!aOk) return 1;
      if (!bOk) return -1;
      const diff = Number(va) - Number(vb);
      if (diff !== 0) return diff * dir;
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
  }

  function sortSegments(segs, sortKey) {
    const list = [...segs];
    if (!sortKey || sortKey === "default") return list;
    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortKey === "recent") {
        const da = a.latest?.date || "";
        const db = b.latest?.date || "";
        if (da !== db) return db.localeCompare(da);
        return (b.attempt_count || 0) - (a.attempt_count || 0);
      }
      if (sortKey === "attempts") {
        const d = (b.attempt_count || 0) - (a.attempt_count || 0);
        if (d !== 0) return d;
        return (b.latest?.date || "").localeCompare(a.latest?.date || "");
      }
      if (sortKey === "gain") {
        const ga = Number(a.total_elevation_gain || a.elev_diff || 0);
        const gb = Number(b.total_elevation_gain || b.elev_diff || 0);
        return gb - ga;
      }
      if (sortKey === "dist") {
        return Number(b.distance_m || 0) - Number(a.distance_m || 0);
      }
      return 0;
    });
    return list;
  }

  function fmtSegGain(seg) {
    const hasTotal = seg.total_elevation_gain !== null && seg.total_elevation_gain !== undefined && Number(seg.total_elevation_gain) > 0;
    return hasTotal ? `${seg.total_elevation_gain} m` : (seg.elev_diff > 0 ? `+${seg.elev_diff} m` : "—");
  }

  function fmtSegRankBadge(a) {
    if (a.kom_rank && a.kom_rank <= 10) {
      return `<span class="badge badge-amber" style="cursor:help" title="Strava 路段總排名 Top ${a.kom_rank}">TOP ${a.kom_rank}</span>`;
    }
    if (a.pr_rank) {
      return `<span class="badge ok" style="cursor:help" title="騎乘當下達成的個人 PR ${a.pr_rank}">PR ${a.pr_rank}</span>`;
    }
    return "";
  }

  function renderOverviewList(container, segs, { activeId, onSelect }) {
    if (!container) return;
    if (!segs.length) {
      container.innerHTML = `<div class="cal-event-empty">此分類目前沒有符合的星號路段。</div>`;
      return;
    }

    container.innerHTML = `<div class="cal-event-list seg-overview-list">${segs.map(s => {
      const grp = s.group || null;
      const pr = s.official_pr || s.best_local;
      const lat = s.latest;
      const cat = fmtClimbCat(s.climb_category);
      const barColor = grp ? grp.color : (pr ? "#fc5200" : "var(--border-strong)");
      const prTxt = pr ? `PR ${pr.elapsed_time}` : "";
      const gradeTxt = s.average_grade !== null && s.average_grade !== undefined ? `${s.average_grade}%` : "—";
      const metaParts = [
        `${s.distance_km} km`,
        fmtSegGain(s),
        gradeTxt,
        lat ? `最近 ${lat.date}` : "尚無挑戰",
      ];
      if (grp) metaParts.push(grp.name);
      if (s.target_time) metaParts.push(`目標 ${s.target_time}`);

      return `
        <div class="seg-list-row${activeId === s.id ? " is-active" : ""}" role="button" tabindex="0" data-sid="${esc(s.id)}">
          <span class="cal-event-bar" style="background:${esc(barColor)}"></span>
          <div class="seg-list-main">
            <div class="seg-list-top">
              <span class="seg-list-name">${s.pinned ? `<span class="seg-pin-mark">★</span>` : ""}${esc(s.display_name)}${s.hidden ? `<span class="seg-hidden-tag">已隱藏</span>` : ""}</span>
              <span class="seg-list-badges">
                ${cat ? `<span class="seg-cat-tag">${esc(cat)}</span>` : ""}
                ${prTxt ? `<span class="seg-pr-pill">${esc(prTxt)}</span>` : ""}
                <span class="seg-att-cnt">${s.attempt_count || 0} 次</span>
              </span>
            </div>
            <div class="seg-list-meta">${esc(metaParts.join(" · "))}</div>
          </div>
          <a class="seg-row-ext" href="${esc(s.url || `https://www.strava.com/segments/${s.id}`)}" target="_blank" rel="noopener noreferrer" title="在 Strava 開啟路段" aria-label="在 Strava 開啟路段">${ico("external-link", "ico-raw")}</a>
          <span class="cal-event-chev" aria-hidden="true">›</span>
        </div>`;
    }).join("")}</div>`;

    container.querySelectorAll(".seg-row-ext").forEach(a => {
      a.addEventListener("click", e => e.stopPropagation());
    });
    container.querySelectorAll(".seg-list-row[data-sid]").forEach(row => {
      const open = () => onSelect?.(row.dataset.sid);
      row.addEventListener("click", open);
      row.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    });
  }

  function renderAttemptsSection(seg, { sortKey = "date", sortDir = "desc", showAll = false } = {}) {
    const atts = seg.attempts || [];
    if (!atts.length) {
      return `<div class="cal-event-empty">此星號路段尚無完整詳情中的挑戰紀錄，可確認已完成 Strava 明細快取同步。</div>`;
    }
    const sorted = sortAttempts(atts, sortKey, sortDir);
    const limit = showAll ? sorted.length : Math.min(sorted.length, 12);
    const shown = sorted.slice(0, limit);

    return `
      <div class="seg-att-header">
        <span class="seg-att-title">挑戰紀錄（${atts.length}）</span>
        <div class="seg-att-sortbar" data-no-swipe="1">
          ${ATT_SORT_COLS.map(c => {
            const active = sortKey === c.key;
            const arrow = active ? (sortDir === "asc" ? " ▲" : " ▼") : "";
            return `<button type="button" class="btn btn-sm seg-sort-btn${active ? " active" : ""}" data-sort="${c.key}">${c.label}${arrow}</button>`;
          }).join("")}
        </div>
      </div>
      <div class="seg-att-list">
        ${shown.map(a => {
          const metrics = [
            a.vam !== null && a.vam !== undefined ? `VAM ${a.vam} m/h` : null,
            a.avg_speed_kmh !== null && a.avg_speed_kmh !== undefined ? `${a.avg_speed_kmh} km/h` : null,
            a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : null,
            a.avg_watts ? `${Math.round(a.avg_watts)} W` : null,
          ].filter(Boolean).join(" · ");
          const stravaUrl = a.url || (a.activity_id ? `https://www.strava.com/activities/${a.activity_id}` : "");
          return `
            <div class="seg-att-row">
              <div class="seg-att-top">
                <div class="seg-att-left">
                  <button type="button" class="seg-att-date-btn" data-cal-date="${esc(a.date)}" title="前往訓練日曆 ${esc(a.date)}">${esc(a.date)}</button>
                  ${a.activity_name ? `<span class="seg-att-actname" title="${esc(a.activity_name)}">${esc(a.activity_name)}</span>` : ""}
                </div>
                <div class="seg-att-right">
                  ${fmtSegRankBadge(a)}
                  <strong class="seg-att-dur">${esc(a.elapsed_time || "—")}</strong>
                </div>
              </div>
              <div class="seg-att-sub">
                <span class="seg-att-metrics">${esc(metrics || "無感測器數據")}</span>
                <span class="seg-att-links">
                  ${stravaUrl ? `<a class="seg-att-link" href="${esc(stravaUrl)}" target="_blank" rel="noopener noreferrer">Strava${ico("external-link", "ico-raw")}</a>` : ""}
                  ${a.export_original_url ? `<a class="seg-att-link" href="${esc(a.export_original_url)}" target="_blank" rel="noopener noreferrer">.fit</a>` : ""}
                </span>
              </div>
            </div>`;
        }).join("")}
      </div>
      ${atts.length > 12 ? `
        <div class="seg-att-more-wrap">
          <button type="button" class="btn btn-sm" id="seg-att-more-btn">${showAll ? "收合至前 12 筆" : `展開全部 ${atts.length} 筆紀錄`}</button>
        </div>` : ""}`;
  }

  GS.starredTable = {
    ATT_SORT_COLS,
    LIST_SORT_OPTIONS,
    sortAttempts,
    sortSegments,
    fmtSegGain,
    fmtSegRankBadge,
    renderOverviewList,
    renderAttemptsSection,
  };
})();
