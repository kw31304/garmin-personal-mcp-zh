/* 星號路段明細表：支援自訂排序的歷次挑戰紀錄與全部路段總覽清單 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico, fmtClimbCat, actLink, fitLink, jumpToCalendarDate } = GS.core;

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

  function fmtSegGain(seg) {
    const hasTotal = seg.total_elevation_gain !== null && seg.total_elevation_gain !== undefined && Number(seg.total_elevation_gain) > 0;
    return hasTotal ? `${seg.total_elevation_gain} m` : (seg.elev_diff > 0 ? `+${seg.elev_diff} m` : "—");
  }

  function fmtSegRankBadge(a) {
    if (a.kom_rank && a.kom_rank <= 10) {
      return `<span class="badge badge-amber" style="cursor:help" title="Strava 路段總排名 Top ${a.kom_rank}">TOP ${a.kom_rank}</span>`;
    }
    if (a.pr_rank) {
      return `<span class="badge badge-green" style="cursor:help" title="騎乘當下達成的個人 PR ${a.pr_rank} 成就（Strava 歷史快照，之後破紀錄不會回頭改寫舊紀錄）">PR ${a.pr_rank}</span>`;
    }
    return "";
  }

  function renderOverviewTable({
    overviewBox, visibleSegs, curStarredId, openOverviewSid, setOpenOverviewSid, onSelectSegment,
  }) {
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
    overviewBox.querySelectorAll(".starred-row[data-sid]").forEach(node => {
      node.addEventListener("click", e => {
        if (e.target && e.target.closest && e.target.closest("a")) return;
        onSelectSegment(node.dataset.sid);
      });
    });
    overviewBox.querySelectorAll(".starred-jump-btn").forEach(btn => {
      btn.addEventListener("click", () => onSelectSegment(btn.dataset.jumpSid));
    });
    bindMobileAccordion(overviewBox, () => openOverviewSid, setOpenOverviewSid);
  }

  function renderAttemptsTable({
    wrap, atts, sortKey, sortDir, onSortChange, getOpenAttKey, setOpenAttKey,
  }) {
    if (!wrap) return;
    const sortedAtts = sortAttempts(atts, sortKey, sortDir);
    const attTheadHtml = ATT_SORT_COLS.map(col => {
      const isAct = col.key === sortKey;
      const ariaSort = isAct ? (sortDir === "asc" ? "ascending" : "descending") : "none";
      const arrow = isAct ? (sortDir === "asc" ? "▲" : "▼") : "⇅";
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
      const isOpen = getOpenAttKey() === accKey;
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
            ${ATT_SORT_COLS.map(c => `<option value="${c.key}"${c.key === sortKey ? " selected" : ""}>排序：${c.label}</option>`).join("")}
          </select>
          <button type="button" class="btn btn-sm" id="att-sort-dir">${sortDir === "asc" ? "▲ 升冪" : "▼ 降冪"}</button>
        </div>
        ${attCards}
      </div>
    `;

    wrap.querySelectorAll(".th-sort-btn").forEach(btn => {
      btn.addEventListener("click", () => onSortChange(btn.dataset.sort, true));
    });
    wrap.querySelector("#att-sort-key")?.addEventListener("change", e => onSortChange(e.target.value, false));
    wrap.querySelector("#att-sort-dir")?.addEventListener("click", () => onSortChange(sortKey, true));
    wrap.querySelectorAll(".att-cal-link").forEach(link => {
      link.addEventListener("click", e => {
        e.preventDefault();
        jumpToCalendarDate(link.dataset.calDate, "sport");
      });
    });
    bindMobileAccordion(wrap, getOpenAttKey, setOpenAttKey);
  }

  GS.starredTable = {
    ATT_SORT_COLS,
    sortAttempts,
    bindMobileAccordion,
    renderOverviewTable,
    renderAttemptsTable,
  };
})();
