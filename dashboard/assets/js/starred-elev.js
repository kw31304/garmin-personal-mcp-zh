/* Strava 星號路段高度坡面圖 SVG 繪製與地圖游標同步控制器 */
(() => {
  const GS = (window.GS = window.GS || {});

  function gradeColor(g) {
    if (g >= 9) return "#ef4444";
    if (g >= 6) return "#fc5200";
    if (g >= 3) return "#f59e0b";
    if (g >= 0) return "#10b981";
    return "#38bdf8";
  }

  function buildElevProfileData(rawProfile) {
    if (!Array.isArray(rawProfile) || rawProfile.length < 2) return [];
    const pts = rawProfile.map(r => ({
      dist_km: Number(r[0]),
      alt_m: Number(r[1]),
      lat: r.length >= 4 ? Number(r[2]) : null,
      lng: r.length >= 4 ? Number(r[3]) : null,
      grade: 0,
    })).filter(p => Number.isFinite(p.dist_km) && Number.isFinite(p.alt_m));
    if (pts.length < 2) return [];

    const spanKm = Math.max(0, pts[pts.length - 1].dist_km - pts[0].dist_km);
    const sigmaKm = Math.max(0.03, Math.min(0.09, spanKm * 0.0085));
    const cutoffKm = sigmaKm * 2.5;
    const rawAlts = pts.map(p => p.alt_m);
    for (let i = 0; i < pts.length; i++) {
      let wSum = 0, vSum = 0;
      for (let j = i; j >= 0; j--) {
        const dd = pts[i].dist_km - pts[j].dist_km;
        if (dd > cutoffKm) break;
        const w = Math.exp(-0.5 * (dd / sigmaKm) * (dd / sigmaKm));
        wSum += w; vSum += w * rawAlts[j];
      }
      for (let j = i + 1; j < pts.length; j++) {
        const dd = pts[j].dist_km - pts[i].dist_km;
        if (dd > cutoffKm) break;
        const w = Math.exp(-0.5 * (dd / sigmaKm) * (dd / sigmaKm));
        wSum += w; vSum += w * rawAlts[j];
      }
      if (wSum > 0) pts[i].alt_m = Math.round((vSum / wSum) * 10) / 10;
    }

    const halfSpanKm = Math.max(0.055, Math.min(0.15, spanKm * 0.015));
    for (let i = 0; i < pts.length; i++) {
      let li = i, ri = i;
      while (li > 0 && pts[i].dist_km - pts[li].dist_km < halfSpanKm) li--;
      while (ri < pts.length - 1 && pts[ri].dist_km - pts[i].dist_km < halfSpanKm) ri++;
      const dd = (pts[ri].dist_km - pts[li].dist_km) * 1000;
      pts[i].grade = dd > 5 ? Math.round(((pts[ri].alt_m - pts[li].alt_m) / dd) * 1000) / 10 : 0;
    }
    return pts;
  }

  function renderElevProfileHtml(epPts) {
    if (!Array.isArray(epPts) || epPts.length < 2) {
      return `<div class="empty-note" style="padding:12px">尚無路段高度串流資料（請執行「同步」補齊）</div>`;
    }
    const W = 560, H = 136, padL = 38, padR = 12, padT = 14, padB = 24;
    const cw = W - padL - padR, ch = H - padT - padB;
    const minD = epPts[0].dist_km;
    const maxD = Math.max(epPts[epPts.length - 1].dist_km, minD + 0.01);
    let minA = Math.min(...epPts.map(p => p.alt_m));
    let maxA = Math.max(...epPts.map(p => p.alt_m));
    if (maxA - minA < 10) { minA -= 5; maxA += 5; }
    const padA = (maxA - minA) * 0.1;
    const yMin = minA - padA, yMax = maxA + padA;
    const mapX = d => padL + ((d - minD) / (maxD - minD)) * cw;
    const mapY = a => padT + ch - ((a - yMin) / Math.max(yMax - yMin, 1)) * ch;

    const gridLines = [0, 0.5, 1].map(f => {
      const val = Math.round(yMin + (yMax - yMin) * f);
      const y = padT + ch * (1 - f);
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--grid-line)" />` +
             `<text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="9.5">${val}m</text>`;
    }).join("");

    const coords = epPts.map(p => {
      p.sx = mapX(p.dist_km);
      p.sy = mapY(p.alt_m);
      return p;
    });
    const baseY = (padT + ch).toFixed(1);
    const polyAttr = [
      `${coords[0].sx.toFixed(1)},${baseY}`,
      ...coords.map(p => `${p.sx.toFixed(1)},${p.sy.toFixed(1)}`),
      `${coords[coords.length - 1].sx.toFixed(1)},${baseY}`,
    ].join(" ");

    const segLines = [];
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i], b = coords[i + 1];
      const col = gradeColor((a.grade + b.grade) * 0.5);
      segLines.push(`<line x1="${a.sx.toFixed(1)}" y1="${a.sy.toFixed(1)}" x2="${b.sx.toFixed(1)}" y2="${b.sy.toFixed(1)}" stroke="${col}" stroke-width="2.6" stroke-linecap="round" />`);
    }

    const xTicks = [0, 0.5, 1].map(f => {
      const dk = minD + (maxD - minD) * f;
      const x = mapX(dk);
      const anchor = f === 0 ? "start" : (f === 1 ? "end" : "middle");
      return `<text x="${x.toFixed(1)}" y="${H - 6}" text-anchor="${anchor}" fill="var(--muted)" font-size="9.5">${dk.toFixed(1)} km</text>`;
    }).join("");

    const minVal = Math.round(minA), maxVal = Math.round(maxA);
    return `
      <div class="seg-elev-head">
        <span>高度坡面圖（移動／拖曳與地圖路線連動）</span>
        <span class="seg-elev-legend">
          <span><span class="seg-elev-dot" style="background:#10b981"></span>&lt;3%</span>
          <span><span class="seg-elev-dot" style="background:#f59e0b"></span>3–6%</span>
          <span><span class="seg-elev-dot" style="background:#fc5200"></span>6–9%</span>
          <span><span class="seg-elev-dot" style="background:#ef4444"></span>≥9%</span>
        </span>
      </div>
      <div class="chart-wrap">
        <div class="chart-tip" id="seg-elev-tip">高度範圍 ${minVal} m ~ ${maxVal} m（長 ${(maxD - minD).toFixed(2)} km）｜移動或拖曳檢視坡度</div>
        <svg class="chart-svg" id="seg-elev-svg" viewBox="0 0 ${W} ${H}" data-pad-l="${padL}" data-pad-r="${padR}" data-w="${W}">
          <defs>
            <linearGradient id="segElevFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#fc5200" stop-opacity="0.28" />
              <stop offset="100%" stop-color="#fc5200" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          ${gridLines}
          <polygon points="${polyAttr}" fill="url(#segElevFill)" />
          ${segLines.join("")}
          ${xTicks}
          <line id="seg-elev-guide" class="chart-guide" x1="0" y1="${padT}" x2="0" y2="${padT + ch}" visibility="hidden" />
          <circle id="seg-elev-dot" cx="0" cy="0" r="5" fill="var(--card)" stroke="#38bdf8" stroke-width="2.5" visibility="hidden" />
        </svg>
      </div>
    `;
  }

  function nearestElevIdx(epPts, lat, lng) {
    let bestIdx = -1, bestD2 = Infinity;
    for (let i = 0; i < epPts.length; i++) {
      const p = epPts[i];
      if (p.lat === null || p.lng === null) continue;
      const dLat = p.lat - lat, dLng = p.lng - lng;
      const d2 = dLat * dLat + dLng * dLng;
      if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
    }
    return bestIdx;
  }

  function createElevSyncController(detailBox, epPts, getMapHoverCtrl) {
    const elevSvg = detailBox.querySelector("#seg-elev-svg");
    const elevGuide = detailBox.querySelector("#seg-elev-guide");
    const elevDot = detailBox.querySelector("#seg-elev-dot");
    const elevTip = detailBox.querySelector("#seg-elev-tip");
    const defaultElevTip = elevTip ? elevTip.textContent : "";

    const syncAtIdx = (idx, updateMap = true) => {
      if (!epPts.length || idx < 0 || idx >= epPts.length) return;
      const p = epPts[idx];
      if (elevGuide) {
        elevGuide.setAttribute("x1", p.sx.toFixed(1));
        elevGuide.setAttribute("x2", p.sx.toFixed(1));
        elevGuide.setAttribute("visibility", "visible");
      }
      if (elevDot) {
        elevDot.setAttribute("cx", p.sx.toFixed(1));
        elevDot.setAttribute("cy", p.sy.toFixed(1));
        elevDot.setAttribute("stroke", gradeColor(p.grade));
        elevDot.setAttribute("visibility", "visible");
      }
      if (elevTip) {
        const gTxt = p.grade >= 0 ? `+${p.grade}%` : `${p.grade}%`;
        elevTip.textContent = `${p.dist_km.toFixed(2)} km ｜ 高度 ${p.alt_m} m ｜ 坡度 ${gTxt}`;
      }
      const ctrl = typeof getMapHoverCtrl === "function" ? getMapHoverCtrl() : null;
      if (updateMap && ctrl && p.lat !== null && p.lng !== null) {
        ctrl.setCursor(p.lat, p.lng);
      }
    };

    const clearSync = (clearMap = true) => {
      if (elevGuide) elevGuide.setAttribute("visibility", "hidden");
      if (elevDot) elevDot.setAttribute("visibility", "hidden");
      if (elevTip) elevTip.textContent = defaultElevTip;
      const ctrl = typeof getMapHoverCtrl === "function" ? getMapHoverCtrl() : null;
      if (clearMap && ctrl) ctrl.clearCursor();
    };

    if (elevSvg && epPts.length >= 2) {
      const elevW = Number(elevSvg.dataset.w || 560);
      const elevPadL = Number(elevSvg.dataset.padL || 38);
      const elevPadR = Number(elevSvg.dataset.padR || 12);
      const elevCw = Math.max(elevW - elevPadL - elevPadR, 1);
      const idxFromClientX = clientX => {
        if (!elevSvg.getBoundingClientRect) return 0;
        const rect = elevSvg.getBoundingClientRect();
        if (!rect.width) return 0;
        const svgX = ((clientX - rect.left) / rect.width) * elevW;
        const frac = Math.max(0, Math.min(1, (svgX - elevPadL) / elevCw));
        const minD = epPts[0].dist_km;
        const maxD = epPts[epPts.length - 1].dist_km;
        const targetD = minD + frac * (maxD - minD);
        let best = 0, bestDiff = Infinity;
        for (let i = 0; i < epPts.length; i++) {
          const diff = Math.abs(epPts[i].dist_km - targetD);
          if (diff < bestDiff) { bestDiff = diff; best = i; }
        }
        return best;
      };
      let elevDragging = false;
      elevSvg.addEventListener("pointerdown", e => {
        if (e.pointerType === "touch") return;
        elevDragging = true;
        syncAtIdx(idxFromClientX(e.clientX), true);
      });
      elevSvg.addEventListener("pointermove", e => {
        if (e.pointerType === "touch") return;
        if (e.pointerType !== "mouse" && !elevDragging) return;
        syncAtIdx(idxFromClientX(e.clientX), true);
      });
      elevSvg.addEventListener("pointerup", () => { elevDragging = false; });
      elevSvg.addEventListener("pointercancel", () => { elevDragging = false; clearSync(true); });
      elevSvg.addEventListener("mouseleave", () => { elevDragging = false; clearSync(true); });

      let eTouchStartX = 0, eTouchStartY = 0, eTouchScrubbing = false;
      elevSvg.addEventListener("touchstart", e => {
        const t = e.touches && e.touches[0];
        if (!t) return;
        eTouchStartX = t.clientX;
        eTouchStartY = t.clientY;
        eTouchScrubbing = false;
        syncAtIdx(idxFromClientX(t.clientX), true);
      }, { passive: true });
      elevSvg.addEventListener("touchmove", e => {
        const t = e.touches && e.touches[0];
        if (!t) return;
        const dx = t.clientX - eTouchStartX;
        const dy = t.clientY - eTouchStartY;
        if (!eTouchScrubbing && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
          eTouchScrubbing = true;
        }
        if (eTouchScrubbing) {
          if (e.cancelable) e.preventDefault();
          syncAtIdx(idxFromClientX(t.clientX), true);
        }
      }, { passive: false });
      elevSvg.addEventListener("touchend", () => { eTouchScrubbing = false; }, { passive: true });
      elevSvg.addEventListener("touchcancel", () => { eTouchScrubbing = false; clearSync(true); }, { passive: true });
    }

    return {
      syncAtIdx,
      clearSync,
      nearestIdx: (lat, lng) => nearestElevIdx(epPts, lat, lng),
    };
  }

  GS.starredElev = {
    gradeColor,
    buildElevProfileData,
    renderElevProfileHtml,
    nearestElevIdx,
    createElevSyncController,
  };
})();
