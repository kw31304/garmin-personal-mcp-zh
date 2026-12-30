/* Garmin + Strava 多頁儀錶板共用啟動入口與無刷新軟切換路由 */
(() => {
  const GS = (window.GS = window.GS || {});
  const core = GS.core;
  const sync = GS.sync;
  if (!core) return;

  const PAGE_CONFIG = {
    calendar: {
      href: "index.html",
      title: "訓練日曆",
      subtitle: "Garmin 健康指標與 Strava 運動紀錄整合於同一張日曆",
      rootId: "page-calendar",
      scripts: ["assets/js/core.js", "assets/js/swipe.js", "assets/js/sync.js", "assets/js/settings-modal.js", "assets/js/starred-geo.js", "assets/js/cal-modal.js", "assets/js/page-calendar.js"],
    },
    sport: {
      href: "sport.html",
      title: "運動統計",
      subtitle: "追蹤運動里程碑、訓練趨勢、活動清單與星號路段表現",
      rootId: "page-sport",
      scripts: [
        "assets/js/core.js",
        "assets/js/charts.js",
        "assets/js/swipe.js",
        "assets/js/sync.js",
        "assets/js/settings-modal.js",
        "assets/js/starred-prefs.js",
        "assets/js/starred-geo.js",
        "assets/js/starred-elev.js",
        "assets/js/starred-map.js",
        "assets/js/starred-modal.js",
        "assets/js/starred-table.js",
        "assets/js/starred-detail-modal.js",
        "assets/js/starred-ui.js",
        "assets/js/cal-modal.js",
        "assets/js/sport-overview-data.js",
        "assets/js/sport-overview.js",
        "assets/js/sport-milestones.js",
        "assets/js/page-sport.js",
      ],
    },
    health: {
      href: "health.html",
      title: "健康趨勢",
      subtitle: "掌握睡眠品質、恢復壓力指標、EPOC 負荷與身體組成",
      rootId: "page-health",
      scripts: ["assets/js/core.js", "assets/js/charts.js", "assets/js/swipe.js", "assets/js/sync.js", "assets/js/settings-modal.js", "assets/js/health-body.js", "assets/js/page-health.js"],
    },
    sync: {
      href: "sync.html",
      title: "資料完整度",
      subtitle: "檢視 Garmin 與 Strava 本機快取覆蓋狀態並執行智慧同步",
      rootId: "page-sync",
      scripts: ["assets/js/core.js", "assets/js/sync.js", "assets/js/settings-modal.js"],
    },
  };

  let activePageKey = document.body.dataset.page || "calendar";
  let navSeq = 0;
  const loadedScripts = new Set();
  const inflightScripts = new Map();
  const ASSET_VER = (() => {
    const cur = document.currentScript?.getAttribute("src") || "";
    const m = cur.match(/[?&]v=([a-zA-Z0-9_-]+)/);
    return m ? m[1] : "";
  })();
  const withAssetVer = src => (ASSET_VER && !src.includes("?") ? `${src}?v=${ASSET_VER}` : src);

  function normScriptPath(src) {
    try {
      return new URL(src, location.href).pathname;
    } catch (_) {
      return String(src || "");
    }
  }

  document.querySelectorAll("script[src]").forEach(s => {
    loadedScripts.add(normScriptPath(s.getAttribute("src") || s.src));
  });

  function loadScriptOnce(src) {
    const key = normScriptPath(src);
    if (loadedScripts.has(key)) return Promise.resolve();
    if (inflightScripts.has(key)) return inflightScripts.get(key);
    const p = new Promise((resolve, reject) => {
      const sc = document.createElement("script");
      sc.src = withAssetVer(src);
      sc.async = false;
      sc.onload = () => {
        loadedScripts.add(key);
        inflightScripts.delete(key);
        resolve();
      };
      sc.onerror = () => {
        inflightScripts.delete(key);
        reject(new Error(`Failed to load ${src}`));
      };
      document.body.appendChild(sc);
    });
    inflightScripts.set(key, p);
    return p;
  }

  async function ensurePageScripts(pageKey) {
    const cfg = PAGE_CONFIG[pageKey];
    if (!cfg) return;
    for (const src of cfg.scripts) {
      await loadScriptOnce(src);
    }
  }

  function pageKeyFromUrl(urlStr) {
    try {
      const p = new URL(urlStr, location.href).pathname.split("/").pop() || "index.html";
      for (const [k, cfg] of Object.entries(PAGE_CONFIG)) {
        if (cfg.href === p || (k === "calendar" && (p === "" || p === "/"))) return k;
      }
    } catch (_) {}
    return null;
  }

  function updateNavHighlight(pageKey) {
    document.querySelectorAll("[data-nav]").forEach(link => {
      link.classList.toggle("active", link.dataset.nav === pageKey);
    });
  }

  function scheduleIdlePrefetch(currentPage) {
    if (location.protocol === "file:" || typeof fetch !== "function") return;
    const run = () => {
      const seen = new Set();
      Object.entries(PAGE_CONFIG).forEach(([k, cfg]) => {
        if (k === currentPage) return;
        cfg.scripts.forEach(src => {
          const path = normScriptPath(src);
          if (loadedScripts.has(path) || seen.has(path)) return;
          seen.add(path);
          fetch(withAssetVer(src), { credentials: "same-origin" }).catch(() => {});
        });
      });
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(run, { timeout: 1800 });
    } else {
      setTimeout(run, 900);
    }
  }

  async function navigateTo(targetHref, explicitPageKey = null, opts = {}) {
    const push = opts.push !== false;
    const targetKey = explicitPageKey || pageKeyFromUrl(targetHref);
    const cfg = targetKey ? PAGE_CONFIG[targetKey] : null;
    if (!cfg || location.protocol === "file:" || typeof history === "undefined" || typeof history.pushState !== "function") {
      location.href = targetHref;
      return;
    }

    const seq = ++navSeq;
    core.saveScrollNow(activePageKey);
    updateNavHighlight(targetKey);

    try {
      await ensurePageScripts(targetKey);
    } catch (_) {
      location.href = targetHref;
      return;
    }
    if (seq !== navSeq) return;

    if (typeof GS.cleanupActivePage === "function") {
      try { GS.cleanupActivePage(); } catch (_) {}
      GS.cleanupActivePage = null;
    }
    core.closeHeaderSearch?.();
    core.syncHeaderSearchBtn?.();
    GS.calModal?.close?.();
    GS.starredDetailModal?.close?.();
    GS.settingsModal?.close?.();
    document.body?.classList?.remove("mgr-open");
    document.querySelectorAll?.("body > #starred-mgr-panel").forEach(n => n.remove?.());

    const subDock = document.getElementById("bottom-subtabs");
    if (subDock) subDock.innerHTML = "";
    core.setActiveSubtab("");

    const titleEl = document.querySelector(".page-title");
    const subEl = document.querySelector(".page-subtitle");
    if (titleEl) titleEl.textContent = cfg.title;
    if (subEl) subEl.textContent = cfg.subtitle;
    document.title = `${cfg.title} － Garmin 健康 ＋ Strava 運動`;
    document.body.dataset.page = targetKey;
    activePageKey = targetKey;

    const mainEl = document.querySelector("main");
    if (mainEl) {
      if (typeof mainEl._subtabSwipeCleanup === "function") {
        try { mainEl._subtabSwipeCleanup(); } catch (_) {}
        mainEl._subtabSwipeCleanup = null;
      }
      mainEl._activateSubtab = null;
      mainEl.id = cfg.rootId;
      mainEl.innerHTML = "";
    }

    if (push) {
      try {
        history.pushState({ page: targetKey }, "", targetHref);
      } catch (_) {}
    }

    const renderPage = GS.pages && GS.pages[targetKey];
    if (typeof renderPage === "function") renderPage();

    core.restoreScrollNow(targetKey, core.getActiveSubtab());
    GS.sync?.updateHeaderSyncBtn?.();

    const params = new URLSearchParams(location.search || "");
    if (targetKey === "sync" && params.get("start_sync") === "1") {
      GS.sync?.triggerHeaderSync?.("sync");
    } else if (targetKey === "sync") {
      GS.sync?.detectServerMode?.(false);
    }
  }

  GS.navigate = (href, pageKey) => navigateTo(href, pageKey, { push: true });

  function initPullToRefresh() {
    if (typeof document === "undefined" || !document.body) return;
    const wrapEl = document.querySelector(".wrap");
    if (!wrapEl || typeof wrapEl.addEventListener !== "function") return;

    const pill = document.createElement("div");
    pill.className = "ptr-pill";
    pill.setAttribute("aria-live", "polite");
    pill.innerHTML = `${core.ico("refresh-cw")}<span class="ptr-label">繼續下拉重新整理</span>`;
    document.body.appendChild(pill);
    const labelEl = pill.querySelector(".ptr-label");
    const iconEl = pill.querySelector("img.ico");

    const getThreshold = () => Math.max(120, Math.round((window.innerHeight || screen?.height || 720) / 4));
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let engaged = false;
    let ready = false;
    let refreshing = false;

    const resetVisual = (immediate = false) => {
      ready = false;
      pill.classList.remove("dragging", "visible", "ready", "loading");
      pill.style.transform = "";
      wrapEl.style.transition = immediate ? "" : "transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)";
      wrapEl.style.transform = "";
      if (!immediate) {
        setTimeout(() => {
          if (!tracking && !refreshing) wrapEl.style.transition = "";
        }, 260);
      }
      if (iconEl) iconEl.style.transform = "";
      if (labelEl) labelEl.textContent = "繼續下拉重新整理";
    };

    const shouldIgnore = target => {
      if (!target || !target.closest) return false;
      return Boolean(target.closest(
        ".mgr-modal-backdrop, #starred-mgr-panel, .seg-map-canvas, #seg-leaflet-map, .gm-style, .chart-wrap, .chart-svg, .ratio-bar, .seg-elev-wrap, input, textarea, select"
      ));
    };

    const atTop = target => {
      const shell = document.getElementById("app-shell");
      if (core.getDocScrollY() > 2 || (shell && shell.scrollTop > 2)) return false;
      if (target && target.closest) {
        const calScroll = target.closest(".cal-bottom-scroll");
        if (calScroll && calScroll.scrollTop > 2) return false;
      }
      return true;
    };

    window.addEventListener("touchstart", e => {
      if (refreshing || !e.touches || e.touches.length !== 1) return;
      if (!atTop(e.target) || shouldIgnore(e.target)) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = true;
      engaged = false;
      ready = false;
    }, { passive: true });

    window.addEventListener("touchmove", e => {
      if (!tracking || refreshing || !e.touches || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!engaged) {
        if (dy < -4 || !atTop(e.target) || (Math.abs(dx) > 8 && Math.abs(dx) > dy * 0.85)) {
          tracking = false;
          return;
        }
        if (dy <= 8) return;
        engaged = true;
        wrapEl.style.transition = "none";
        pill.classList.add("dragging");
      }

      if (dy <= 0) {
        resetVisual(true);
        return;
      }
      if (e.cancelable) e.preventDefault();

      const threshold = getThreshold();
      const progress = Math.min(1.25, dy / threshold);
      ready = dy >= threshold;
      const pullY = Math.min(82, Math.round(dy * 0.34));
      const pillY = Math.min(18, Math.round(progress * 54) - 36);
      wrapEl.style.transform = `translateY(${pullY}px)`;
      pill.classList.add("visible");
      pill.classList.toggle("ready", ready);
      pill.style.transform = `translate(-50%, ${pillY}px) scale(${ready ? 1 : 0.96})`;
      if (iconEl) iconEl.style.transform = `rotate(${Math.round(progress * 270)}deg)`;
      if (labelEl) labelEl.textContent = ready ? "放開立即重新整理" : "繼續下拉重新整理";
    }, { passive: false });

    const finishTouch = async () => {
      if (!tracking) return;
      tracking = false;
      if (!engaged) return;

      if (!ready) {
        resetVisual(false);
        return;
      }

      refreshing = true;
      pill.classList.remove("dragging");
      pill.classList.add("visible", "ready", "loading");
      pill.style.transform = "translate(-50%, 6px) scale(1)";
      if (iconEl) iconEl.style.transform = "";
      if (labelEl) labelEl.textContent = "重新整理中…";
      wrapEl.style.transition = "transform 0.2s ease";
      wrapEl.style.transform = "translateY(38px)";
      core.saveScrollNow(activePageKey);

      if (location.protocol !== "file:" && typeof fetch === "function") {
        try {
          const urls = [...new Set([
            location.href,
            "/assets/styles.css",
            "/assets/data.js",
            ...[...loadedScripts].filter(p => p.startsWith("/")),
          ])];
          await Promise.race([
            Promise.all(urls.map(u => fetch(u, { cache: "reload", credentials: "same-origin" }).catch(() => {}))),
            new Promise(resolve => setTimeout(resolve, 3000)),
          ]);
        } catch (_) {}
      }
      location.reload();
    };

    window.addEventListener("touchend", finishTouch, { passive: true });
    window.addEventListener("touchcancel", () => {
      if (!tracking) return;
      tracking = false;
      if (engaged && !refreshing) resetVisual(false);
    }, { passive: true });
  }

  function init() {
    activePageKey = document.body.dataset.page || "calendar";
    core.initTheme();
    core.initBottomDockGuard();
    core.initHeaderSearch?.();
    core.renderMeta();
    updateNavHighlight(activePageKey);
    initPullToRefresh();

    document.querySelectorAll("[data-nav]").forEach(link => {
      link.addEventListener("click", e => {
        const navKey = link.dataset.nav;
        const href = link.getAttribute("href") || PAGE_CONFIG[navKey]?.href || "index.html";
        if (location.protocol === "file:" || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
          core.saveScrollNow(activePageKey);
          return;
        }
        e.preventDefault();
        if (navKey === activePageKey) {
          const calScroll = document.getElementById("cal-bottom-scroll");
          if (calScroll && typeof calScroll.scrollTo === "function") {
            try { calScroll.scrollTo({ top: 0, behavior: "smooth" }); } catch (_) { calScroll.scrollTop = 0; }
          }
          core.setDocScrollY(0, true);
          core.saveScrollNow(activePageKey);
          return;
        }
        navigateTo(href, navKey, { push: true });
      });
    });

    window.addEventListener?.("popstate", () => {
      if (location.protocol === "file:") return;
      const targetKey = pageKeyFromUrl(location.href) || "calendar";
      navigateTo(location.pathname + location.search, targetKey, { push: false });
    });

    document.getElementById("hdr-sync-btn")?.addEventListener("click", () => {
      core.saveScrollNow(activePageKey);
      GS.sync?.triggerHeaderSync?.(activePageKey);
    });
    document.getElementById("hdr-settings-btn")?.addEventListener("click", () => {
      GS.settingsModal?.open?.();
    });

    const renderPage = GS.pages && GS.pages[activePageKey];
    if (typeof renderPage === "function") renderPage();

    core.restoreScrollNow(activePageKey, core.getActiveSubtab());
    let scrollTimer = null;
    let userScrolled = false;
    const onScroll = () => {
      userScrolled = true;
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        core.saveScrollNow(activePageKey);
      }, 80);
    };
    window.addEventListener?.("scroll", onScroll, { passive: true });
    document.getElementById("app-shell")?.addEventListener("scroll", onScroll, { passive: true });
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!userScrolled) core.restoreScrollNow(activePageKey, core.getActiveSubtab());
      });
    }
    window.addEventListener?.("pagehide", () => core.saveScrollNow(activePageKey));
    window.addEventListener?.("beforeunload", () => core.saveScrollNow(activePageKey));

    const params = new URLSearchParams(location.search || "");
    const shouldStart = activePageKey === "sync" && params.get("start_sync") === "1";
    sync?.detectServerMode(shouldStart);
    scheduleIdlePrefetch(activePageKey);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
