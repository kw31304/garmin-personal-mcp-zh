/* Page 1: Training Calendar (iOS-Style Unified Flow + Detail Modal) */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, ssGet, ssSet, esc, ico, sportColor, fmtTeLabel } = GS.core;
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

  let ACTIVE_MODAL_CLEANUP = null;

  function closeCalModal() {
    if (typeof ACTIVE_MODAL_CLEANUP === "function") {
      const fn = ACTIVE_MODAL_CLEANUP;
      ACTIVE_MODAL_CLEANUP = null;
      fn();
    }
    const existing = document.getElementById("cal-act-modal");
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }

  function renderCalendarPage(anim) {
    closeCalModal();
    GS.cleanupActivePage = closeCalModal;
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

    function buildHealthChipsHtml(selHealth) {
      if (!selHealth) {
        return `<div class="cal-event-empty">當日無 Garmin 健康紀錄</div>`;
      }
      return `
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
        </div>`;
    }

    function formatDayTitle(dIso) {
      const selObj = new Date(dIso + "T00:00:00");
      const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
      return `${dIso}（週${weekdays[selObj.getDay()]}）`;
    }

    function buildDayListHtml(dIso) {
      const selActs = actsByDate[dIso] || [];
      const selHealth = healthByDate[dIso] || null;
      const selTitle = formatDayTitle(dIso);
      const isToday = dIso === todayIso;

      const healthRowHtml = selHealth
        ? `<button type="button" class="cal-event-row" data-open-health="${esc(dIso)}" aria-label="查看當日 Garmin 健康數據">
            <span class="cal-event-bar" style="background:var(--garmin)"></span>
            <span class="cal-event-name">Garmin 健康數據</span>
            <span class="cal-event-meta">
              <span class="cal-event-time">整日</span>
              <span class="cal-event-chev" aria-hidden="true">${ico("chevron-right", "ico ico-sm")}</span>
            </span>
          </button>`
        : "";

      const actRowsHtml = selActs.map((a, idx) => {
        const t = (a.start_date_local || "").slice(11, 16);
        const metaRight = t || a.type || "";
        const locHtml = a.location ? `<span class="cal-event-loc" title="${esc(a.location)}">${esc(a.location)}</span>` : "";
        return `
          <button type="button" class="cal-event-row" data-act-idx="${idx}" data-date="${esc(dIso)}">
            <span class="cal-event-bar" style="background:${sportColor(a.type)}"></span>
            <span class="cal-event-name">${esc(a.name || a.type || "未命名活動")}</span>
            <span class="cal-event-meta">
              <span class="cal-event-time">${esc(metaRight)}</span>${locHtml}
              <span class="cal-event-chev" aria-hidden="true">${ico("chevron-right", "ico ico-sm")}</span>
            </span>
          </button>`;
      }).join("");

      const emptyActNote = !selActs.length
        ? `<div class="cal-event-empty">${selHealth ? "本日無 Strava 運動紀錄（休息日）" : "當日無運動與健康紀錄"}</div>`
        : "";

      const listBlock = (healthRowHtml || actRowsHtml)
        ? `<div class="cal-event-list">${healthRowHtml}${actRowsHtml}</div>${emptyActNote}`
        : emptyActNote;

      return `
        <div class="cal-day-bar">
          <div class="cal-day-bar-left">
            <span class="cal-day-bar-title">${esc(selTitle)}</span>
            ${isToday ? '<span class="badge badge-today">今日</span>' : ""}
            <span class="cal-day-count">${selActs.length ? `${selActs.length} 筆活動` : "無活動"}</span>
          </div>
        </div>
        ${listBlock}`;
    }

    function openDetailModal(mode, dIso, actIdx = 0) {
      closeCalModal();
      const selActs = actsByDate[dIso] || [];
      const selHealth = healthByDate[dIso] || null;
      const selTitle = formatDayTitle(dIso);

      const slides = [];
      if (selHealth) {
        slides.push({ mode: "health", actIdx: -1, label: "Garmin 健康數據" });
      }
      selActs.forEach((a, idx) => {
        slides.push({ mode: "activity", actIdx: idx, label: a.name || a.type || "運動詳情" });
      });
      if (!slides.length) return;

      let curSlideIdx = slides.findIndex(s =>
        s.mode === mode && (mode === "health" || s.actIdx === actIdx)
      );
      if (curSlideIdx < 0) curSlideIdx = 0;

      const backdrop = document.createElement("div");
      backdrop.className = "mgr-modal-backdrop";
      backdrop.id = "cal-act-modal";
      backdrop.setAttribute("role", "dialog");
      backdrop.setAttribute("aria-modal", "true");
      backdrop.innerHTML = `
        <div class="mgr-modal-dialog cal-modal-dialog">
          <div class="cal-modal-grabber" aria-hidden="true"><span></span></div>
          <div class="cal-modal-slide-wrap" id="cal-modal-slide-wrap">
            <div class="mgr-modal-head" id="cal-modal-head"></div>
            <div class="mgr-modal-body" id="cal-modal-body"></div>
          </div>
          <div class="cal-swipe-badge" id="cal-modal-swipe-badge"></div>
        </div>`;

      document.body.appendChild(backdrop);

      const dialogEl = backdrop.querySelector(".cal-modal-dialog");
      const slideWrapEl = backdrop.querySelector("#cal-modal-slide-wrap");
      const headEl = backdrop.querySelector("#cal-modal-head");
      const bodyEl = backdrop.querySelector("#cal-modal-body");
      const swipeBadgeEl = backdrop.querySelector("#cal-modal-swipe-badge");
      let dismissTimer = null;
      let enterTimer = null;

      function buildSlideMarkup(slideIdx) {
        const s = slides[slideIdx];
        const pagerHtml = slides.length > 1 ? `
          <div class="cal-modal-pager">
            <div class="cal-modal-dots" role="tablist" aria-label="切換當日詳情">
              ${slides.map((item, i) => `
                <button type="button" class="cal-modal-dot${i === slideIdx ? " active" : ""}" data-slide-to="${i}" title="${esc(item.label)}" aria-label="切換至${esc(item.label)}" aria-selected="${i === slideIdx ? "true" : "false"}"></button>
              `).join("")}
            </div>
            <span class="cal-modal-pager-meta">${slideIdx + 1} / ${slides.length} · 左右滑動切換</span>
          </div>` : "";

        if (s.mode === "activity") {
          const act = selActs[s.actIdx];
          const startTime = (act.start_date_local || "").slice(11, 16);
          const calText = act.calories !== null && act.calories !== undefined
            ? `${Number(act.calories).toLocaleString()} kcal`
            : (act.kilojoules ? `${Math.round(act.kilojoules).toLocaleString()} kJ` : "—");
          const stravaHref = act.url || (act.activity_id ? `https://www.strava.com/activities/${act.activity_id}` : "");
          const fitHref = act.export_original_url || (act.activity_id ? `https://www.strava.com/activities/${act.activity_id}/export_original` : "");

          const headHtml = `
            <div class="mgr-head">
              <div class="cal-modal-badges">
                <span class="badge badge-strava" style="border-left:3px solid ${sportColor(act.type)}">${esc(act.type)}</span>
                <span class="cal-modal-date">${esc(selTitle)}${startTime ? ` ${esc(startTime)}` : ""}${act.location ? ` · ${esc(act.location)}` : ""}</span>
              </div>
              <button type="button" class="cal-modal-pill cal-modal-close" data-cal-modal-close aria-label="關閉視窗" title="關閉">${ico("x", "ico")}</button>
            </div>
            <h3 class="cal-modal-title">${esc(act.name || act.type || "運動詳情")}</h3>
            ${pagerHtml}`;

          const quickHealthHtml = selHealth ? `
            <div class="cal-modal-health-strip">
              <div class="cal-modal-health-head">
                <span>當日 Garmin 健康快照</span>
              </div>
              <div class="cal-modal-health-inline">
                <span>睡眠 <strong>${selHealth.sl_h !== undefined ? `${selHealth.sl_h} hr` : "—"}</strong></span>
                <span>HRV <strong>${selHealth.hrv !== undefined ? `${selHealth.hrv} ms` : "—"}</strong></span>
                <span>靜心 <strong>${selHealth.rhr !== undefined ? `${selHealth.rhr} bpm` : "—"}</strong></span>
                <span>總熱量 <strong>${selHealth.cal_tot !== undefined ? `${selHealth.cal_tot.toLocaleString()} kcal` : "—"}</strong></span>
                ${selHealth.epoc !== undefined ? `<span>EPOC <strong>${selHealth.epoc}</strong></span>` : ""}
              </div>
            </div>` : "";

          const bodyHtml = `
            <div class="cal-modal-grid">
              <div class="health-chip">距離<strong>${act.distance_km} km</strong></div>
              <div class="health-chip">時間<strong>${esc(act.moving_time)}</strong></div>
              <div class="health-chip">總爬升<strong>${act.elevation_gain_m} m</strong></div>
              <div class="health-chip">平均心率<strong>${act.avg_hr ? Math.round(act.avg_hr) + " bpm" : "—"}</strong></div>
              <div class="health-chip">平均功率<strong>${act.avg_watts ? Math.round(act.avg_watts) + " W" : "—"}</strong></div>
              <div class="health-chip">平均速度<strong>${act.avg_speed_kmh ? act.avg_speed_kmh + " km/h" : "—"}</strong></div>
              <div class="health-chip">卡路里<strong>${calText}</strong></div>
            </div>
            ${(stravaHref || fitHref) ? `
              <div class="cal-modal-actions">
                ${stravaHref ? `<a class="cal-modal-action-link primary" href="${esc(stravaHref)}" target="_blank" rel="noopener noreferrer">${ico("external-link", "ico ico-sm")} 在 Strava 開啟</a>` : ""}
                ${fitHref ? `<a class="cal-modal-action-link" href="${esc(fitHref)}" target="_blank" rel="noopener noreferrer" title="從 Strava 下載原始 .fit 檔（需登入 Strava）">${ico("download", "ico ico-sm")} 下載 .fit 原始檔</a>` : ""}
              </div>` : ""}
            ${quickHealthHtml}`;

          return { headHtml, bodyHtml };
        }

        const headHtml = `
          <div class="mgr-head">
            <div class="cal-modal-badges">
              <span class="badge badge-garmin">Garmin 健康與恢復</span>
              <span class="cal-modal-date">${esc(selTitle)}</span>
            </div>
            <button type="button" class="cal-modal-pill cal-modal-close" data-cal-modal-close aria-label="關閉視窗" title="關閉">${ico("x", "ico")}</button>
          </div>
          <h3 class="cal-modal-title">每日睡眠 · HRV · 熱量 · EPOC 負荷</h3>
          ${pagerHtml}`;

        const actBackChips = selActs.length ? `
          <div class="cal-modal-health-strip">
            <div class="cal-modal-health-head"><span>當日運動紀錄</span></div>
            <div class="cal-modal-act-pills">
              ${selActs.map((a, idx) => `<button type="button" class="cal-modal-pill" data-switch-act="${idx}"><span class="cal-dot" style="background:${sportColor(a.type)}"></span> ${esc(a.name || a.type)}</button>`).join("")}
            </div>
          </div>` : "";

        return { headHtml, bodyHtml: `${buildHealthChipsHtml(selHealth)}${actBackChips}` };
      }

      function renderSlide(nextIdx, dir) {
        if (nextIdx < 0 || nextIdx >= slides.length) return false;
        curSlideIdx = nextIdx;
        const { headHtml, bodyHtml } = buildSlideMarkup(curSlideIdx);
        if (enterTimer) { clearTimeout(enterTimer); enterTimer = null; }
        slideWrapEl.classList.remove("dragging", "cal-enter");
        slideWrapEl.style.transition = "";
        slideWrapEl.style.transform = "";
        slideWrapEl.style.opacity = "";
        headEl.innerHTML = headHtml;
        bodyEl.innerHTML = bodyHtml;
        bodyEl.scrollTop = 0;
        if (dir) {
          slideWrapEl.style.setProperty("--enter-x", dir === "prev" ? "-26%" : "26%");
          void slideWrapEl.offsetWidth;
          slideWrapEl.classList.add("cal-enter");
          enterTimer = setTimeout(() => {
            slideWrapEl.classList.remove("cal-enter");
            slideWrapEl.style.removeProperty("--enter-x");
          }, 260);
        }
        return true;
      }

      function dismissWithSlide() {
        if (dismissTimer) return;
        dialogEl.style.transition = "transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease";
        dialogEl.style.transform = "translateY(105%)";
        dialogEl.style.opacity = "0";
        backdrop.style.transition = "opacity 0.20s ease";
        backdrop.style.opacity = "0";
        dismissTimer = setTimeout(() => closeCalModal(), 210);
      }

      renderSlide(curSlideIdx, null);

      const onKeyDown = e => {
        if (e.key === "Escape") { closeCalModal(); return; }
        if (e.key === "ArrowLeft" && curSlideIdx > 0) renderSlide(curSlideIdx - 1, "prev");
        if (e.key === "ArrowRight" && curSlideIdx < slides.length - 1) renderSlide(curSlideIdx + 1, "next");
      };
      document.addEventListener("keydown", onKeyDown);
      ACTIVE_MODAL_CLEANUP = () => {
        document.removeEventListener("keydown", onKeyDown);
        if (dismissTimer) { clearTimeout(dismissTimer); dismissTimer = null; }
        if (enterTimer) { clearTimeout(enterTimer); enterTimer = null; }
      };

      backdrop.addEventListener("click", e => {
        if (e.target === backdrop || e.target.closest("[data-cal-modal-close]")) {
          closeCalModal();
          return;
        }
        const dotBtn = e.target.closest("[data-slide-to]");
        if (dotBtn) {
          const targetIdx = Number(dotBtn.dataset.slideTo);
          if (targetIdx !== curSlideIdx) renderSlide(targetIdx, targetIdx > curSlideIdx ? "next" : "prev");
          return;
        }
        const swAct = e.target.closest("[data-switch-act]");
        if (swAct) {
          const aIdx = Number(swAct.dataset.switchAct || 0);
          const idx = slides.findIndex(s => s.mode === "activity" && s.actIdx === aIdx);
          if (idx >= 0) renderSlide(idx, idx > curSlideIdx ? "next" : "prev");
        }
      });

      /* 2D Gestures: horizontal swipe (switch slides) & vertical swipe-down (dismiss modal) */
      let gActive = false, gAxis = "", gStartX = 0, gStartY = 0, gStartTime = 0;
      let gLastDx = 0, gLastDy = 0, gStartedInHead = false, gBodyAtTop = true;

      const hideSwipeBadge = () => {
        if (!swipeBadgeEl) return;
        swipeBadgeEl.className = "cal-swipe-badge";
        swipeBadgeEl.textContent = "";
      };
      const showSwipeBadge = dx => {
        if (!swipeBadgeEl || Math.abs(dx) < 20) { hideSwipeBadge(); return; }
        const isPrev = dx > 0;
        const valid = isPrev ? curSlideIdx > 0 : curSlideIdx < slides.length - 1;
        const sideCls = isPrev ? "left" : "right";
        if (valid) {
          const target = slides[isPrev ? curSlideIdx - 1 : curSlideIdx + 1];
          swipeBadgeEl.textContent = isPrev ? `◀ ${target.label}` : `${target.label} ▶`;
        } else {
          swipeBadgeEl.textContent = isPrev ? "已是第一筆" : "已是最後一筆";
        }
        swipeBadgeEl.className = `cal-swipe-badge show ${sideCls}${valid ? "" : " edge"}`;
      };

      const onGestureStart = (x, y, target) => {
        if (dismissTimer) return;
        if (target && target.closest && target.closest("a, button, input, select, textarea")) return;
        gActive = true;
        gAxis = "";
        gStartX = x;
        gStartY = y;
        gStartTime = Date.now();
        gLastDx = 0;
        gLastDy = 0;
        gStartedInHead = Boolean(target && target.closest && target.closest(".mgr-modal-head, .cal-modal-grabber"));
        gBodyAtTop = !bodyEl || bodyEl.scrollTop <= 2;
      };

      const onGestureMove = (x, y, e) => {
        if (!gActive || dismissTimer) return;
        const dx = x - gStartX;
        const dy = y - gStartY;

        if (!gAxis) {
          if (slides.length > 1 && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
            gAxis = "x";
            slideWrapEl.classList.add("dragging");
            slideWrapEl.style.transition = "none";
          } else if (dy > 10 && (gStartedInHead || gBodyAtTop) && Math.abs(dy) > Math.abs(dx) * 1.05) {
            gAxis = "y-close";
            dialogEl.style.transition = "none";
            backdrop.style.transition = "none";
          } else if (Math.abs(dy) > 10) {
            gAxis = "scroll";
            gActive = false;
            return;
          }
        }

        if (gAxis === "x") {
          if (e && e.cancelable) e.preventDefault();
          gLastDx = dx;
          const canMove = (dx > 0 && curSlideIdx > 0) || (dx < 0 && curSlideIdx < slides.length - 1);
          const off = canMove ? Math.max(-110, Math.min(110, dx * 0.56)) : Math.max(-34, Math.min(34, dx * 0.16));
          const op = canMove ? Math.max(0.62, 1 - Math.abs(off) / 280) : 0.9;
          slideWrapEl.style.transform = `translateX(${off.toFixed(1)}px)`;
          slideWrapEl.style.opacity = op.toFixed(2);
          showSwipeBadge(dx);
        } else if (gAxis === "y-close") {
          if (e && e.cancelable) e.preventDefault();
          gLastDy = Math.max(0, dy);
          dialogEl.style.transform = `translateY(${gLastDy.toFixed(1)}px)`;
          const bgOp = Math.max(0.22, 1 - gLastDy / 420);
          backdrop.style.opacity = bgOp.toFixed(2);
        }
      };

      const onGestureEnd = () => {
        if (!gActive) return;
        const axis = gAxis;
        const dx = gLastDx;
        const dy = gLastDy;
        const elapsed = Math.max(1, Date.now() - gStartTime);
        gActive = false;
        gAxis = "";
        hideSwipeBadge();

        if (axis === "x") {
          slideWrapEl.classList.remove("dragging");
          const fast = elapsed < 260 && Math.abs(dx) > 28;
          if ((dx > 48 || (fast && dx > 0)) && curSlideIdx > 0) {
            renderSlide(curSlideIdx - 1, "prev");
          } else if ((dx < -48 || (fast && dx < 0)) && curSlideIdx < slides.length - 1) {
            renderSlide(curSlideIdx + 1, "next");
          } else {
            slideWrapEl.style.transition = "transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease";
            slideWrapEl.style.transform = "";
            slideWrapEl.style.opacity = "";
          }
        } else if (axis === "y-close") {
          const velocity = dy / elapsed;
          if (dy > 88 || (dy > 40 && velocity > 0.42)) {
            dismissWithSlide();
          } else {
            dialogEl.style.transition = "transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)";
            dialogEl.style.transform = "";
            backdrop.style.transition = "opacity 0.22s ease";
            backdrop.style.opacity = "";
          }
        }
      };

      dialogEl.addEventListener("pointerdown", e => {
        if (e.pointerType === "touch" || e.button !== 0) return;
        onGestureStart(e.clientX, e.clientY, e.target);
      });
      dialogEl.addEventListener("pointermove", e => {
        if (e.pointerType === "touch") return;
        onGestureMove(e.clientX, e.clientY, e);
      });
      dialogEl.addEventListener("pointerup", onGestureEnd);
      dialogEl.addEventListener("pointercancel", onGestureEnd);

      dialogEl.addEventListener("touchstart", e => {
        const t = e.touches && e.touches[0];
        if (t && e.touches.length === 1) onGestureStart(t.clientX, t.clientY, e.target);
      }, { passive: true });
      dialogEl.addEventListener("touchmove", e => {
        const t = e.touches && e.touches[0];
        if (t && e.touches.length === 1) onGestureMove(t.clientX, t.clientY, e);
      }, { passive: false });
      dialogEl.addEventListener("touchend", onGestureEnd, { passive: true });
      dialogEl.addEventListener("touchcancel", onGestureEnd, { passive: true });
    }

    const { enterStyle, enterCls, fadeCls, outHtml } = buildStageAnimMeta(anim, "cal-grid cal-grid-out");

    el.innerHTML = `
      <div class="cal-ios-shell">
        <div class="cal-pinned-top">
          <div class="cal-toolbar">
            <select class="cal-month-sel" id="cal-month-sel" aria-label="切換月份">${monthOpts}</select>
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
        </div>

        <div class="cal-bottom-scroll" id="cal-bottom-scroll">
          <div class="cal-day-section${fadeCls}" id="cal-day-section">${buildDayListHtml(CAL_SELECTED_DATE)}</div>

          <div class="cal-summary${fadeCls}" id="cal-month-summary">
            <div class="cal-summary-title">${esc(CAL_MONTH.replace("-", " 年 ") + " 月")} 摘要</div>
            <div class="cal-summary-row">
              <span class="cal-sum-tag" style="color:var(--strava)">運動</span>
              <span><strong>${mActs} 次</strong> · ${(mSec / 3600).toFixed(1)} 小時 · ${mKm.toFixed(1)} km · 爬升 ${Math.round(mElev).toLocaleString()} m${mStravaCal > 0 ? ` · 活動消耗 ${Math.round(mStravaCal).toLocaleString()} kcal` : ""}</span>
            </div>
            <div class="cal-summary-row">
              <span class="cal-sum-tag" style="color:var(--garmin)">健康月均</span>
              <span>睡眠 ${mSleepAvg !== null ? mSleepAvg.toFixed(1) + " hr" : "—"} · HRV ${mHrvAvg !== null ? Math.round(mHrvAvg) + " ms" : "—"} · 靜心 ${mRhrAvg !== null ? Math.round(mRhrAvg) + " bpm" : "—"} · 步數 ${mStepsAvg !== null ? Math.round(mStepsAvg).toLocaleString() : "—"} · 卡路里 ${mCalTotAvg !== null ? `總 ${Math.round(mCalTotAvg).toLocaleString()}（靜 ${mCalRestAvg !== null ? Math.round(mCalRestAvg).toLocaleString() : "—"} / 動 ${mCalActAvg !== null ? Math.round(mCalActAvg).toLocaleString() : "—"}）` : "—"}${mEpocDays > 0 ? ` · 月總 EPOC ${Math.round(mEpocSum).toLocaleString()}` : ""}</span>
            </div>
          </div>
        </div>
      </div>
    `;

    const calStage = el.querySelector("#cal-stage");
    const calGrid = el.querySelector("#cal-grid-active");
    const swipeBadge = el.querySelector("#cal-swipe-badge");
    finishStageTransition(calStage, calGrid, anim, ".cal-grid-out");

    const bottomScroll = el.querySelector("#cal-bottom-scroll");
    const daySection = el.querySelector("#cal-day-section");
    if (daySection) {
      daySection.addEventListener("click", e => {
        const row = e.target.closest(".cal-event-row[data-act-idx]");
        if (row) {
          openDetailModal("activity", row.dataset.date || CAL_SELECTED_DATE, Number(row.dataset.actIdx || 0));
          return;
        }
        const hBtn = e.target.closest("[data-open-health]");
        if (hBtn) {
          openDetailModal("health", hBtn.dataset.openHealth || CAL_SELECTED_DATE, 0);
        }
      });
    }

    const selectDateInPlace = dIso => {
      if (!dIso || dIso === CAL_SELECTED_DATE) return;
      CAL_SELECTED_DATE = dIso;
      saveCalendarState();
      el.querySelectorAll(".cal-cell[data-date]").forEach(c => {
        c.classList.toggle("selected", c.dataset.date === dIso);
      });
      if (daySection) daySection.innerHTML = buildDayListHtml(dIso);
      if (bottomScroll) bottomScroll.scrollTop = 0;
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
