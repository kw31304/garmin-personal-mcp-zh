/* 訓練日曆活動與健康詳情彈窗（支援雙向手勢滑動與下拉關閉） */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, esc, ico, sportColor, fmtTeLabel, getTheme } = GS.core;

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

  function formatDayTitle(dIso) {
    const selObj = new Date(dIso + "T00:00:00");
    const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
    return `${dIso}（週${weekdays[selObj.getDay()]}）`;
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
        <div class="health-chip">體重 / 體脂 / VO2<strong>${selHealth.wt !== undefined ? `${selHealth.wt} kg` : "—"}${selHealth.fat !== undefined ? ` (${selHealth.fat}%)` : ""} / ${selHealth.vo2 !== undefined ? selHealth.vo2 : "—"}</strong></div>
        ${selHealth.mus_p !== undefined ? `<div class="health-chip">骨骼肌 / BMI<strong>${selHealth.mus_p}%${selHealth.mus_k !== undefined ? ` (${selHealth.mus_k} kg)` : ""} / ${selHealth.bmi ?? "—"}</strong></div>` : ""}
        ${selHealth.vfat !== undefined || selHealth.bmr !== undefined ? `<div class="health-chip">內臟脂肪 / BMR / 體齡<strong>${selHealth.vfat ?? "—"} / ${selHealth.bmr ? `${selHealth.bmr} kcal` : "—"} / ${selHealth.bage ? `${selHealth.bage} 歲` : "—"}</strong></div>` : ""}
      </div>`;
  }

  function buildBodyChipsHtml(rec) {
    if (!rec) return `<div class="cal-event-empty">當日無體組成紀錄</div>`;
    return `
      <div class="health-chips">
        <div class="health-chip">體重<strong>${rec.weight_kg} kg</strong></div>
        <div class="health-chip">BMI<strong>${rec.bmi !== undefined && rec.bmi !== null ? rec.bmi : "—"}</strong></div>
        <div class="health-chip">體脂肪率<strong>${rec.body_fat_pct !== undefined && rec.body_fat_pct !== null ? `${rec.body_fat_pct}%` : "—"}</strong></div>
        <div class="health-chip">體脂肪量<strong>${rec.body_fat_kg !== undefined && rec.body_fat_kg !== null ? `${rec.body_fat_kg} kg` : "—"}</strong></div>
        <div class="health-chip">骨骼肌率<strong>${rec.skeletal_muscle_pct !== undefined && rec.skeletal_muscle_pct !== null ? `${rec.skeletal_muscle_pct}%` : "—"}</strong></div>
        <div class="health-chip">骨骼肌重<strong>${rec.skeletal_muscle_kg !== undefined && rec.skeletal_muscle_kg !== null ? `${rec.skeletal_muscle_kg} kg` : "—"}</strong></div>
        <div class="health-chip">內臟脂肪<strong>${rec.visceral_fat !== undefined && rec.visceral_fat !== null ? rec.visceral_fat : "—"}</strong></div>
        <div class="health-chip">基礎代謝<strong>${rec.bmr_kcal !== undefined && rec.bmr_kcal !== null ? `${rec.bmr_kcal} kcal` : "—"}</strong></div>
        <div class="health-chip">身體年齡<strong>${rec.body_age !== undefined && rec.body_age !== null ? `${rec.body_age} 歲` : "—"}</strong></div>
      </div>`;
  }

  function openCalDetailModal({ mode, dateIso, actIdx = 0, bodyIdx = 0, bodyRecs = [], acts = [], health = null, items = null, healthByDate = null }) {
    closeCalModal();
    const selActs = Array.isArray(acts) ? acts : [];
    const selHealth = health || null;
    const isListMode = Array.isArray(items) && items.length > 0;
    const selBody = Array.isArray(bodyRecs) && bodyRecs.length
      ? bodyRecs
      : (selHealth && selHealth.wt !== undefined
        ? [{ date: dateIso, measured_at: dateIso, weight_kg: selHealth.wt, body_fat_pct: selHealth.fat, bmi: selHealth.bmi }]
        : []);
    const hasGarminCore = Boolean(selHealth && (
      selHealth.sl_h !== undefined || selHealth.hrv !== undefined || selHealth.rhr !== undefined
      || selHealth.steps !== undefined || selHealth.cal_tot !== undefined || selHealth.epoc !== undefined
      || selHealth.bb_h !== undefined || selHealth.hyd !== undefined || selHealth.vo2 !== undefined || selHealth.st !== undefined
    ));

    const slides = [];
    if (isListMode) {
      items.forEach((a, idx) => {
        const d = a.date || (a.start_date_local || "").slice(0, 10);
        slides.push({ mode: "activity", actIdx: idx, act: a, dateIso: d, label: a.name || a.type || "運動詳情" });
      });
    } else {
      selActs.forEach((a, idx) => {
        slides.push({ mode: "activity", actIdx: idx, act: a, dateIso, label: a.name || a.type || "運動詳情" });
      });
      if (hasGarminCore || (!selBody.length && selHealth)) {
        slides.push({ mode: "health", actIdx: -1, dateIso, label: "Garmin 健康數據" });
      }
      selBody.forEach((r, idx) => {
        slides.push({ mode: "body", bodyIdx: idx, bodyRec: r, dateIso, label: r.model ? `歐姆龍 ${r.model}` : "體組成" });
      });
    }
    if (!slides.length) return;

    let curSlideIdx = isListMode
      ? Math.max(0, Math.min(slides.length - 1, Number(actIdx || 0)))
      : slides.findIndex(s => s.mode === mode && (
        mode === "health"
        || (mode === "body" && s.bodyIdx === bodyIdx)
        || (mode === "activity" && s.actIdx === actIdx)
      ));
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
          <div class="mgr-modal-body" id="cal-modal-body">
            <div class="cal-modal-route" id="cal-modal-route" hidden>
              <div class="cal-modal-route-box" id="cal-modal-route-box"></div>
              <div class="cal-modal-route-legend">
                <span class="cal-modal-route-tag" id="cal-modal-route-tag">GPX 路線預覽</span>
                <span class="cal-modal-route-pts">
                  <span><i class="seg-map-dot-start"></i>起點</span>
                  <span><i class="seg-map-dot-end"></i>終點</span>
                </span>
              </div>
            </div>
            <div id="cal-modal-content"></div>
          </div>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    const dialogEl = backdrop.querySelector(".cal-modal-dialog");
    const slideWrapEl = backdrop.querySelector("#cal-modal-slide-wrap");
    const headEl = backdrop.querySelector("#cal-modal-head");
    const bodyEl = backdrop.querySelector("#cal-modal-body");
    const contentEl = backdrop.querySelector("#cal-modal-content");
    const routeEl = backdrop.querySelector("#cal-modal-route");
    const routeCtrl = GS.starredGeo?.createModalRouteMapController
      ? GS.starredGeo.createModalRouteMapController(routeEl, DATA?.google_maps_api_key || "", getTheme)
      : null;
    let dismissTimer = null;
    let enterTimer = null;

    function buildSlideMarkup(slideIdx) {
      const s = slides[slideIdx];
      const slideDateIso = s.dateIso || dateIso || "";
      const selTitle = slideDateIso ? formatDayTitle(slideDateIso) : "";
      const slideHealth = healthByDate ? (healthByDate[slideDateIso] || null) : selHealth;
      const navBtns = `
        <div class="cal-modal-dots">
          <button type="button" class="cal-modal-pill cal-modal-close" data-slide-to="${Math.max(0, slideIdx - 1)}" ${slideIdx <= 0 ? "disabled" : ""} aria-label="上一筆">${ico("chevron-left", "ico ico-sm")}</button>
          <button type="button" class="cal-modal-pill cal-modal-close" data-slide-to="${Math.min(slides.length - 1, slideIdx + 1)}" ${slideIdx >= slides.length - 1 ? "disabled" : ""} aria-label="下一筆">${ico("chevron-right", "ico ico-sm")}</button>
        </div>`;
      const pagerHtml = slides.length > 1 ? `
        <div class="cal-modal-pager">
          ${navBtns}
          <span class="cal-modal-pager-meta">${slideIdx + 1} / ${slides.length}</span>
        </div>` : "";

      if (s.mode === "activity") {
        const act = s.act || selActs[s.actIdx];
        const startTime = (act.start_date_local || "").slice(11, 16);
        const calText = act.calories !== null && act.calories !== undefined
          ? `${Number(act.calories).toLocaleString()} kcal`
          : (act.kilojoules ? `${Math.round(act.kilojoules).toLocaleString()} kJ` : "—");
        const stravaHref = act.url || (act.activity_id ? `https://www.strava.com/activities/${act.activity_id}` : "");
        const fitHref = act.export_original_url || (act.activity_id ? `https://www.strava.com/activities/${act.activity_id}/export_original` : "");

        if (s.mode === "body") {
        const rec = s.bodyRec || selBody[s.bodyIdx];
        const mTime = rec && rec.time ? ` ${rec.time}` : "";
        const headHtml = `
          <div class="mgr-head">
            <div class="cal-modal-badges">
              <span class="badge" style="color:#db2777;border-color:rgba(236,72,153,0.38)">${esc(rec?.model ? `歐姆龍 ${rec.model}` : "身體組成")}</span>
              <span class="cal-modal-date">${esc(selTitle)}${esc(mTime)}</span>
            </div>
            <button type="button" class="cal-modal-pill cal-modal-close" data-cal-modal-close aria-label="關閉視窗" title="關閉">${ico("x", "ico")}</button>
          </div>
          <h3 class="cal-modal-title">${rec ? `${rec.weight_kg} kg${rec.body_fat_pct != null ? ` · 體脂 ${rec.body_fat_pct}%` : ""}` : "身體組成"}</h3>
          ${pagerHtml}`;
        const quickLinks = (hasGarminCore || selActs.length) ? `
          <div class="cal-modal-health-strip">
            <div class="cal-modal-health-head"><span>同日紀錄</span></div>
            <div class="cal-modal-act-pills">
              ${hasGarminCore ? `<button type="button" class="cal-modal-pill" data-switch-mode="health"><span class="cal-dot" style="background:var(--garmin)"></span> Garmin 健康</button>` : ""}
              ${selActs.map((a, idx) => `<button type="button" class="cal-modal-pill" data-switch-act="${idx}"><span class="cal-dot" style="background:${sportColor(a.type)}"></span> ${esc(a.name || a.type)}</button>`).join("")}
            </div>
          </div>` : "";
        return { headHtml, bodyHtml: `${buildBodyChipsHtml(rec)}${quickLinks}` };
      }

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

        const quickHealthHtml = slideHealth ? `
          <div class="cal-modal-health-strip">
            <div class="cal-modal-health-head"><span>當日 Garmin 健康快照</span></div>
            <div class="cal-modal-health-inline">
              <span>睡眠 <strong>${slideHealth.sl_h !== undefined ? `${slideHealth.sl_h} hr` : "—"}</strong></span>
              <span>HRV <strong>${slideHealth.hrv !== undefined ? `${slideHealth.hrv} ms` : "—"}</strong></span>
              <span>靜心 <strong>${slideHealth.rhr !== undefined ? `${slideHealth.rhr} bpm` : "—"}</strong></span>
              <span>總熱量 <strong>${slideHealth.cal_tot !== undefined ? `${slideHealth.cal_tot.toLocaleString()} kcal` : "—"}</strong></span>
              ${slideHealth.epoc !== undefined ? `<span>EPOC <strong>${slideHealth.epoc}</strong></span>` : ""}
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

      if (s.mode === "body") {
        const rec = s.bodyRec || selBody[s.bodyIdx];
        const mTime = rec && rec.time ? ` ${rec.time}` : "";
        const headHtml = `
          <div class="mgr-head">
            <div class="cal-modal-badges">
              <span class="badge" style="color:#db2777;border-color:rgba(236,72,153,0.38)">${esc(rec?.model ? `歐姆龍 ${rec.model}` : "身體組成")}</span>
              <span class="cal-modal-date">${esc(selTitle)}${esc(mTime)}</span>
            </div>
            <button type="button" class="cal-modal-pill cal-modal-close" data-cal-modal-close aria-label="關閉視窗" title="關閉">${ico("x", "ico")}</button>
          </div>
          <h3 class="cal-modal-title">${rec ? `${rec.weight_kg} kg${rec.body_fat_pct != null ? ` · 體脂 ${rec.body_fat_pct}%` : ""}` : "身體組成"}</h3>
          ${pagerHtml}`;
        const quickLinks = (hasGarminCore || selActs.length) ? `
          <div class="cal-modal-health-strip">
            <div class="cal-modal-health-head"><span>同日紀錄</span></div>
            <div class="cal-modal-act-pills">
              ${hasGarminCore ? `<button type="button" class="cal-modal-pill" data-switch-mode="health"><span class="cal-dot" style="background:var(--garmin)"></span> Garmin 健康</button>` : ""}
              ${selActs.map((a, idx) => `<button type="button" class="cal-modal-pill" data-switch-act="${idx}"><span class="cal-dot" style="background:${sportColor(a.type)}"></span> ${esc(a.name || a.type)}</button>`).join("")}
            </div>
          </div>` : "";
        return { headHtml, bodyHtml: `${buildBodyChipsHtml(rec)}${quickLinks}` };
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

      const actBackChips = (selBody.length || selActs.length) ? `
        <div class="cal-modal-health-strip">
          <div class="cal-modal-health-head"><span>同日紀錄</span></div>
          <div class="cal-modal-act-pills">
            ${selBody.length ? `<button type="button" class="cal-modal-pill" data-switch-mode="body"><span class="cal-dot" style="background:#ec4899"></span> 身體組成</button>` : ""}
            ${selActs.map((a, idx) => `<button type="button" class="cal-modal-pill" data-switch-act="${idx}"><span class="cal-dot" style="background:${sportColor(a.type)}"></span> ${esc(a.name || a.type)}</button>`).join("")}
          </div>
        </div>` : "";

      return { headHtml, bodyHtml: `${buildHealthChipsHtml(slideHealth)}${actBackChips}` };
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
      if (contentEl) contentEl.innerHTML = bodyHtml;
      else bodyEl.innerHTML = bodyHtml;
      if (routeCtrl) {
        const activeSlide = slides[curSlideIdx];
        if (activeSlide && activeSlide.mode === "activity") {
          const activeAct = activeSlide.act || selActs[activeSlide.actIdx];
          routeCtrl.update(activeAct?.polyline || "", sportColor(activeAct?.type));
        } else {
          routeCtrl.update("", "");
        }
      }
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
      routeCtrl?.destroy();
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
      const swMode = e.target.closest("[data-switch-mode]");
      if (swMode) {
        const m = swMode.dataset.switchMode;
        const idx = slides.findIndex(s => s.mode === m);
        if (idx >= 0) renderSlide(idx, idx > curSlideIdx ? "next" : "prev");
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
          slideWrapEl.classList.remove("cal-enter");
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
        const off = canMove ? Math.max(-110, Math.min(110, dx * 0.56)) : Math.max(-44, Math.min(44, dx * 0.22));
        const op = canMove ? Math.max(0.62, 1 - Math.abs(off) / 280) : Math.max(0.84, 1 - Math.abs(off) / 260);
        slideWrapEl.style.transform = `translateX(${off.toFixed(1)}px)`;
        slideWrapEl.style.opacity = op.toFixed(2);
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

      if (axis === "x") {
        slideWrapEl.classList.remove("dragging");
        const fast = elapsed < 260 && Math.abs(dx) > 28;
        if ((dx > 48 || (fast && dx > 0)) && curSlideIdx > 0) {
          renderSlide(curSlideIdx - 1, "prev");
        } else if ((dx < -48 || (fast && dx < 0)) && curSlideIdx < slides.length - 1) {
          renderSlide(curSlideIdx + 1, "next");
        } else {
          slideWrapEl.style.transition = "transform 0.34s cubic-bezier(0.22, 1.28, 0.36, 1), opacity 0.22s ease";
          void slideWrapEl.offsetWidth;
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

  GS.calModal = {
    open: openCalDetailModal,
    close: closeCalModal,
    formatDayTitle,
  };
})();
