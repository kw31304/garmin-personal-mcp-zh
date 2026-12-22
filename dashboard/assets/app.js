/* Garmin + Strava Multi-Page Dashboard Entry Bootstrapper & Instant Soft Router */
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
      scripts: ["assets/js/core.js", "assets/js/swipe.js", "assets/js/sync.js", "assets/js/page-calendar.js"],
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
        "assets/js/starred-prefs.js",
        "assets/js/starred-map.js",
        "assets/js/starred-modal.js",
        "assets/js/starred-ui.js",
        "assets/js/page-sport.js",
      ],
    },
    health: {
      href: "health.html",
      title: "健康趨勢",
      subtitle: "掌握睡眠品質、恢復壓力指標、EPOC 負荷與身體組成",
      rootId: "page-health",
      scripts: ["assets/js/core.js", "assets/js/charts.js", "assets/js/sync.js", "assets/js/page-health.js"],
    },
    sync: {
      href: "sync.html",
      title: "資料完整度",
      subtitle: "檢視 Garmin 與 Strava 本機快取覆蓋狀態並執行智慧同步",
      rootId: "page-sync",
      scripts: ["assets/js/core.js", "assets/js/sync.js"],
    },
  };

  let activePageKey = document.body.dataset.page || "calendar";
  let navSeq = 0;
  const loadedScripts = new Set();
  const inflightScripts = new Map();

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
      sc.src = src;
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
          fetch(src, { credentials: "same-origin" }).catch(() => {});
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

  function init() {
    activePageKey = document.body.dataset.page || "calendar";
    core.initTheme();
    core.initBottomDockGuard();
    core.renderMeta();
    updateNavHighlight(activePageKey);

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
