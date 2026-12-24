/* 星號路段詳情彈窗（支援雙向滑動切換路段、下拉關閉、快速編輯、地圖與挑戰清單） */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico, fmtClimbCat, ssSet, navigateToPage, jumpToCalendarDate } = GS.core;
  const { renderLineChart, bindChartTips } = GS.charts;
  const { prepareSegmentMap, mountSegmentMap } = GS.starredMap;
  const { fmtDurSec } = GS.starredPrefs;
  const { fmtSegGain, renderAttemptsSection } = GS.starredTable;

  let ACTIVE_CLEANUP = null;
  let ACTIVE_REFRESH = null;
  let ACTIVE_REFRESH_META = null;
  let ACTIVE_CTX = null;

  function closeDetailModal() {
    if (typeof ACTIVE_CLEANUP === "function") {
      const fn = ACTIVE_CLEANUP;
      ACTIVE_CLEANUP = null;
      fn();
    }
    ACTIVE_REFRESH = null;
    ACTIVE_REFRESH_META = null;
    ACTIVE_CTX = null;
    const el = document.getElementById("starred-detail-modal");
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function getQuickEditBox() {
    return document.querySelector("#starred-detail-modal #starred-quick-edit");
  }

  function isInteractiveTarget(target) {
    if (!target || !target.closest) return false;
    return Boolean(target.closest(
      ".seg-map-box, .seg-elev-wrap, #seg-trend-chart, #starred-quick-edit, [data-no-swipe], input, select, textarea, button, a"
    ));
  }

  function openDetailModal(ctx) {
    closeDetailModal();
    ACTIVE_CTX = ctx;

    const backdrop = document.createElement("div");
    backdrop.className = "mgr-modal-backdrop";
    backdrop.id = "starred-detail-modal";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "星號路段詳情");
    backdrop.innerHTML = `
      <div class="mgr-modal-dialog cal-modal-dialog seg-modal-dialog">
        <div class="cal-modal-grabber" aria-hidden="true"><span></span></div>
        <div class="cal-modal-slide-wrap" id="seg-modal-slide-wrap">
          <div class="mgr-modal-head" id="seg-modal-head"></div>
          <div class="mgr-modal-body" id="seg-modal-body"></div>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    const dialogEl = backdrop.querySelector(".seg-modal-dialog");
    const slideWrapEl = backdrop.querySelector("#seg-modal-slide-wrap");
    const headEl = backdrop.querySelector("#seg-modal-head");
    const bodyEl = backdrop.querySelector("#seg-modal-body");

    let mapCleanup = null;
    let renderSeq = 0;
    let dismissTimer = null;

    const clearMap = () => {
      if (typeof mapCleanup === "function") {
        try { mapCleanup(); } catch (_) {}
        mapCleanup = null;
      }
    };

    const getOrderedList = () => (ACTIVE_CTX.getOrderedSegs().ordered || []);

    const renderBodyStats = seg => {
      const pr = seg.official_pr || seg.best_local;
      const lat = seg.latest;
      const atts = seg.attempts || [];
      const avgSec = atts.length ? Math.round(atts.reduce((s, a) => s + (a.elapsed_seconds || 0), 0) / atts.length) : null;
      const vams = atts.filter(a => a.vam != null).map(a => Number(a.vam));
      const avgVam = vams.length ? Math.round(vams.reduce((s, v) => s + v, 0) / vams.length) : null;
      const spds = atts.filter(a => a.avg_speed_kmh != null).map(a => Number(a.avg_speed_kmh));
      const avgSpd = spds.length ? (spds.reduce((s, v) => s + v, 0) / spds.length).toFixed(1) : null;

      const targetStr = seg.target_time || "未設定";
      const diffTxt = seg.target_seconds && pr && pr.elapsed_seconds
        ? (pr.elapsed_seconds <= seg.target_seconds ? "已達成目標 ✓" : `距 PR 差 ${fmtDurSec(pr.elapsed_seconds - seg.target_seconds)}`)
        : (seg.target_seconds ? "尚無完賽成績可比較" : "點右上角「編輯」設定目標");
      const prSub = pr
        ? `${pr.date || "—"}${pr.vam ? ` · ${pr.vam} m/h` : (pr.avg_speed_kmh ? ` · ${pr.avg_speed_kmh} km/h` : "")}`
        : "尚未有挑戰紀錄";

      return `
        <div class="seg-modal-kpis">
          <div class="cal-modal-stat">
            <span>歷史最佳 PR</span>
            <strong style="color:var(--orange)">${pr ? esc(pr.elapsed_time) : "—"}</strong>
            <small>${esc(prSub)}</small>
          </div>
          <div class="cal-modal-stat">
            <span>目標時間</span>
            <strong>${esc(targetStr)}</strong>
            <small>${esc(diffTxt)}</small>
          </div>
          <div class="cal-modal-stat">
            <span>最近一次</span>
            <strong>${lat ? esc(lat.elapsed_time) : "—"}</strong>
            <small>${lat ? `${esc(lat.date)}${lat.vam != null ? ` · ${lat.vam} m/h` : ""}` : "尚未挑戰"}</small>
          </div>
          <div class="cal-modal-stat">
            <span>平均表現（${seg.attempt_count || 0} 次）</span>
            <strong>${avgSec ? esc(fmtDurSec(avgSec)) : "—"}</strong>
            <small>${avgVam != null ? `${avgVam} m/h` : "—"}${avgSpd != null ? ` · ${avgSpd} km/h` : ""}</small>
          </div>
        </div>`;
    };

    const renderTrendSection = seg => {
      const atts = seg.attempts || [];
      if (!atts.length) return "";
      const m = ACTIVE_CTX.getMetric();
      return `
        <div class="seg-modal-chart-wrap">
          <div class="seg-modal-chart-head">
            <span class="seg-att-title">完賽趨勢（${atts.length} 次）</span>
            <div class="seg-metric-tabs" id="starred-metric-tabs" data-no-swipe="1">
              <button type="button" class="btn btn-sm seg-metric-btn${m === "vam" ? " active" : ""}" data-metric="vam">VAM</button>
              <button type="button" class="btn btn-sm seg-metric-btn${m === "speed" ? " active" : ""}" data-metric="speed">均速</button>
              <button type="button" class="btn btn-sm seg-metric-btn${m === "min" ? " active" : ""}" data-metric="min">耗時</button>
            </div>
          </div>
          <div class="seg-modal-chart-box" id="seg-trend-chart" data-no-swipe="1"></div>
        </div>`;
    };

    const mountTrendChart = seg => {
      const chartBox = bodyEl.querySelector("#seg-trend-chart");
      if (!chartBox) return;
      const atts = seg.attempts || [];
      if (atts.length < 2) {
        chartBox.innerHTML = `<div class="cal-event-empty">累積 2 次以上紀錄即可繪製趨勢折線圖。</div>`;
        return;
      }
      const m = ACTIVE_CTX.getMetric();
      let targetLineSpec = null;
      if (seg.target_seconds > 0) {
        if (m === "min") {
          targetLineSpec = { value: Math.round((seg.target_seconds / 60) * 100) / 100, label: `目標 ${seg.target_time}`, color: "#10b981" };
        } else if (m === "vam" && seg.is_uphill && seg.elev_diff > 0) {
          const tVam = Math.round(seg.elev_diff / (seg.target_seconds / 3600));
          targetLineSpec = { value: tVam, label: `目標 ${tVam} m/h`, color: "#10b981" };
        } else if (m === "speed" && seg.distance_m > 0) {
          const tSpd = Math.round(((seg.distance_m / 1000) / (seg.target_seconds / 3600)) * 10) / 10;
          targetLineSpec = { value: tSpd, label: `目標 ${tSpd} km/h`, color: "#10b981" };
        }
      }
      const metricSpec = m === "vam"
        ? { key: "vam", label: "VAM", color: "#f59e0b", unit: "m/h" }
        : m === "min"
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
      chartBox.innerHTML = renderLineChart("chart-starred-modal", chartItems, [
        { key: metricSpec.key, label: metricSpec.label, color: metricSpec.color },
      ], metricSpec.unit, {
        targetLine: targetLineSpec,
        tipFormatter: d => `${d.date} ${d.activity_name}：${d.elapsed_time}${d.vam ? ` ｜ VAM ${d.vam} m/h` : ""} ｜ ${d.avg_speed_kmh ?? "—"} km/h${d.avg_hr ? ` ｜ ${Math.round(d.avg_hr)} bpm` : ""}`,
      });
      bindChartTips(chartBox);
    };

    const bindAttemptsEvents = seg => {
      const wrap = bodyEl.querySelector("#seg-att-wrap");
      if (!wrap) return;
      wrap.querySelectorAll(".seg-sort-btn[data-sort]").forEach(btn => {
        btn.addEventListener("click", () => {
          ACTIVE_CTX.onChangeAttSort(btn.dataset.sort);
          wrap.innerHTML = renderAttemptsSection(seg, ACTIVE_CTX.getAttState());
          bindAttemptsEvents(seg);
        });
      });
      wrap.querySelector("#seg-att-more-btn")?.addEventListener("click", () => {
        ACTIVE_CTX.onToggleShowAllAtts();
        wrap.innerHTML = renderAttemptsSection(seg, ACTIVE_CTX.getAttState());
        bindAttemptsEvents(seg);
      });
      wrap.querySelectorAll(".seg-att-date-btn[data-cal-date]").forEach(btn => {
        btn.addEventListener("click", () => {
          const dt = btn.dataset.calDate;
          if (!dt) return;
          closeDetailModal();
          if (typeof jumpToCalendarDate === "function") jumpToCalendarDate(dt);
          else {
            ssSet("gs_cal_month", dt.slice(0, 7));
            ssSet("gs_cal_date", dt);
            navigateToPage?.("index.html");
          }
        });
      });
    };

    const buildHeadHtml = (seg, idx, ordered) => {
      const grp = seg.group || null;
      const cat = fmtClimbCat(seg.climb_category);
      const hasPrev = idx > 0;
      const hasNext = idx >= 0 && idx < ordered.length - 1;
      const quickOpen = ACTIVE_CTX.isQuickEditOpen();
      const specs = [
        `${seg.distance_km} km`,
        fmtSegGain(seg),
        seg.average_grade !== null && seg.average_grade !== undefined ? `均坡 ${seg.average_grade}%` : null,
      ].filter(Boolean).join(" · ");

      return `
        <div class="seg-modal-toprow">
          <div class="cal-modal-badges">
            <span class="badge" style="color:#fc5200;border-color:rgba(252,82,0,0.38)">Strava 路段</span>
            ${cat ? `<span class="badge">${esc(cat)}</span>` : ""}
            ${grp ? `<span class="badge" style="border-color:${esc(grp.color)}"><i class="grp-dot" style="background:${esc(grp.color)};margin-right:4px"></i>${esc(grp.name)}</span>` : ""}
            ${seg.pinned ? `<span class="badge warn">★ 已釘選</span>` : ""}
          </div>
          <div class="seg-modal-top-actions">
            <button type="button" class="btn btn-sm${quickOpen ? " active" : ""}" id="seg-modal-quick-btn" title="快速編輯名稱／目標／群組">編輯</button>
            <button type="button" class="cal-modal-pill cal-modal-close" id="seg-modal-close-btn" aria-label="關閉視窗">${ico("x", "ico ico-sm")}</button>
          </div>
        </div>
        <div class="seg-modal-title-row">
          <h3 class="cal-modal-title">${esc(seg.display_name)}</h3>
          <a class="seg-att-link" href="${esc(seg.url || `https://www.strava.com/segments/${seg.id}`)}" target="_blank" rel="noopener noreferrer" title="在 Strava 開啟路段">Strava${ico("external-link", "ico-raw")}</a>
        </div>
        ${seg.has_custom_name || seg.note ? `
          <div class="seg-modal-subnote">
            ${seg.has_custom_name ? `<span>原名：${esc(seg.original_name)}</span>` : ""}
            ${seg.note ? `<span class="seg-note-pill">${esc(seg.note)}</span>` : ""}
          </div>` : ""}
        <div class="cal-modal-pager">
          <div class="seg-modal-stepper">
            <button type="button" class="cal-modal-pill seg-step-btn" id="seg-modal-prev" ${hasPrev ? "" : "disabled"} aria-label="上一個路段">‹</button>
            <span class="seg-modal-counter">${idx >= 0 ? `${idx + 1} / ${ordered.length}` : "自訂檢視"}</span>
            <button type="button" class="cal-modal-pill seg-step-btn" id="seg-modal-next" ${hasNext ? "" : "disabled"} aria-label="下一個路段">›</button>
          </div>
          <span class="cal-modal-pager-meta">${esc(specs)}</span>
        </div>`;
    };

    const bindHeadEvents = () => {
      headEl.querySelector("#seg-modal-close-btn")?.addEventListener("click", closeDetailModal);
      headEl.querySelector("#seg-modal-quick-btn")?.addEventListener("click", () => {
        const next = ACTIVE_CTX.toggleQuickEdit();
        headEl.querySelector("#seg-modal-quick-btn")?.classList.toggle("active", next);
      });
      headEl.querySelector("#seg-modal-prev")?.addEventListener("click", () => stepSlide(-1));
      headEl.querySelector("#seg-modal-next")?.addEventListener("click", () => stepSlide(1));
    };

    const resolveActive = allowFallback => {
      const { allSegs, ordered = [] } = ACTIVE_CTX.getOrderedSegs();
      const curId = ACTIVE_CTX.getCurId();
      let idx = ordered.findIndex(s => s.id === curId);
      let seg = idx >= 0 ? ordered[idx] : allSegs.find(s => s.id === curId);
      if (!seg && allowFallback && ordered.length) {
        idx = 0;
        seg = ordered[0];
        ACTIVE_CTX.onChangeId(seg.id, { silent: true });
      }
      return { seg, idx, ordered };
    };

    const renderCurrent = (dir = "", keepScroll = false) => {
      const seq = ++renderSeq;
      clearMap();
      const { seg, idx, ordered } = resolveActive(true);
      if (!seg) { closeDetailModal(); return; }

      headEl.innerHTML = buildHeadHtml(seg, idx, ordered);
      bindHeadEvents();
      const prevScroll = keepScroll ? bodyEl.scrollTop : 0;
      const mapCtx = prepareSegmentMap(seg);
      bodyEl.innerHTML = `
        <div id="starred-quick-edit" style="display:none"></div>
        ${mapCtx.mapSectionHtml}
        ${renderBodyStats(seg)}
        ${renderTrendSection(seg)}
        <div class="seg-att-wrap" id="seg-att-wrap">${renderAttemptsSection(seg, ACTIVE_CTX.getAttState())}</div>`;
      bodyEl.scrollTop = prevScroll;

      if (ACTIVE_CTX.isQuickEditOpen()) ACTIVE_CTX.renderQuickEdit();
      if (mapCtx.hasMapPts) {
        mapCleanup = mountSegmentMap(bodyEl, mapCtx, () => renderSeq === seq && Boolean(backdrop.isConnected));
      }

      bodyEl.querySelectorAll(".seg-metric-btn[data-metric]").forEach(btn => {
        btn.addEventListener("click", () => {
          ACTIVE_CTX.onChangeMetric(btn.dataset.metric);
          bodyEl.querySelectorAll(".seg-metric-btn").forEach(b => b.classList.toggle("active", b.dataset.metric === ACTIVE_CTX.getMetric()));
          mountTrendChart(seg);
        });
      });
      mountTrendChart(seg);
      bindAttemptsEvents(seg);

      if (dir) {
        slideWrapEl.classList.remove("cal-enter");
        slideWrapEl.style.transition = "none";
        slideWrapEl.style.transform = `translateX(${dir === "next" ? 42 : -42}px)`;
        slideWrapEl.style.opacity = "0.28";
        void slideWrapEl.offsetWidth;
        slideWrapEl.style.transition = "transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease";
        slideWrapEl.style.transform = "";
        slideWrapEl.style.opacity = "";
      } else if (!keepScroll) {
        slideWrapEl.classList.remove("cal-enter");
        void slideWrapEl.offsetWidth;
        slideWrapEl.classList.add("cal-enter");
      }
    };

    const stepSlide = delta => {
      const ordered = getOrderedList();
      if (ordered.length < 2) return;
      const curIdx = ordered.findIndex(s => s.id === ACTIVE_CTX.getCurId());
      const nextIdx = curIdx + delta;
      if (curIdx < 0 || nextIdx < 0 || nextIdx >= ordered.length) return;
      ACTIVE_CTX.onChangeId(ordered[nextIdx].id);
      renderCurrent(delta > 0 ? "next" : "prev", false);
    };

    const dismissWithSlide = () => {
      if (dismissTimer) return;
      dialogEl.style.transition = "transform 0.22s cubic-bezier(0.32, 0, 0.67, 0)";
      dialogEl.style.transform = "translateY(105%)";
      backdrop.style.transition = "opacity 0.20s ease";
      backdrop.style.opacity = "0";
      dismissTimer = setTimeout(closeDetailModal, 210);
    };

    backdrop.addEventListener("click", e => {
      if (e.target === backdrop) closeDetailModal();
    });

    const onKeyDown = e => {
      const mgrOpen = Boolean(document.getElementById("starred-mgr-panel")?.style.display === "flex");
      if (mgrOpen) return;
      if (e.key === "Escape") closeDetailModal();
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft") { e.preventDefault(); stepSlide(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stepSlide(1); }
    };
    document.addEventListener("keydown", onKeyDown);

    // 雙向滑動手勢（避開地圖、海拔剖面、趨勢圖與表單輸入）
    let gActive = false, gAxis = "", gStartX = 0, gStartY = 0, gStartTime = 0, gLastDx = 0, gLastDy = 0;
    let gStartedInHead = false, gBodyAtTop = false, gBlockSwipeX = false;

    const onGestureStart = (x, y, target) => {
      if (dismissTimer) return;
      gActive = true;
      gAxis = "";
      gStartX = x;
      gStartY = y;
      gStartTime = Date.now();
      gLastDx = 0;
      gLastDy = 0;
      gStartedInHead = Boolean(target?.closest?.(".mgr-modal-head, .cal-modal-grabber"));
      gBodyAtTop = !bodyEl || bodyEl.scrollTop <= 2;
      gBlockSwipeX = !gStartedInHead && isInteractiveTarget(target);
    };

    const onGestureMove = (x, y, e) => {
      if (!gActive || dismissTimer) return;
      const dx = x - gStartX;
      const dy = y - gStartY;
      const ordered = getOrderedList();
      if (!gAxis) {
        if (!gBlockSwipeX && ordered.length > 1 && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          gAxis = "x";
          slideWrapEl.classList.remove("cal-enter");
          slideWrapEl.classList.add("dragging");
          slideWrapEl.style.transition = "none";
        } else if (dy > 12 && (gStartedInHead || gBodyAtTop) && !gBlockSwipeX && Math.abs(dy) > Math.abs(dx) * 1.1) {
          gAxis = "y-close";
          dialogEl.style.transition = "none";
          backdrop.style.transition = "none";
        } else if (Math.abs(dy) > 10 || Math.abs(dx) > 14) {
          gAxis = "scroll";
          gActive = false;
          return;
        }
      }
      if (gAxis === "x") {
        if (e && e.cancelable) e.preventDefault();
        gLastDx = dx;
        const curIdx = ordered.findIndex(s => s.id === ACTIVE_CTX.getCurId());
        const canMove = (dx > 0 && curIdx > 0) || (dx < 0 && curIdx >= 0 && curIdx < ordered.length - 1);
        const off = canMove ? Math.max(-105, Math.min(105, dx * 0.54)) : Math.max(-36, Math.min(36, dx * 0.2));
        slideWrapEl.style.transform = `translateX(${off.toFixed(1)}px)`;
        slideWrapEl.style.opacity = Math.max(0.64, 1 - Math.abs(off) / 280).toFixed(2);
      } else if (gAxis === "y-close") {
        if (e && e.cancelable) e.preventDefault();
        gLastDy = Math.max(0, dy);
        dialogEl.style.transform = `translateY(${gLastDy.toFixed(1)}px)`;
        backdrop.style.opacity = Math.max(0.22, 1 - gLastDy / 420).toFixed(2);
      }
    };

    const onGestureEnd = () => {
      if (!gActive) return;
      const axis = gAxis, dx = gLastDx, dy = gLastDy;
      const elapsed = Math.max(1, Date.now() - gStartTime);
      gActive = false;
      gAxis = "";
      if (axis === "x") {
        slideWrapEl.classList.remove("dragging");
        const ordered = getOrderedList();
        const curIdx = ordered.findIndex(s => s.id === ACTIVE_CTX.getCurId());
        const fast = elapsed < 260 && Math.abs(dx) > 28;
        if ((dx > 50 || (fast && dx > 0)) && curIdx > 0) stepSlide(-1);
        else if ((dx < -50 || (fast && dx < 0)) && curIdx >= 0 && curIdx < ordered.length - 1) stepSlide(1);
        else {
          slideWrapEl.style.transition = "transform 0.3s cubic-bezier(0.22, 1.24, 0.36, 1), opacity 0.2s ease";
          slideWrapEl.style.transform = "";
          slideWrapEl.style.opacity = "";
        }
      } else if (axis === "y-close") {
        if (dy > 88 || (dy > 40 && dy / elapsed > 0.42)) dismissWithSlide();
        else {
          dialogEl.style.transition = "transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)";
          dialogEl.style.transform = "";
          backdrop.style.transition = "opacity 0.2s ease";
          backdrop.style.opacity = "";
        }
      }
    };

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

    ACTIVE_CLEANUP = () => {
      if (dismissTimer) clearTimeout(dismissTimer);
      clearMap();
      document.removeEventListener("keydown", onKeyDown);
    };
    ACTIVE_REFRESH = keepScroll => renderCurrent("", keepScroll);
    ACTIVE_REFRESH_META = () => {
      const { seg, idx, ordered } = resolveActive(false);
      if (!seg) return;
      headEl.innerHTML = buildHeadHtml(seg, idx, ordered);
      bindHeadEvents();
      const kpiWrap = bodyEl.querySelector(".seg-modal-kpis");
      if (kpiWrap) kpiWrap.outerHTML = renderBodyStats(seg);
      mountTrendChart(seg);
    };

    renderCurrent("", false);
  }

  function refreshDetailModal(keepScroll = true) {
    if (typeof ACTIVE_REFRESH === "function") ACTIVE_REFRESH(keepScroll);
  }

  function refreshDetailModalMeta() {
    if (typeof ACTIVE_REFRESH_META === "function") ACTIVE_REFRESH_META();
  }

  function isOpen() {
    return Boolean(document.getElementById("starred-detail-modal"));
  }

  GS.starredDetailModal = {
    open: openDetailModal,
    close: closeDetailModal,
    refresh: refreshDetailModal,
    refreshMeta: refreshDetailModalMeta,
    isOpen,
    getQuickEditBox,
  };
})();
