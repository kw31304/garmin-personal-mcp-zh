/* 運動統計「騎乘／跑步里程碑」精簡主卡與各項前三名共用彈窗模組 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico, actLink, fitLink } = GS.core;

  const RIDE_TYPES = new Set(["Ride", "VirtualRide", "GravelRide"]);
  const RUN_TYPES = new Set(["Run", "TrailRun", "VirtualRun"]);

  function resolveRideTop3(allActs, rh) {
    const rides = (Array.isArray(allActs) ? allActs : []).filter(a => RIDE_TYPES.has(a?.type));
    const dist = (rh?.longest_top3 && rh.longest_top3.length)
      ? rh.longest_top3
      : [...rides].sort((a, b) => Number(b.distance_km || 0) - Number(a.distance_km || 0)).slice(0, 3);
    const climb = (rh?.biggest_climb_top3 && rh.biggest_climb_top3.length)
      ? rh.biggest_climb_top3
      : [...rides].sort((a, b) => Number(b.elevation_gain_m || 0) - Number(a.elevation_gain_m || 0)).slice(0, 3);
    const fast100k = (rh?.fastest_100k_top3 && rh.fastest_100k_top3.length)
      ? rh.fastest_100k_top3
      : rides
          .filter(a => Number(a.distance_km || 0) >= 95 && Number(a.distance_km || 0) <= 108 && Number(a.moving_seconds || 0) > 0)
          .sort((a, b) => (a.moving_seconds / a.distance_km) - (b.moving_seconds / b.distance_km))
          .slice(0, 3);
    return { dist, climb, fast100k };
  }

  function renderCardsHtml(rh) {
    if (!rh || !rh.longest_ride || !rh.biggest_climb) {
      return `<div class="card empty-note">尚無資料</div>`;
    }
    return `
      <div class="grid-4" id="ride-milestone-cards">
        <button type="button" class="card ride-ms-card" data-ms-cat="total" aria-label="查看騎乘里程碑各項前三名">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-strava">${ico("bike")}</span>
            <div class="kpi-label">生涯騎乘總計</div>
          </div>
          <div class="kpi-val">${Number(rh.total_km || 0).toLocaleString()}<span class="kpi-unit">km</span></div>
        </button>
        <button type="button" class="card ride-ms-card" data-ms-cat="dist" aria-label="查看單次最長距離前三名">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-garmin">${ico("route")}</span>
            <div class="kpi-label">單次最長距離</div>
          </div>
          <div class="kpi-val" style="color:var(--strava)">${rh.longest_ride.distance_km}<span class="kpi-unit">km</span></div>
        </button>
        <button type="button" class="card ride-ms-card" data-ms-cat="climb" aria-label="查看單次最大爬升前三名">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-amber">${ico("mountain")}</span>
            <div class="kpi-label">單次最大爬升</div>
          </div>
          <div class="kpi-val" style="color:var(--amber)">${Number(rh.biggest_climb.elevation_gain_m || 0).toLocaleString()}<span class="kpi-unit">m</span></div>
        </button>
        <button type="button" class="card ride-ms-card" data-ms-cat="fastest100k" aria-label="查看 100K 最快整場前三名">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-green">${ico("clock")}</span>
            <div class="kpi-label">100K 最快整場</div>
          </div>
          <div class="kpi-val">${rh.fastest_100k ? esc(rh.fastest_100k.moving_time) : '<span class="ms-empty">尚無資料</span>'}</div>
        </button>
      </div>`;
  }

  function renderRunCardsHtml(runPbs) {
    const list = Array.isArray(runPbs) ? runPbs : [];
    if (!list.length) return `<div class="card empty-note">尚無資料</div>`;
    return `
      <div class="grid-4" id="run-milestone-cards">
        ${list.map(p => {
          const tint = p.label.includes("馬拉松") ? "tint-strava" : "tint-garmin";
          return `
            <button type="button" class="card ride-ms-card" data-run-cat="${esc(p.label)}" ${p.best ? "" : "disabled"} aria-label="${p.best ? `查看 ${esc(p.label)} 前三名` : `${esc(p.label)} 尚無資料`}">
              <div class="kpi-head">
                <span class="kpi-ico-chip ${tint}">${ico("footprints")}</span>
                <div class="kpi-label">${esc(p.label)}</div>
              </div>
              <div class="kpi-val">${p.best ? esc(p.best.moving_time) : '<span class="ms-empty">尚無資料</span>'}</div>
            </button>`;
        }).join("")}
      </div>`;
  }

  function closeModal() {
    const old = document.getElementById("ride-ms-modal");
    if (old && old.parentNode) old.parentNode.removeChild(old);
    if (typeof GS._rideMsKeyHandler === "function") {
      document.removeEventListener("keydown", GS._rideMsKeyHandler);
      GS._rideMsKeyHandler = null;
    }
  }

  function renderSectionHtml(spec, rows, focusCat) {
    const body = rows.length
      ? rows.map((a, i) => `
          <div class="ride-top3-row">
            <span class="ride-rank-badge r-${i + 1}">#${i + 1}</span>
            <div class="ride-top3-main">
              <div class="ride-top3-top">
                <strong class="ride-top3-val">${esc(spec.valFn(a))}</strong>
                <span class="ride-top3-date">${esc(a.date || "—")}</span>
              </div>
              <div class="ride-top3-links">${actLink(a)}${fitLink(a)}</div>
              <div class="ride-top3-meta">${esc(spec.metaFn(a))}</div>
            </div>
          </div>`).join("")
      : `<div class="empty-note" style="padding:6px 0">${esc(spec.emptyMsg || "尚無紀錄")}</div>`;
    const focused = focusCat === spec.key ? " is-focus" : "";
    return `
      <section class="ride-top3-sec${focused}" data-ms-sec="${esc(spec.key)}">
        <div class="ride-top3-sec-head">
          <span class="kpi-ico-chip ${spec.tint}">${ico(spec.icon)}</span>
          <h4>${esc(spec.title)}</h4>
        </div>
        <div class="ride-top3-list">${body}</div>
      </section>`;
  }

  function mountSharedModal(title, subTitle, sections, focusCat) {
    closeModal();
    const backdrop = document.createElement("div");
    backdrop.className = "mgr-modal-backdrop";
    backdrop.id = "ride-ms-modal";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", title);
    backdrop.innerHTML = `
      <div class="mgr-modal-dialog settings-modal-dialog ride-ms-dialog">
        <div class="mgr-modal-head">
          <div class="mgr-modal-title-wrap">
            <h3>${ico("trophy", "ico")} ${esc(title)}</h3>
            <p class="mgr-modal-sub">${esc(subTitle)}</p>
          </div>
          <button type="button" class="cal-modal-pill cal-modal-close" id="ride-ms-close" aria-label="關閉視窗">${ico("x", "ico ico-sm")}</button>
        </div>
        <div class="mgr-modal-body ride-ms-body">
          ${sections.map(s => renderSectionHtml(s, s.rows, focusCat)).join("")}
        </div>
      </div>`;

    document.body.appendChild(backdrop);
    backdrop.querySelector("#ride-ms-close")?.addEventListener("click", closeModal);
    backdrop.addEventListener("click", e => { if (e.target === backdrop) closeModal(); });
    GS._rideMsKeyHandler = e => { if (e.key === "Escape") closeModal(); };
    document.addEventListener("keydown", GS._rideMsKeyHandler);
    if (focusCat && focusCat !== "total") {
      backdrop.querySelector(`[data-ms-sec="${focusCat}"]`)?.scrollIntoView?.({ block: "nearest" });
    }
  }

  function openTop3Modal(allActs, rh, focusCat) {
    if (!rh) return;
    const top3 = resolveRideTop3(allActs, rh);
    const sections = [
      {
        key: "dist",
        title: "單次最長距離 TOP 3",
        icon: "route",
        tint: "tint-garmin",
        rows: top3.dist,
        valFn: a => `${a.distance_km} km`,
        metaFn: a => `${a.moving_time || "—"} · 爬升 ${Math.round(a.elevation_gain_m || 0).toLocaleString()} m`,
      },
      {
        key: "climb",
        title: "單次最大爬升 TOP 3",
        icon: "mountain",
        tint: "tint-amber",
        rows: top3.climb,
        valFn: a => `${Math.round(a.elevation_gain_m || 0).toLocaleString()} m`,
        metaFn: a => `${a.distance_km} km · ${a.moving_time || "—"}`,
      },
      {
        key: "fastest100k",
        title: "100K 最快整場 TOP 3（95–108 km）",
        icon: "clock",
        tint: "tint-green",
        rows: top3.fast100k,
        valFn: a => a.moving_time || "—",
        metaFn: a => `${a.distance_km} km · ${a.avg_speed_kmh || "—"} km/h`,
        emptyMsg: "尚無符合 95–108 km 區間之騎乘",
      },
    ];
    const sub = `生涯騎乘 ${rh.total_count || 0} 次 · ${Number(rh.total_km || 0).toLocaleString()} km · ${Number(rh.total_hours || 0).toLocaleString()} 小時 · 爬升 ${Number(rh.total_elevation_m || 0).toLocaleString()} m`;
    mountSharedModal("騎乘里程碑各項前三名", sub, sections, focusCat);
  }

  function openRunTop3Modal(allActs, runPbs, focusLabel) {
    const list = Array.isArray(runPbs) ? runPbs : [];
    const runs = (Array.isArray(allActs) ? allActs : []).filter(a => RUN_TYPES.has(a?.type));
    const totKm = Math.round(runs.reduce((acc, a) => acc + Number(a.distance_km || 0), 0) * 10) / 10;
    const totHr = Math.round((runs.reduce((acc, a) => acc + Number(a.moving_seconds || 0), 0) / 3600) * 10) / 10;
    const sections = list.filter(p => p && (p.best || (p.top3 && p.top3.length))).map(p => ({
      key: p.label,
      title: `${p.label}（整場成績）`,
      icon: "footprints",
      tint: p.label.includes("馬拉松") ? "tint-strava" : "tint-garmin",
      rows: (p.top3 && p.top3.length) ? p.top3 : (p.best ? [p.best] : []),
      valFn: a => a.moving_time || "—",
      metaFn: a => `${a.distance_km} km · ${a.avg_pace_per_km ? `${a.avg_pace_per_km}/km` : "—"}`,
    }));
    if (!sections.length) return;
    const sub = runs.length ? `生涯跑步 ${runs.length} 次 · ${totKm.toLocaleString()} km · ${totHr.toLocaleString()} 小時` : "依 Strava 跑步整場距離區間統計";
    mountSharedModal("跑步里程碑各項前三名", sub, sections, focusLabel);
  }

  function bindCards(root, allActs, rh, runPbs) {
    if (!root) return;
    root.querySelectorAll(".ride-ms-card[data-ms-cat]").forEach(btn => {
      btn.addEventListener("click", () => openTop3Modal(allActs, rh, btn.dataset.msCat));
    });
    root.querySelectorAll(".ride-ms-card[data-run-cat]").forEach(btn => {
      btn.addEventListener("click", () => openRunTop3Modal(allActs, runPbs, btn.dataset.runCat));
    });
  }

  GS.sportMilestones = { renderCardsHtml, renderRunCardsHtml, bindCards, openTop3Modal, openRunTop3Modal };
})();
