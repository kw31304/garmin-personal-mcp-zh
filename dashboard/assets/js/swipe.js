/* Shared horizontal drag/touch swipe & stage slide transitions */
(() => {
  const GS = (window.GS = window.GS || {});

  function buildStageAnimMeta(anim, outClass) {
    const transDir = anim && anim.dir;
    const enterStyle = transDir ? `--enter-x:${transDir === "prev" ? "-30%" : "30%"}` : "";
    const enterCls = transDir ? " cal-enter" : "";
    const fadeCls = transDir ? " cal-anim-fade" : "";
    const outHtml = (anim && anim.prevHtml)
      ? `<div class="${outClass}" style="--from-x:${Number(anim.fromOffset || 0).toFixed(1)}px;--from-op:${Number(anim.fromOpacity ?? 0.92).toFixed(2)};--exit-x:${transDir === "prev" ? "36%" : "-36%"}">${anim.prevHtml}</div>`
      : "";
    return { enterStyle, enterCls, fadeCls, outHtml };
  }

  function finishStageTransition(stageEl, paneEl, anim, outSelector) {
    if (!anim || !stageEl || !paneEl) return;
    const prevH = Number(anim.prevHeight || 0);
    const nextH = paneEl.offsetHeight || 0;
    if (prevH > 0 && nextH > 0 && prevH !== nextH) {
      stageEl.style.height = `${prevH}px`;
      void stageEl.offsetHeight;
      stageEl.style.height = `${nextH}px`;
    }
    setTimeout(() => {
      stageEl.querySelectorAll(outSelector).forEach(n => n.remove?.());
      paneEl.classList.remove("cal-enter");
      stageEl.style.height = "";
    }, 280);
  }

  function bindHorizontalSwipe(opts) {
    const {
      paneEl, getDragEl, badgeEl,
      canPrev, canNext,
      prevLabel, nextLabel,
      edgePrevLabel, edgeNextLabel,
      onPrev, onNext,
      onSuppressClick,
      shouldIgnoreTarget,
    } = opts;
    if (!paneEl) return () => {};

    let dragActive = false, dragMode = "", startX = 0, startY = 0, startTime = 0, lastDx = 0, lastOffset = 0, lastOp = 1;
    let activeDragEl = null;
    const resolveDragEl = () => (typeof getDragEl === "function" ? getDragEl() : paneEl) || paneEl;
    const hideBadge = () => {
      if (!badgeEl) return;
      badgeEl.className = badgeEl.dataset.baseClass || "cal-swipe-badge";
      badgeEl.textContent = "";
    };
    const showBadge = dx => {
      if (!badgeEl || Math.abs(dx) < 20) { hideBadge(); return; }
      const isPrev = dx > 0;
      const valid = isPrev ? canPrev() : canNext();
      const sideCls = isPrev ? "left" : "right";
      const baseCls = badgeEl.dataset.baseClass || "cal-swipe-badge";
      badgeEl.textContent = valid
        ? (isPrev ? prevLabel() : nextLabel())
        : (isPrev ? (edgePrevLabel || "已是最前") : (edgeNextLabel || "已是最後"));
      badgeEl.className = `${baseCls} show ${sideCls}${valid ? "" : " edge"}`;
    };
    const onStart = (x, y, target) => {
      if (shouldIgnoreTarget && shouldIgnoreTarget(target)) return;
      dragActive = true;
      dragMode = "";
      startX = x;
      startY = y;
      startTime = Date.now();
      lastDx = 0;
      lastOffset = 0;
      lastOp = 1;
      activeDragEl = resolveDragEl();
    };
    const onMove = (x, y, e) => {
      if (!dragActive) return;
      const dx = x - startX;
      const dy = y - startY;
      if (!dragMode) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          dragMode = "swipe";
          activeDragEl = resolveDragEl();
          activeDragEl?.classList.add("dragging");
        } else if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
          dragActive = false;
          return;
        }
      }
      if (dragMode === "swipe") {
        if (e && e.cancelable) e.preventDefault();
        lastDx = dx;
        const canMove = (dx > 0 && canPrev()) || (dx < 0 && canNext());
        lastOffset = canMove ? Math.max(-96, Math.min(96, dx * 0.52)) : Math.max(-32, Math.min(32, dx * 0.16));
        lastOp = canMove ? Math.max(0.68, 1 - Math.abs(lastOffset) / 280) : 0.9;
        if (activeDragEl) {
          activeDragEl.style.transform = `translateX(${lastOffset.toFixed(1)}px)`;
          activeDragEl.style.opacity = lastOp.toFixed(2);
        }
        showBadge(dx);
      }
    };
    const onEnd = () => {
      if (!dragActive && dragMode !== "swipe") return;
      const wasSwipe = dragMode === "swipe";
      const dx = lastDx;
      const elapsed = Math.max(1, Date.now() - startTime);
      const fast = elapsed < 240 && Math.abs(dx) > 30;
      const snapMeta = { offset: lastOffset, opacity: lastOp };
      const elToReset = activeDragEl;
      dragActive = false;
      dragMode = "";
      activeDragEl = null;
      elToReset?.classList.remove("dragging");
      hideBadge();
      if (wasSwipe) {
        if (onSuppressClick) onSuppressClick();
        const switched = (dx > 48 || (fast && dx > 0))
          ? (canPrev() && onPrev(snapMeta))
          : ((dx < -48 || (fast && dx < 0)) ? (canNext() && onNext(snapMeta)) : false);
        if (!switched && elToReset) {
          elToReset.style.transform = "";
          elToReset.style.opacity = "";
        }
      }
    };

    const ac = typeof AbortController === "function" ? new AbortController() : null;
    const optNormal = ac ? { signal: ac.signal } : undefined;
    const optPassive = ac ? { passive: true, signal: ac.signal } : { passive: true };
    const optActive = ac ? { passive: false, signal: ac.signal } : { passive: false };

    paneEl.addEventListener("pointerdown", e => {
      if (e.pointerType === "touch") return;
      if (e.button !== 0) return;
      onStart(e.clientX, e.clientY, e.target);
    }, optNormal);
    paneEl.addEventListener("pointermove", e => {
      if (e.pointerType === "touch") return;
      onMove(e.clientX, e.clientY, e);
    }, optNormal);
    paneEl.addEventListener("pointerup", onEnd, optNormal);
    paneEl.addEventListener("pointercancel", onEnd, optNormal);
    paneEl.addEventListener("pointerleave", onEnd, optNormal);

    paneEl.addEventListener("touchstart", e => {
      const t = e.touches && e.touches[0];
      if (t) onStart(t.clientX, t.clientY, e.target);
    }, optPassive);
    paneEl.addEventListener("touchmove", e => {
      const t = e.touches && e.touches[0];
      if (t) onMove(t.clientX, t.clientY, e);
    }, optActive);
    paneEl.addEventListener("touchend", onEnd, optPassive);
    paneEl.addEventListener("touchcancel", onEnd, optPassive);

    return () => {
      hideBadge();
      if (ac) ac.abort();
    };
  }

  GS.swipe = {
    buildStageAnimMeta,
    finishStageTransition,
    bindHorizontalSwipe,
  };
})();
