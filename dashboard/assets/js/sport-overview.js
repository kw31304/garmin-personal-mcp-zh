/* 運動統計「總覽里程碑」週／月統計卡片（支援左右滑動與按鈕切換） */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico, ssGet, ssSet } = GS.core;
  const { bindHorizontalSwipe } = GS.swipe;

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

  function mountSwipeWindowCard(hostEl, { kind, acts, minDateIso, accent }) {
    if (!hostEl) return;
    const ssKey = kind === "week" ? "gs_sp_ov_week_off" : (kind === "month" ? "gs_sp_ov_month_off" : "gs_sp_ov_year_off");
    let offset = Math.min(0, Number(ssGet(ssKey) || 0) || 0);

    const boundsFor = off => (kind === "week" ? getWeekBounds(off) : (kind === "month" ? getMonthBounds(off) : getYearBounds(off)));
    const canPrev = () => !minDateIso || boundsFor(offset).startIso > minDateIso;
    const canNext = () => offset < 0;

    let suppressClick = false;
    const render = (dir = "") => {
      const { startIso, endIso, title } = boundsFor(offset);
      const stats = computeWindowStats(acts, startIso, endIso);
      const spanHint = kind === "week" ? "週一～週日" : (kind === "month" ? "1 號～月底" : "1/1～12/31");
      const iconName = kind === "week" ? "bike" : (kind === "month" ? "calendar" : "trophy");

      hostEl.innerHTML = `
        <div class="ov-card-pane${dir ? " cal-enter" : ""}" style="${dir ? `--enter-x:${dir === "prev" ? "-24%" : "24%"}` : ""}">
          <div class="ov-card-head">
            <div class="kpi-head" style="margin-bottom:0">
              <span class="kpi-ico-chip tint-strava">${ico(iconName)}</span>
              <div class="kpi-label">${esc(title)}</div>
            </div>
            <div class="ov-card-nav">
              <button type="button" class="ov-card-btn" data-ov-act="prev" ${canPrev() ? "" : "disabled"} aria-label="上一期">${ico("chevron-left")}</button>
              <button type="button" class="ov-card-btn" data-ov-act="next" ${canNext() ? "" : "disabled"} aria-label="下一期">${ico("chevron-right")}</button>
            </div>
          </div>
          <div class="kpi-val" style="margin-top:8px">${stats.hours}<span class="kpi-unit">小時</span></div>
          <div class="kpi-foot">${stats.count} 次活動 · ${stats.km} km · 爬升 ${stats.elevation_m.toLocaleString()} m</div>
          <div class="kpi-foot" style="margin-top:4px;opacity:0.78;font-size:0.72rem">${esc(stats.range)}（${spanHint}）</div>
        </div>`;

      const pane = hostEl.querySelector(".ov-card-pane");
      if (dir && pane) {
        setTimeout(() => pane.classList.remove("cal-enter"), 260);
      }

      const step = delta => {
        if (delta < 0 && !canPrev()) return false;
        if (delta > 0 && !canNext()) return false;
        offset += delta;
        ssSet(ssKey, offset);
        render(delta < 0 ? "prev" : "next");
        return true;
      };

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
        shouldIgnoreTarget: t => Boolean(t && t.closest && t.closest(".ov-card-btn")),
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

  function mountWindowCards(container, acts, earliestDate) {
    if (!container) return;
    const list = Array.isArray(acts) ? acts : [];
    const minIso = parseIsoDate(earliestDate) ? String(earliestDate).slice(0, 10) : "";
    container.innerHTML = `
      <div class="card ov-swipe-card" id="ov-week-card"></div>
      <div class="card ov-swipe-card" id="ov-month-card"></div>
      <div class="card ov-swipe-card" id="ov-year-card"></div>`;
    mountSwipeWindowCard(container.querySelector("#ov-week-card"), {
      kind: "week",
      acts: list,
      minDateIso: minIso,
      accent: false,
    });
    mountSwipeWindowCard(container.querySelector("#ov-month-card"), {
      kind: "month",
      acts: list,
      minDateIso: minIso,
      accent: true,
    });
    mountSwipeWindowCard(container.querySelector("#ov-year-card"), {
      kind: "year",
      acts: list,
      minDateIso: minIso,
      accent: false,
    });
  }

  GS.sportOverview = { mountWindowCards };
})();
