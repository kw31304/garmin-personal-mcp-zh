/* Garmin + Strava Multi-Page Dashboard Entry Bootstrapper */
(() => {
  const GS = (window.GS = window.GS || {});
  const core = GS.core;
  const sync = GS.sync;
  if (!core) return;

  function init() {
    const pageKey = document.body.dataset.page || "calendar";
    core.initTheme();
    core.initBottomDockGuard();
    core.renderMeta();

    document.querySelectorAll("[data-nav]").forEach(link => {
      link.classList.toggle("active", link.dataset.nav === pageKey);
      link.addEventListener("click", () => core.saveScrollNow(pageKey));
    });

    document.getElementById("hdr-sync-btn")?.addEventListener("click", () => {
      core.saveScrollNow(pageKey);
      sync?.triggerHeaderSync(pageKey);
    });

    const renderPage = GS.pages && GS.pages[pageKey];
    if (typeof renderPage === "function") renderPage();

    core.restoreScrollNow(pageKey, core.getActiveSubtab());
    let scrollTimer = null;
    let userScrolled = false;
    const onScroll = () => {
      userScrolled = true;
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        core.saveScrollNow(pageKey);
      }, 80);
    };
    window.addEventListener?.("scroll", onScroll, { passive: true });
    document.getElementById("app-shell")?.addEventListener("scroll", onScroll, { passive: true });
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!userScrolled) core.restoreScrollNow(pageKey, core.getActiveSubtab());
      });
    }
    window.addEventListener?.("pagehide", () => core.saveScrollNow(pageKey));
    window.addEventListener?.("beforeunload", () => core.saveScrollNow(pageKey));

    const params = new URLSearchParams(location.search || "");
    const shouldStart = pageKey === "sync" && params.get("start_sync") === "1";
    sync?.detectServerMode(shouldStart);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
