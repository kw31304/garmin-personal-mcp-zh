/* Page 1: Training Calendar (2-Column Spatial Glass Layout) */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, ssGet, ssSet, esc, ico, sportColor, actLink, fitLink, fmtTeLabel } = GS.core;
  const { buildStageAnimMeta, finishStageTransition, bindHorizontalSwipe } = GS.swipe;

  let CAL_MONTH = ssGet("gs_cal_month");
  let CAL_SELECTED_DATE = ssGet("gs_cal_date");

  function saveCalendarState() {
    ssSet("gs_cal_month", CAL_MONTH || "");
    ssSet("gs_cal_date", CAL_SELECTED_DATE || "");
  }

  function buildMonthOptions() {
    const s = DATA.strava || {};
    const gc = (DATA.completeness && DATA.completeness.garmin) || {};
    const candidates = [s.earliest_date, gc.earliest_date, s.latest_date, gc.latest_date].filter(Boolean).sort();
    const minYm = candidates.length ? candidates[0].slice(0, 7) : new Date().toISOString().slice(0, 7);
    const maxYm = candidates.length ? candidates[candidates.length - 1].slice(0, 7) : minYm;
    const out = [];
    let [y, m] = minYm.split("-").map(Number);
    const [ey, em] = maxYm.split("-").map(Number);
    while (y < ey || (y === ey && m <= em)) {
      out.push(`${y}-${String(m).padStart(2, "0")}`);
      m += 1;
      if (m === 13) { m = 1; y += 1; }
    }
    return out.reverse();
  }

  function renderCalendarPage(anim) {
    const el = document.getElementById("page-calendar");
    if (!el) return;
    const ssM = ssGet("gs_cal_month");
    const ssD = ssGet("gs_cal_date");
    if (ssM) CAL_MONTH = ssM;
    if (ssD !== null) CAL_SELECTED_DATE = ssD || null;
    const actsByDate = (DATA.strava && DATA.strava.calendar_by_date) || {};
    const healthByDate = (DATA.garmin && DATA.garmin.calendar_health) || {};
    const months = buildMonthOptions();
    if (!CAL_MONTH || !months.includes(CAL_MONTH)) {
      CAL_MONTH = months[0] || new Date().toISOString().slice(0, 7);
    }
    if (!CAL_SELECTED_DATE || !CAL_SELECTED_DATE.startsWith(CAL_MONTH)) {
      const mDates = Object.keys(actsByDate).filter(d => d.startsWith(CAL_MONTH)).sort();
      const hDates = Object.keys(healthByDate).filter(d => d.startsWith(CAL_MONTH)).sort();
      CAL_SELECTED_DATE = mDates.length ? mDates[mDates.length - 1]
        : (hDates.length ? hDates[hDates.length - 1] : `${CAL_MONTH}-01`);
    }
    saveCalendarState();

    const [yr, mo] = CAL_MONTH.split("-").map(Number);
    const firstDay = new Date(yr, mo - 1, 1);
    const daysInMonth = new Date(yr, mo, 0).getDate();
    const startOffset = (firstDay.getDay() + 6) % 7;
    const todayIso = new Date().toISOString().slice(0, 10);

    let mActs = 0, mSec = 0, mKm = 0, mElev = 0, mStravaCal = 0, mEpocSum = 0, mEpocDays = 0;
    const mSleep = [], mHrv = [], mRhr = [], mSteps = [], mCalTot = [], mCalAct = [], mCalRest = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dIso = `${CAL_MONTH}-${String(d).padStart(2, "0")}`;
      (actsByDate[dIso] || []).forEach(a => {
        mActs += 1;
        mSec += Number(a.moving_seconds || 0);
        mKm += Number(a.distance_km || 0);
        mElev += Number(a.elevation_gain_m || 0);
        if (a.calories) mStravaCal += Number(a.calories);
      });
      const h = healthByDate[dIso];
      if (h) {
        if (h.sl_h !== undefined) mSleep.push(h.sl_h);
        if (h.hrv !== undefined) mHrv.push(h.hrv);
        if (h.rhr !== undefined) mRhr.push(h.rhr);
        if (h.steps !== undefined) mSteps.push(h.steps);
        if (h.cal_tot !== undefined) mCalTot.push(h.cal_tot);
        if (h.cal_act !== undefined) mCalAct.push(h.cal_act);
        if (h.cal_rest !== undefined) mCalRest.push(h.cal_rest);
        if (h.epoc !== undefined) { mEpocSum += Number(h.epoc); mEpocDays += 1; }
      }
    }
    const avg = arr => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length) : null;
    const mSleepAvg = avg(mSleep), mHrvAvg = avg(mHrv), mRhrAvg = avg(mRhr), mStepsAvg = avg(mSteps);
    const mCalTotAvg = avg(mCalTot), mCalActAvg = avg(mCalAct), mCalRestAvg = avg(mCalRest);

    const monthOpts = months.map(ym => `<option value="${ym}" ${ym === CAL_MONTH ? "selected" : ""}>${ym.replace("-", " 年 ")} 月</option>`).join("");
    const curIdx = months.indexOf(CAL_MONTH);

    const dowHeaders = ["一", "二", "三", "四", "五", "六", "日"].map(w => `<div class="cal-dow">週${w}</div>`).join("");
    let cellsHtml = "";
    for (let i = 0; i < startOffset; i++) cellsHtml += `<div class="cal-cell empty"></div>`;
    for (let d = 1; d <= daysInMonth; d++) {
      const dIso = `${CAL_MONTH}-${String(d).padStart(2, "0")}`;
      const list = actsByDate[dIso] || [];
      const h = healthByDate[dIso] || null;
      const isSel = dIso === CAL_SELECTED_DATE;
      const isToday = dIso === todayIso;

      const pills = list.slice(0, 2).map(a =>
        `<div class="cal-w-pill" style="background:${sportColor(a.type)}" title="${esc(a.name)}">${a.distance_km > 0 ? `${a.distance_km}k` : esc(a.type)}</div>`
      ).join("") + (list.length > 2 ? `<div class="cal-w-pill" style="background:#475569">+${list.length - 2}</div>` : "");

      const hBadges = h ? [
        h.sl_h !== undefined ? `<span style="color:#6366f1">${h.sl_h.toFixed(1)}h</span>` : "",
        h.hrv !== undefined ? `<span style="color:#10b981">${h.hrv}ms</span>` : "",
        h.rhr !== undefined && h.hrv === undefined ? `<span style="color:#f43f5e">${h.rhr}♥</span>` : "",
        h.epoc !== undefined ? `<span style="color:var(--garmin)" title="Garmin 運動負荷 EPOC：${h.epoc}">${Math.round(h.epoc)}EP</span>` : "",
        h.cal_tot !== undefined ? `<span style="color:var(--amber)" title="Garmin 每日熱量：靜態 ${h.cal_rest ?? "—"} / 動態 ${h.cal_act ?? "—"} / 總 ${h.cal_tot} kcal">${h.cal_tot}卡</span>` : "",
      ].filter(Boolean).join(" ") : "";

      const dots = [
        ...list.slice(0, 3).map(a => `<span class="cal-dot" style="background:${sportColor(a.type)}"></span>`),
        h && h.epoc !== undefined ? `<span class="cal-dot" style="background:#f59e0b"></span>` : "",
        h && h.sl_h !== undefined ? `<span class="cal-dot" style="background:#818cf8"></span>` : "",
        h && h.hrv !== undefined ? `<span class="cal-dot" style="background:#10b981"></span>` : "",
      ].join("");

      cellsHtml += `
        <div class="cal-cell ${isSel ? "selected" : ""} ${isToday ? "today" : ""}" data-date="${dIso}">
          <div class="cal-day-head"><span class="cal-day-num">${d}</span></div>
          ${pills}
          <div class="cal-h-row">${hBadges}</div>
          <div class="cal-dots">${dots}</div>
        </div>`;
    }

    function buildDetailHtml(dIso) {
      const selActs = actsByDate[dIso] || [];
      const selHealth = healthByDate[dIso] || null;
      const selObj = new Date(dIso + "T00:00:00");
      const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
      const selTitle = `${dIso}（週${weekdays[selObj.getDay()]}）`;
      const isToday = dIso === todayIso;

      const selActsHtml = selActs.length
        ? selActs.map(a => `
            <div class="cal-act-item">
              <div class="act-card-top">
                <span class="badge badge-strava">${esc(a.type)}</span>
                <span style="font-size:0.76rem;color:var(--muted)">${esc((a.start_date_local || "").slice(11, 16))}</span>
              </div>
              <div class="act-card-name">${actLink(a)}${fitLink(a)}</div>
              <div class="act-card-metrics">
                <div>距離<strong>${a.distance_km} km</strong></div>
                <div>時間<strong>${esc(a.moving_time)}</strong></div>
                <div>爬升<strong>${a.elevation_gain_m} m</strong></div>
                <div>均心<strong>${a.avg_hr ? Math.round(a.avg_hr) + " bpm" : "—"}</strong></div>
                <div>均功<strong>${a.avg_watts ? Math.round(a.avg_watts) + " W" : "—"}</strong></div>
                <div>均速<strong>${a.avg_speed_kmh ? a.avg_speed_kmh + " km/h" : "—"}</strong></div>
                <div>卡路里<strong>${a.calories !== null && a.calories !== undefined ? `${Number(a.calories).toLocaleString()} kcal` : (a.kilojoules ? `${Math.round(a.kilojoules).toLocaleString()} kJ` : "—")}</strong></div>
              </div>
            </div>`).join("")
        : `<div class="empty-note" style="padding:8px 0">當日無 Strava 運動紀錄（休息日）</div>`;

      const selHealthHtml = selHealth ? `
        <div class="health-chips">
          <div class="health-chip">睡眠時長<strong>${selHealth.sl_h !== undefined ? `${selHealth.sl_h} hr` : "—"}</strong></div>
          <div class="health-chip">睡眠分數<strong>${selHealth.sl_sc !== undefined ? `${selHealth.sl_sc} 分` : "—"}</strong></div>
          <div class="health-chip">夜間 HRV<strong>${selHealth.hrv !== undefined ? `${selHealth.hrv} ms` : "—"}</strong></div>
          <div class="health-chip">Body Battery<strong>${selHealth.bb_h !== undefined ? `${selHealth.bb_l}–${selHealth.bb_h}` : "—"}</strong></div>
          <div class="health-chip">靜止心率<strong>${selHealth.rhr !== undefined ? `${selHealth.rhr} bpm` : "—"}</strong></div>
          <div class="health-chip">平均壓力<strong>${selHealth.st !== undefined ? selHealth.st : "—"}</strong></div>
          <div class="health-chip">步數<strong>${selHealth.steps !== undefined ? selHealth.steps.toLocaleString() : "—"}</strong></div>
          <div class="health-chip">飲水<strong>${selHealth.hyd !== undefined ? `${selHealth.hyd} ml` : "—"}</strong></div>
          <div class="health-chip">靜態卡路里<strong>${selHealth.cal_rest !== undefined ? `${selHealth.cal_rest.toLocaleString()} kcal` : "—"}</strong></div>
          <div class="health-chip">動態卡路里<strong>${selHealth.cal_act !== undefined ? `${selHealth.cal_act.toLocaleString()} kcal` : "—"}</strong></div>
          <div class="health-chip">總卡路里<strong>${selHealth.cal_tot !== undefined ? `${selHealth.cal_tot.toLocaleString()} kcal` : "—"}</strong></div>
          <div class="health-chip">EPOC 負荷<strong>${selHealth.epoc !== undefined ? selHealth.epoc : "—"}</strong></div>
          <div class="health-chip">有氧／無氧效益<strong>${selHealth.aero_te !== undefined ? `${selHealth.aero_te} / ${selHealth.anaero_te ?? "—"}${selHealth.te_lbl ? `（${esc(fmtTeLabel(selHealth.te_lbl))}）` : ""}` : "—"}</strong></div>
          <div class="health-chip">體重 / VO2<strong>${selHealth.wt !== undefined ? `${selHealth.wt} kg` : "—"} / ${selHealth.vo2 !== undefined ? selHealth.vo2 : "—"}</strong></div>
        </div>` : `<div class="empty-note" style="padding:8px 0">當日無 Garmin 健康紀錄</div>`;

      return `
        <div class="card">
          <div class="cal-side-head">
            <div>
              <div class="cal-side-title">${esc(selTitle)}</div>
              <div class="cal-side-sub">${selActs.length ? `${selActs.length} 筆 Strava 運動紀錄` : "本日無運動紀錄"}</div>
            </div>
            <span class="badge ${isToday ? "badge-today" : ""}">${isToday ? "今日" : "已選取"}</span>
          </div>
          ${selActsHtml}
        </div>
        <div class="card">
          <div class="cal-side-head" style="margin-bottom:10px">
            <div>
              <div class="cal-side-title" style="font-size:0.98rem">Garmin 健康與恢復</div>
              <div class="cal-side-sub">睡眠 · HRV · 熱量 · EPOC 負荷</div>
            </div>
          </div>
          ${selHealthHtml}
        </div>`;
    }

    const { enterStyle, enterCls, fadeCls, outHtml } = buildStageAnimMeta(anim, "cal-grid cal-grid-out");

    el.innerHTML = `
      <div class="cal-layout">
        <div class="card">
          <div class="cal-toolbar">
            <div class="cal-month-group">
              <select class="cal-month-sel" id="cal-month-sel" aria-label="切換月份">${monthOpts}</select>
              <div class="cal-month-meta">
                <span><strong style="color:var(--strava)">${mActs} 次</strong> · ${(mSec / 3600).toFixed(1)} 小時 · ${mKm.toFixed(1)} km · 爬升 ${Math.round(mElev).toLocaleString()} m</span>
                ${mStravaCal > 0 ? `<span>活動消耗 ${Math.round(mStravaCal).toLocaleString()} kcal</span>` : ""}
              </div>
            </div>
            <div class="cal-nav">
              <button class="cal-nav-pill" id="cal-latest" type="button">最新</button>
              <button class="cal-nav-circle" id="cal-prev" type="button" ${curIdx >= months.length - 1 ? "disabled" : ""} aria-label="上個月">${ico("chevron-left")}</button>
              <button class="cal-nav-circle" id="cal-next" type="button" ${curIdx <= 0 ? "disabled" : ""} aria-label="下個月">${ico("chevron-right")}</button>
            </div>
          </div>

          <div class="cal-stage" id="cal-stage">
            ${outHtml}
            <div class="cal-grid${enterCls}" id="cal-grid-active" style="${enterStyle}">${dowHeaders}${cellsHtml}</div>
            <div class="cal-swipe-badge" id="cal-swipe-badge"></div>
          </div>

          <div class="cal-summary${fadeCls}">
            <span><strong style="color:var(--garmin)">Garmin 月均</strong>：睡眠 ${mSleepAvg !== null ? mSleepAvg.toFixed(1) + " hr" : "—"} ｜ HRV ${mHrvAvg !== null ? Math.round(mHrvAvg) + " ms" : "—"} ｜ 靜止心率 ${mRhrAvg !== null ? Math.round(mRhrAvg) + " bpm" : "—"} ｜ 步數 ${mStepsAvg !== null ? Math.round(mStepsAvg).toLocaleString() : "—"} ｜ 卡路里 ${mCalTotAvg !== null ? `總 ${Math.round(mCalTotAvg).toLocaleString()}（靜 ${mCalRestAvg !== null ? Math.round(mCalRestAvg).toLocaleString() : "—"} / 動 ${mCalActAvg !== null ? Math.round(mCalActAvg).toLocaleString() : "—"}）` : "—"}${mEpocDays > 0 ? ` ｜ 月總 EPOC ${Math.round(mEpocSum).toLocaleString()}` : ""}</span>
          </div>
        </div>

        <div class="cal-side-col${fadeCls}" id="cal-detail">${buildDetailHtml(CAL_SELECTED_DATE)}</div>
      </div>
    `;

    const calStage = el.querySelector("#cal-stage");
    const calGrid = el.querySelector("#cal-grid-active");
    const swipeBadge = el.querySelector("#cal-swipe-badge");
    finishStageTransition(calStage, calGrid, anim, ".cal-grid-out");

    const selectDateInPlace = dIso => {
      if (!dIso || dIso === CAL_SELECTED_DATE) return;
      CAL_SELECTED_DATE = dIso;
      saveCalendarState();
      el.querySelectorAll(".cal-cell[data-date]").forEach(c => {
        c.classList.toggle("selected", c.dataset.date === dIso);
      });
      const detailEl = el.querySelector("#cal-detail");
      if (detailEl) detailEl.innerHTML = buildDetailHtml(dIso);
    };

    const goMonth = (deltaIdx, dragMeta) => {
      const next = curIdx + deltaIdx;
      if (next >= 0 && next < months.length) {
        const dir = deltaIdx > 0 ? "prev" : "next";
        const prevHtml = calGrid ? calGrid.innerHTML : "";
        const prevHeight = calGrid ? (calGrid.offsetHeight || 0) : 0;
        CAL_MONTH = months[next];
        saveCalendarState();
        renderCalendarPage({
          dir,
          fromOffset: dragMeta ? dragMeta.offset : 0,
          fromOpacity: dragMeta ? dragMeta.opacity : 0.92,
          prevHtml,
          prevHeight,
        });
        return true;
      }
      return false;
    };

    el.querySelector("#cal-prev")?.addEventListener("click", () => goMonth(1));
    el.querySelector("#cal-next")?.addEventListener("click", () => goMonth(-1));
    el.querySelector("#cal-latest")?.addEventListener("click", () => {
      if (CAL_MONTH === months[0]) return;
      const prevHtml = calGrid ? calGrid.innerHTML : "";
      const prevHeight = calGrid ? (calGrid.offsetHeight || 0) : 0;
      CAL_MONTH = months[0];
      CAL_SELECTED_DATE = null;
      saveCalendarState();
      renderCalendarPage({ dir: "next", fromOffset: 0, fromOpacity: 0.92, prevHtml, prevHeight });
    });
    el.querySelector("#cal-month-sel")?.addEventListener("change", e => {
      const nextYm = e.target.value;
      const nextIdx = months.indexOf(nextYm);
      const dir = nextIdx > curIdx ? "prev" : "next";
      const prevHtml = calGrid ? calGrid.innerHTML : "";
      const prevHeight = calGrid ? (calGrid.offsetHeight || 0) : 0;
      CAL_MONTH = nextYm;
      saveCalendarState();
      renderCalendarPage({ dir, fromOffset: 0, fromOpacity: 0.92, prevHtml, prevHeight });
    });

    let suppressNextClick = false;
    el.querySelectorAll(".cal-cell[data-date]").forEach(cell => {
      cell.addEventListener("click", () => {
        if (suppressNextClick) { suppressNextClick = false; return; }
        selectDateInPlace(cell.dataset.date);
      });
    });

    bindHorizontalSwipe({
      paneEl: calGrid,
      badgeEl: swipeBadge,
      canPrev: () => curIdx < months.length - 1,
      canNext: () => curIdx > 0,
      prevLabel: () => `◀ ${months[curIdx + 1].replace("-", " 年 ")} 月`,
      nextLabel: () => `${months[curIdx - 1].replace("-", " 年 ")} 月 ▶`,
      edgePrevLabel: "已是最早月份",
      edgeNextLabel: "已是最新月份",
      onPrev: snapMeta => goMonth(1, snapMeta),
      onNext: snapMeta => goMonth(-1, snapMeta),
      onSuppressClick: () => {
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 60);
      },
    });
  }

  GS.pages.calendar = renderCalendarPage;
})();
