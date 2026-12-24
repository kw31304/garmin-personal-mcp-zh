/* 共用核心工具：資料格式轉換、捲動狀態記憶、主題切換與吸頂子分頁控制 */
(() => {
  const GS = (window.GS = window.GS || {});
  GS.pages = GS.pages || {};

  const DATA = window.DASHBOARD_DATA || { strava: {}, garmin: {}, completeness: {} };
  let activeSubtab = "";

  function ssGet(key) {
    try { return sessionStorage.getItem(key); } catch (_) { return null; }
  }
  function ssSet(key, val) {
    try { sessionStorage.setItem(key, String(val)); } catch (_) {}
  }

  function getActiveSubtab() {
    return activeSubtab;
  }
  function setActiveSubtab(subId) {
    activeSubtab = subId || "";
  }

  function scrollStorageKey(pageKey, subId) {
    return subId ? `gs_scroll_${pageKey}_${subId}` : `gs_scroll_${pageKey}`;
  }
  function getDocScrollY() {
    return window.scrollY || window.pageYOffset || document.documentElement?.scrollTop || document.body?.scrollTop || 0;
  }
  function setDocScrollY(y, smooth = false) {
    const top = Number.isFinite(y) && y > 0 ? y : 0;
    if (typeof window.scrollTo === "function") {
      try {
        window.scrollTo({ top, left: 0, behavior: smooth ? "smooth" : "auto" });
      } catch (_) {
        window.scrollTo(0, top);
      }
    }
    if (document.documentElement) document.documentElement.scrollTop = top;
    if (document.body) document.body.scrollTop = top;
    const shell = document.getElementById("app-shell");
    if (shell) shell.scrollTop = top;
  }
  function saveScrollNow(pageKey) {
    ssSet(scrollStorageKey(pageKey, activeSubtab), Math.round(getDocScrollY()));
  }
  function restoreScrollNow(pageKey, subId) {
    const raw = ssGet(scrollStorageKey(pageKey, subId));
    const y = raw !== null ? Number(raw) : 0;
    setDocScrollY(Number.isFinite(y) && y > 0 ? y : 0, false);
  }
  function jumpToCalendarDate(dateIso, fromPage) {
    if (!dateIso) return;
    if (fromPage) saveScrollNow(fromPage);
    ssSet("gs_cal_month", String(dateIso).slice(0, 7));
    ssSet("gs_cal_date", String(dateIso));
    ssSet("gs_scroll_calendar", 0);
    if (typeof GS.navigate === "function") {
      GS.navigate("index.html", "calendar");
    } else {
      location.href = "index.html";
    }
  }

  const SPORT_COLORS = {
    Ride: "#fc5200",
    VirtualRide: "#fb923c",
    GravelRide: "#f59e0b",
    Run: "#10b981",
    TrailRun: "#34d399",
    WeightTraining: "#818cf8",
    Swim: "#00b4d8",
    Hike: "#a3e635",
    Other: "#94a3b8",
  };

  const TE_LABELS = {
    LACTATE_THRESHOLD: "乳酸閾值",
    TEMPO: "節奏耐力",
    AEROBIC_BASE: "有氧基礎",
    VO2_MAX: "最大攝氧量",
    ANAEROBIC_CAPACITY: "無氧耐力",
    SPEED: "速度訓練",
    RECOVERY: "恢復騎乘",
    NO_BENEFIT: "無顯著負荷",
    OVERREACHING: "過度負荷",
  };

  function fmtTeLabel(lbl) {
    return lbl ? (TE_LABELS[lbl] || lbl) : "";
  }
  function fmtClimbCat(cat) {
    return { 5: "HC", 4: "Cat 1", 3: "Cat 2", 2: "Cat 3", 1: "Cat 4" }[Number(cat)] || "";
  }
  function esc(v) {
    if (v === null || v === undefined) return "";
    return String(v).replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }
  function ico(name, cls = "ico") {
    return `<img src="icons/${esc(name)}.svg" alt="" class="${esc(cls)}" />`;
  }
  function fmtVal(v, suffix = "") {
    if (v === null || v === undefined || Number.isNaN(v)) {
      return '<span style="color:var(--muted)">尚無資料</span>';
    }
    return `${esc(v)}${suffix ? `<span class="kpi-unit">${esc(suffix)}</span>` : ""}`;
  }
  function sportColor(sp) {
    return SPORT_COLORS[sp] || "#64748b";
  }
  function actLink(a, label) {
    if (!a) return "";
    const text = label !== undefined ? label : (a.name || a.activity_id || "");
    const href = a.url || (a.activity_id ? `https://www.strava.com/activities/${a.activity_id}` : "");
    if (!href) return esc(text);
    return `<a class="act-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}${ico("external-link", "ico-raw")}</a>`;
  }
  function fitLink(a) {
    if (!a) return "";
    const href = a.export_original_url || (a.activity_id ? `https://www.strava.com/activities/${a.activity_id}/export_original` : "");
    if (!href) return "";
    return `<a class="fit-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="從 Strava 下載原始 .fit 檔（需登入 Strava）">${ico("download", "ico-raw")}.fit</a>`;
  }

  /* Theme Toggle */
  function getTheme() {
    return document.documentElement.dataset.theme === "light" ? "light" : "dark";
  }
  function applyTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("gs_theme", t); } catch (_) {}
    const btn = document.getElementById("theme-toggle");
    if (btn) {
      btn.innerHTML = ico(t === "dark" ? "sun" : "moon");
      btn.title = t === "dark" ? "切換為淺色主題" : "切換為深色主題";
      btn.setAttribute("aria-label", btn.title);
    }
    if (typeof CustomEvent === "function" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("gs:themechange", { detail: { theme: t } }));
    }
  }
  function initTheme() {
    applyTheme(getTheme());
    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      applyTheme(getTheme() === "dark" ? "light" : "dark");
    });
  }

  /* Level-2 Sub-Tabs */
  function bindSubtabs(contentRoot, tabs) {
    const pageKey = document.body.dataset.page || "";
    const dockSlot = document.getElementById("bottom-subtabs");
    const tabHost = dockSlot || contentRoot;
    const savedSub = ssGet(`gs_subtab_${pageKey}`);
    const hasSaved = Boolean(Array.isArray(tabs) && tabs.some(t => t.id === savedSub));
    const initialSub = hasSaved ? savedSub : (Array.isArray(tabs) && tabs[0] ? tabs[0].id : "");
    activeSubtab = initialSub;

    if (typeof contentRoot._subtabSwipeCleanup === "function") {
      try { contentRoot._subtabSwipeCleanup(); } catch (_) {}
      contentRoot._subtabSwipeCleanup = null;
    }

    if (dockSlot && Array.isArray(tabs)) {
      dockSlot.innerHTML = tabs.map(t => {
        const isAct = t.id === initialSub;
        const inner = t.icon ? ico(t.icon, "ico") : esc(t.label);
        const cls = `subtab-btn${t.icon ? " subtab-icon" : ""}${isAct ? " active" : ""}`;
        return `<button type="button" class="${cls}" data-sub="${esc(t.id)}" title="${esc(t.label)}" aria-label="${esc(t.label)}" aria-selected="${isAct ? "true" : "false"}">${inner}</button>`;
      }).join("");
    }
    if (initialSub) {
      contentRoot.querySelectorAll(".subpanel").forEach(p => p.classList.toggle("active", p.id === `sub-${initialSub}`));
    }

    let slideTimer = null;
    const activateSubtab = (target, opts = {}) => {
      if (!target || !Array.isArray(tabs) || !tabs.some(t => t.id === target)) return false;
      if (target === activeSubtab) {
        setDocScrollY(0, true);
        saveScrollNow(pageKey);
        return false;
      }
      saveScrollNow(pageKey);
      const prevPanel = contentRoot.querySelector(".subpanel.active");
      if (prevPanel) {
        prevPanel.classList.remove("dragging", "subtab-slide-in");
        prevPanel.style.transform = "";
        prevPanel.style.opacity = "";
        prevPanel.style.removeProperty("--sub-enter-x");
      }
      activeSubtab = target;
      ssSet(`gs_subtab_${pageKey}`, target);
      tabHost.querySelectorAll(".subtab-btn").forEach(b => {
        const on = b.dataset.sub === target;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      contentRoot.querySelectorAll(".subpanel").forEach(p => p.classList.toggle("active", p.id === `sub-${target}`));
      const nextPanel = contentRoot.querySelector(".subpanel.active");
      if (nextPanel && opts.dir) {
        if (slideTimer) { clearTimeout(slideTimer); slideTimer = null; }
        nextPanel.classList.remove("subtab-slide-in");
        nextPanel.style.setProperty("--sub-enter-x", opts.dir === "prev" ? "-22%" : "22%");
        void nextPanel.offsetWidth;
        nextPanel.classList.add("subtab-slide-in");
        slideTimer = setTimeout(() => {
          nextPanel.classList.remove("subtab-slide-in");
          nextPanel.style.removeProperty("--sub-enter-x");
        }, 260);
      }
      restoreScrollNow(pageKey, target);
      if (typeof CustomEvent === "function" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("gs:subtabchange", { detail: { subtab: target } }));
      }
      return true;
    };

    tabHost.querySelectorAll(".subtab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        activateSubtab(btn.dataset.sub);
      });
    });

    if (Array.isArray(tabs) && tabs.length > 1 && GS.swipe && typeof GS.swipe.bindHorizontalSwipe === "function") {
      let badgeEl = document.getElementById("subtab-swipe-badge");
      if (!badgeEl && document.body && typeof document.createElement === "function") {
        badgeEl = document.createElement("div");
        badgeEl.id = "subtab-swipe-badge";
        badgeEl.className = "cal-swipe-badge subtab-swipe-badge";
        badgeEl.dataset.baseClass = "cal-swipe-badge subtab-swipe-badge";
        document.body.appendChild(badgeEl);
      } else if (badgeEl) {
        badgeEl.dataset.baseClass = "cal-swipe-badge subtab-swipe-badge";
      }

      let suppressNextClick = false;
      const onCaptureClick = e => {
        if (!suppressNextClick) return;
        suppressNextClick = false;
        e.preventDefault();
        e.stopPropagation();
      };
      contentRoot.addEventListener("click", onCaptureClick, true);

      const getIdx = () => tabs.findIndex(t => t.id === activeSubtab);
      const unbindSwipe = GS.swipe.bindHorizontalSwipe({
        paneEl: contentRoot,
        getDragEl: () => contentRoot.querySelector(".subpanel.active"),
        badgeEl,
        canPrev: () => getIdx() > 0,
        canNext: () => {
          const i = getIdx();
          return i >= 0 && i < tabs.length - 1;
        },
        prevLabel: () => {
          const i = getIdx();
          return i > 0 ? `◀ ${tabs[i - 1].label}` : "";
        },
        nextLabel: () => {
          const i = getIdx();
          return (i >= 0 && i < tabs.length - 1) ? `${tabs[i + 1].label} ▶` : "";
        },
        edgePrevLabel: "已是第一個子分頁",
        edgeNextLabel: "已是最後一個子分頁",
        onPrev: () => {
          const i = getIdx();
          return i > 0 ? activateSubtab(tabs[i - 1].id, { dir: "prev" }) : false;
        },
        onNext: () => {
          const i = getIdx();
          return (i >= 0 && i < tabs.length - 1) ? activateSubtab(tabs[i + 1].id, { dir: "next" }) : false;
        },
        onSuppressClick: () => {
          suppressNextClick = true;
          setTimeout(() => { suppressNextClick = false; }, 80);
        },
        shouldIgnoreTarget: target => {
          if (!target || !target.closest) return false;
          if (target.closest(
            "input, textarea, select, option, " +
            ".seg-map-box, #seg-leaflet-map, .gm-style, .seg-elev-wrap, " +
            ".chart-wrap, .chart-svg, .ratio-bar, .donut-svg, .cat-bars, " +
            ".table-wrap, .subtabs, .grp-pills-bar, " +
            ".mgr-modal-backdrop, #starred-mgr-panel"
          )) return true;
          const histStage = target.closest(".hist-stage");
          if (histStage && histStage.closest(".subpanel")?.querySelector(".pager .page-btn")) {
            return true;
          }
          return false;
        },
      });

      contentRoot._subtabSwipeCleanup = () => {
        if (slideTimer) { clearTimeout(slideTimer); slideTimer = null; }
        contentRoot.removeEventListener("click", onCaptureClick, true);
        if (typeof unbindSwipe === "function") unbindSwipe();
        if (badgeEl && badgeEl.parentNode) badgeEl.parentNode.removeChild(badgeEl);
      };
    }
  }

  function renderMeta() {
    const updatedAt = DATA.generated_at || (DATA.completeness && DATA.completeness.checked_at) || "—";
    const metaEl = document.getElementById("meta-line");
    if (metaEl) {
      metaEl.textContent = `最後更新：${updatedAt}`;
    }
  }

  function initBottomDockGuard() {
    const vv = window.visualViewport;
    if (!vv || !vv.addEventListener) return;
    const syncKb = () => {
      const kbOpen = vv.height < (window.innerHeight || vv.height) - 130;
      document.body.classList?.toggle("kb-open", kbOpen);
    };
    vv.addEventListener("resize", syncKb);
  }

  GS.DATA = DATA;
  GS.core = {
    DATA,
    SPORT_COLORS,
    TE_LABELS,
    ssGet,
    ssSet,
    getActiveSubtab,
    setActiveSubtab,
    getDocScrollY,
    setDocScrollY,
    saveScrollNow,
    restoreScrollNow,
    jumpToCalendarDate,
    fmtTeLabel,
    fmtClimbCat,
    esc,
    ico,
    fmtVal,
    sportColor,
    actLink,
    fitLink,
    getTheme,
    applyTheme,
    initTheme,
    bindSubtabs,
    renderMeta,
    initBottomDockGuard,
  };
})();
