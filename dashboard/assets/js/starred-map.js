/* Starred Segment Route Map (Google Maps AdvancedMarkerElement + Leaflet + SVG Fallback) & Elevation Profile */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, ssGet, ssSet, esc, ico, getTheme } = GS.core;

  function decodePolyline(encoded) {
    if (!encoded || typeof encoded !== "string") return [];
    const pts = [];
    let index = 0, lat = 0, lng = 0;
    while (index < encoded.length) {
      let b, shift = 0, result = 0;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20 && index < encoded.length);
      lat += (result & 1) ? ~(result >> 1) : (result >> 1);
      if (index >= encoded.length) break;
      shift = 0;
      result = 0;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20 && index < encoded.length);
      lng += (result & 1) ? ~(result >> 1) : (result >> 1);
      pts.push([lat / 1e5, lng / 1e5]);
    }
    return pts;
  }

  function buildGeoProjector(pts, W = 400, H = 220, pad = 22) {
    const midLatRad = ((pts[0][0] + pts[pts.length - 1][0]) * 0.5 * Math.PI) / 180;
    const cosLat = Math.max(0.2, Math.cos(midLatRad));
    const xs = pts.map(p => p[1] * cosLat);
    const ys = pts.map(p => p[0]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const spanX = Math.max(maxX - minX, 1e-6);
    const spanY = Math.max(maxY - minY, 1e-6);
    const scale = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanY);
    const offX = (W - spanX * scale) / 2;
    const offY = (H - spanY * scale) / 2;
    return p => [
      offX + (p[1] * cosLat - minX) * scale,
      H - offY - (p[0] - minY) * scale,
    ];
  }

  function renderRouteFallbackSvg(pts, startLl, endLl) {
    if (!Array.isArray(pts) || pts.length < 2) {
      return { html: `<div class="empty-note" style="padding:28px 12px">尚無此路段的 GPS 軌跡資料</div>`, toPx: null };
    }
    const W = 400, H = 220;
    const toPx = buildGeoProjector(pts, W, H, 22);
    const polyPts = pts.map(toPx);
    const dAttr = polyPts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt[0].toFixed(1)} ${pt[1].toFixed(1)}`).join(" ");
    const sp = toPx(Array.isArray(startLl) && startLl.length === 2 ? startLl : pts[0]);
    const ep = toPx(Array.isArray(endLl) && endLl.length === 2 ? endLl : pts[pts.length - 1]);
    return {
      toPx,
      html: `<svg id="seg-fallback-svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:100%;display:block;touch-action:pan-y" aria-label="路段路線輪廓">
        <path d="${dAttr}" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
        <path d="${dAttr}" fill="none" stroke="#fc5200" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${sp[0].toFixed(1)}" cy="${sp[1].toFixed(1)}" r="5.5" fill="#10b981" stroke="#fff" stroke-width="2" />
        <circle cx="${ep[0].toFixed(1)}" cy="${ep[1].toFixed(1)}" r="5.5" fill="#ef4444" stroke="#fff" stroke-width="2" />
        <circle id="seg-svg-hover" cx="0" cy="0" r="6" fill="#38bdf8" stroke="#fff" stroke-width="2.2" visibility="hidden" />
      </svg>`,
    };
  }

  let _gmapsPromise = null;
  let _gmapsFailed = false;
  let _gmapsLibs = null;
  function ensureGoogleMaps(apiKey) {
    if (!apiKey || _gmapsFailed) return Promise.resolve(false);
    if (_gmapsLibs && _gmapsLibs.Map && _gmapsLibs.AdvancedMarkerElement) return Promise.resolve(true);
    if (_gmapsPromise) return _gmapsPromise;
    if (typeof document.createElement !== "function" || !document.head) return Promise.resolve(false);
    const loadLibs = async () => {
      const gm = window.google && window.google.maps;
      if (!gm) return false;
      try {
        if (typeof gm.importLibrary === "function") {
          const [mapsLib, markerLib, coreLib] = await Promise.all([
            gm.importLibrary("maps"),
            gm.importLibrary("marker"),
            gm.importLibrary("core").catch(() => ({})),
          ]);
          const MapCtor = (mapsLib && mapsLib.Map) || gm.Map;
          const AdvCtor = (markerLib && markerLib.AdvancedMarkerElement) || (gm.marker && gm.marker.AdvancedMarkerElement);
          const ColorScheme = (coreLib && coreLib.ColorScheme) || gm.ColorScheme || null;
          if (MapCtor && AdvCtor) {
            _gmapsLibs = { Map: MapCtor, AdvancedMarkerElement: AdvCtor, ColorScheme };
            return true;
          }
        }
        if (gm.Map && gm.marker && gm.marker.AdvancedMarkerElement) {
          _gmapsLibs = { Map: gm.Map, AdvancedMarkerElement: gm.marker.AdvancedMarkerElement, ColorScheme: gm.ColorScheme || null };
          return true;
        }
      } catch (_) {}
      return false;
    };
    if (window.google && window.google.maps) {
      _gmapsPromise = loadLibs();
      return _gmapsPromise;
    }
    _gmapsPromise = new Promise(resolve => {
      window.gm_authFailure = () => {
        _gmapsFailed = true;
        resolve(false);
      };
      window.__gsGmapsReady = () => {
        loadLibs().then(resolve);
      };
      const sc = document.createElement("script");
      sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&libraries=marker&loading=async&callback=__gsGmapsReady`;
      sc.async = true;
      sc.defer = true;
      sc.onerror = () => {
        _gmapsFailed = true;
        resolve(false);
      };
      document.head.appendChild(sc);
    });
    return _gmapsPromise;
  }

  function makeGoogleDotMarkerEl(fillColor, sizePx = 12, borderPx = 2) {
    const dot = document.createElement("div");
    dot.style.width = `${sizePx}px`;
    dot.style.height = `${sizePx}px`;
    dot.style.borderRadius = "50%";
    dot.style.background = fillColor;
    dot.style.border = `${borderPx}px solid #ffffff`;
    dot.style.boxShadow = "0 1px 4px rgba(0, 0, 0, 0.38)";
    dot.style.transform = "translateY(50%)";
    dot.style.pointerEvents = "none";
    return dot;
  }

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
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const dd = (b.dist_km - a.dist_km) * 1000;
      pts[i].grade = dd > 5 ? Math.round(((b.alt_m - a.alt_m) / dd) * 1000) / 10 : 0;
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
        <div class="chart-tip" id="seg-elev-tip">高度範圍 ${minVal} m ~ ${maxVal} m（長 ${(maxD - minD).toFixed(2)} km）｜移動或拖曳檢視坡度</div>
      </div>
    `;
  }

  function prepareSegmentMap(seg) {
    const routePts = decodePolyline(seg.polyline);
    const startLl = Array.isArray(seg.start_latlng) && seg.start_latlng.length === 2
      ? seg.start_latlng
      : (routePts.length ? routePts[0] : null);
    const endLl = Array.isArray(seg.end_latlng) && seg.end_latlng.length === 2
      ? seg.end_latlng
      : (routePts.length ? routePts[routePts.length - 1] : null);
    const epPts = buildElevProfileData(seg.elev_profile);
    const streamPts = epPts.filter(p => p.lat !== null && p.lng !== null).map(p => [p.lat, p.lng]);
    const mapPts = routePts.length >= 2
      ? routePts
      : (streamPts.length >= 2 ? streamPts : (startLl && endLl ? [startLl, endLl] : []));
    const hasMapPts = mapPts.length >= 2;
    const gmapsUrl = startLl ? `https://www.google.com/maps?q=${startLl[0]},${startLl[1]}` : "";
    const mapOpenAttr = ssGet("gs_seg_map_open") === "0" ? "" : " open";
    const googleKey = String(DATA.google_maps_api_key || "").trim();
    const useGoogle = Boolean(googleKey) && !_gmapsFailed;
    const svgFallback = hasMapPts ? renderRouteFallbackSvg(mapPts, startLl, endLl) : { html: "", toPx: null };

    const mapSectionHtml = hasMapPts ? `
      <details class="seg-map-details" id="seg-map-details"${mapOpenAttr}>
        <summary class="seg-map-summary">
          <span>路線地圖與軌跡</span>
          <span style="font-size:0.74rem;font-weight:500">點擊展開／收合 ▾</span>
        </summary>
        <div class="seg-map-tools">
          <div class="seg-map-layers">
            <span class="badge" id="seg-map-provider-lbl" style="color:var(--muted)">${useGoogle ? "Google 街道地圖" : "街道地圖"}</span>
          </div>
          <div style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">
            ${gmapsUrl ? `<a class="btn btn-sm" style="text-decoration:none" href="${esc(gmapsUrl)}" target="_blank" rel="noopener noreferrer">Google 地圖${ico("external-link", "ico-raw")}</a>` : ""}
            <button type="button" class="btn btn-sm" id="seg-map-reset-btn" title="重設地圖視野">⌖ 重設視野</button>
          </div>
        </div>
        <div class="seg-map-box">
          <div id="seg-leaflet-map" class="seg-map-canvas">${svgFallback.html}</div>
          <div class="seg-map-legend">
            <span><span class="seg-map-dot-start"></span> 起點</span>
            <span><span class="seg-map-dot-end"></span> 終點</span>
          </div>
        </div>
        <div class="seg-elev-wrap" id="seg-elev-wrap">${renderElevProfileHtml(epPts)}</div>
      </details>` : "";

    return { hasMapPts, mapSectionHtml, mapPts, startLl, endLl, epPts, svgFallback, googleKey, useGoogle };
  }

  function mountSegmentMap(detailBox, ctx, isStillActive) {
    if (!ctx || !ctx.hasMapPts || !detailBox) return null;
    const { mapPts, startLl, endLl, epPts, svgFallback, googleKey, useGoogle } = ctx;
    const mapDet = detailBox.querySelector("#seg-map-details");
    const canvasEl = detailBox.querySelector("#seg-leaflet-map");
    const detailGrid = detailBox.querySelector(".seg-detail-grid");
    const elevSvg = detailBox.querySelector("#seg-elev-svg");
    const elevGuide = detailBox.querySelector("#seg-elev-guide");
    const elevDot = detailBox.querySelector("#seg-elev-dot");
    const elevTip = detailBox.querySelector("#seg-elev-tip");
    const defaultElevTip = elevTip ? elevTip.textContent : "";

    const syncMapGridState = () => {
      if (detailGrid && mapDet) {
        detailGrid.classList.toggle("no-map", !mapDet.open);
      }
    };
    syncMapGridState();

    let activeMap = null;
    let mapHoverCtrl = {
      setCursor: (lat, lng) => {
        const svgHover = detailBox.querySelector("#seg-svg-hover");
        if (svgHover && svgFallback.toPx && lat !== null && lng !== null) {
          const pt = svgFallback.toPx([lat, lng]);
          svgHover.setAttribute("cx", pt[0].toFixed(1));
          svgHover.setAttribute("cy", pt[1].toFixed(1));
          svgHover.setAttribute("visibility", "visible");
        }
      },
      clearCursor: () => {
        const svgHover = detailBox.querySelector("#seg-svg-hover");
        if (svgHover) svgHover.setAttribute("visibility", "hidden");
      },
    };

    const nearestElevIdx = (lat, lng) => {
      let bestIdx = -1, bestD2 = Infinity;
      for (let i = 0; i < epPts.length; i++) {
        const p = epPts[i];
        if (p.lat === null || p.lng === null) continue;
        const dLat = p.lat - lat, dLng = p.lng - lng;
        const d2 = dLat * dLat + dLng * dLng;
        if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
      }
      return bestIdx;
    };

    const syncElevAtIdx = (idx, updateMap = true) => {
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
      if (updateMap && p.lat !== null && p.lng !== null) {
        mapHoverCtrl.setCursor(p.lat, p.lng);
      }
    };

    const clearElevSync = (clearMap = true) => {
      if (elevGuide) elevGuide.setAttribute("visibility", "hidden");
      if (elevDot) elevDot.setAttribute("visibility", "hidden");
      if (elevTip) elevTip.textContent = defaultElevTip;
      if (clearMap) mapHoverCtrl.clearCursor();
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
        elevDragging = true;
        syncElevAtIdx(idxFromClientX(e.clientX), true);
      });
      elevSvg.addEventListener("pointermove", e => {
        if (e.pointerType !== "mouse" && !elevDragging) return;
        syncElevAtIdx(idxFromClientX(e.clientX), true);
      });
      elevSvg.addEventListener("pointerup", () => { elevDragging = false; });
      elevSvg.addEventListener("pointercancel", () => { elevDragging = false; clearElevSync(true); });
      elevSvg.addEventListener("mouseleave", () => { elevDragging = false; clearElevSync(true); });
    }

    const fbSvg = detailBox.querySelector("#seg-fallback-svg");
    if (fbSvg && svgFallback.toPx && epPts.length) {
      const pxPts = epPts.map((p, i) => {
        if (p.lat === null || p.lng === null) return null;
        const xy = svgFallback.toPx([p.lat, p.lng]);
        return { i, x: xy[0], y: xy[1] };
      }).filter(Boolean);
      if (pxPts.length) {
        fbSvg.addEventListener("pointermove", e => {
          if (!fbSvg.getBoundingClientRect) return;
          const rect = fbSvg.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const sx = ((e.clientX - rect.left) / rect.width) * 400;
          const sy = ((e.clientY - rect.top) / rect.height) * 220;
          let best = pxPts[0].i, bestD2 = Infinity;
          for (const q of pxPts) {
            const dx = q.x - sx, dy = q.y - sy;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; best = q.i; }
          }
          syncElevAtIdx(best, true);
        });
        fbSvg.addEventListener("mouseleave", () => clearElevSync(true));
      }
    }

    const cleanups = [];
    const initLeafletStreetMap = () => {
      if (typeof window.L === "undefined" || !canvasEl) return;
      canvasEl.innerHTML = "";
      const L = window.L;
      const map = L.map(canvasEl, {
        zoomControl: true,
        attributionControl: true,
        scrollWheelZoom: false,
      });
      activeMap = map;

      let tileLayer = null;
      const applyStreetTiles = () => {
        const isDark = getTheme() === "dark";
        const cfg = isDark
          ? { url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", attr: "&copy; OpenStreetMap &copy; CARTO", maxZoom: 19 }
          : { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", attr: "&copy; OpenStreetMap contributors", maxZoom: 19 };
        if (tileLayer) map.removeLayer(tileLayer);
        tileLayer = L.tileLayer(cfg.url, { attribution: cfg.attr, maxZoom: cfg.maxZoom }).addTo(map);
      };
      applyStreetTiles();

      L.polyline(mapPts, { color: "#0f172a", weight: 6, opacity: 0.35, lineCap: "round" }).addTo(map);
      const routeLine = L.polyline(mapPts, { color: "#fc5200", weight: 4, opacity: 0.95, lineCap: "round" }).addTo(map);
      const hitLine = L.polyline(mapPts, { color: "#fc5200", weight: 18, opacity: 0.01 }).addTo(map);
      const sp = startLl || mapPts[0];
      const ep = endLl || mapPts[mapPts.length - 1];
      L.circleMarker(sp, { radius: 6, fillColor: "#10b981", color: "#ffffff", weight: 2, fillOpacity: 1 }).bindTooltip("起點").addTo(map);
      L.circleMarker(ep, { radius: 6, fillColor: "#ef4444", color: "#ffffff", weight: 2, fillOpacity: 1 }).bindTooltip("終點").addTo(map);

      const hoverDot = L.circleMarker(sp, { radius: 6.5, fillColor: "#38bdf8", color: "#ffffff", weight: 2.2, fillOpacity: 0, opacity: 0, interactive: false }).addTo(map);
      mapHoverCtrl = {
        setCursor: (lat, lng) => {
          hoverDot.setLatLng([lat, lng]).setStyle({ fillOpacity: 1, opacity: 1 });
        },
        clearCursor: () => {
          hoverDot.setStyle({ fillOpacity: 0, opacity: 0 });
        },
      };
      hitLine.on("mousemove", ev => {
        if (ev && ev.latlng) {
          const idx = nearestElevIdx(ev.latlng.lat, ev.latlng.lng);
          if (idx >= 0) syncElevAtIdx(idx, true);
        }
      });
      hitLine.on("mouseout", () => clearElevSync(true));

      const fitRoute = () => {
        try {
          map.invalidateSize(false);
          map.fitBounds(routeLine.getBounds(), { padding: [24, 24] });
        } catch (_) {}
      };
      fitRoute();
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(fitRoute);

      const resetBtn = detailBox.querySelector("#seg-map-reset-btn");
      resetBtn?.addEventListener("click", fitRoute);
      const onThemeChange = () => applyStreetTiles();
      const onSubtabChange = e => { if (e && e.detail && e.detail.subtab === "sp-starred") setTimeout(fitRoute, 40); };
      const onToggle = () => {
        ssSet("gs_seg_map_open", mapDet.open ? "1" : "0");
        syncMapGridState();
        if (mapDet.open) setTimeout(fitRoute, 40);
      };
      window.addEventListener?.("gs:themechange", onThemeChange);
      window.addEventListener?.("gs:subtabchange", onSubtabChange);
      mapDet?.addEventListener("toggle", onToggle);

      let ro = null;
      if (typeof ResizeObserver === "function") {
        let lastW = 0;
        ro = new ResizeObserver(entries => {
          const w = entries[0]?.contentRect?.width || 0;
          if (w > 0 && lastW === 0) fitRoute();
          else if (w > 0) try { map.invalidateSize(false); } catch (_) {}
          lastW = w;
        });
        ro.observe(canvasEl);
      }
      cleanups.push(() => {
        resetBtn?.removeEventListener("click", fitRoute);
        window.removeEventListener?.("gs:themechange", onThemeChange);
        window.removeEventListener?.("gs:subtabchange", onSubtabChange);
        mapDet?.removeEventListener("toggle", onToggle);
        if (ro) ro.disconnect();
      });
    };

    const initGoogleStreetMap = () => {
      if (!canvasEl || !window.google || !window.google.maps || !_gmapsLibs || !_gmapsLibs.Map || !_gmapsLibs.AdvancedMarkerElement) return false;
      const gm = window.google.maps;
      const { Map: MapCtor, AdvancedMarkerElement, ColorScheme } = _gmapsLibs;
      const path = mapPts.map(p => ({ lat: p[0], lng: p[1] }));
      const bounds = new gm.LatLngBounds();
      path.forEach(pt => bounds.extend(pt));
      const sp = startLl || mapPts[0];
      const ep = endLl || mapPts[mapPts.length - 1];

      let map = null;
      let hitLine = null;
      let startMarker = null;
      let endMarker = null;
      let hoverPin = null;

      const disposeInstance = () => {
        if (startMarker) { startMarker.map = null; startMarker = null; }
        if (endMarker) { endMarker.map = null; endMarker = null; }
        if (hoverPin) { hoverPin.map = null; hoverPin = null; }
        if (hitLine) { gm.event.clearInstanceListeners(hitLine); hitLine = null; }
        if (map) { gm.event.clearInstanceListeners(map); map = null; }
      };

      const mountInstance = () => {
        disposeInstance();
        canvasEl.innerHTML = "";
        const isDark = getTheme() === "dark";
        const mapOpts = {
          mapId: "DEMO_MAP_ID",
          mapTypeId: "roadmap",
          mapTypeControl: false,
          streetViewControl: false,
          rotateControl: false,
          fullscreenControl: true,
          gestureHandling: "cooperative",
        };
        if (ColorScheme) {
          mapOpts.colorScheme = isDark ? ColorScheme.DARK : ColorScheme.LIGHT;
        }
        map = new MapCtor(canvasEl, mapOpts);
        activeMap = map;

        new gm.Polyline({ path, map, strokeColor: "#0f172a", strokeOpacity: 0.35, strokeWeight: 6, clickable: false, zIndex: 1 });
        new gm.Polyline({ path, map, strokeColor: "#fc5200", strokeOpacity: 0.96, strokeWeight: 4, clickable: false, zIndex: 2 });
        hitLine = new gm.Polyline({ path, map, strokeColor: "#fc5200", strokeOpacity: 0.001, strokeWeight: 20, clickable: true, zIndex: 3 });

        startMarker = new AdvancedMarkerElement({
          position: { lat: sp[0], lng: sp[1] },
          map,
          title: "起點",
          zIndex: 4,
          content: makeGoogleDotMarkerEl("#10b981", 12, 2),
        });
        endMarker = new AdvancedMarkerElement({
          position: { lat: ep[0], lng: ep[1] },
          map,
          title: "終點",
          zIndex: 4,
          content: makeGoogleDotMarkerEl("#ef4444", 12, 2),
        });

        hoverPin = new AdvancedMarkerElement({
          position: { lat: sp[0], lng: sp[1] },
          map: null,
          zIndex: 10,
          content: makeGoogleDotMarkerEl("#38bdf8", 13, 2.2),
        });

        hitLine.addListener("mousemove", ev => {
          if (ev && ev.latLng) {
            const idx = nearestElevIdx(ev.latLng.lat(), ev.latLng.lng());
            if (idx >= 0) syncElevAtIdx(idx, true);
          }
        });
        hitLine.addListener("mouseout", () => clearElevSync(true));
        map.addListener("mouseout", () => clearElevSync(true));
      };

      const fitRoute = () => {
        if (!map) return;
        try {
          gm.event.trigger(map, "resize");
          map.fitBounds(bounds, 24);
        } catch (_) {}
      };

      mapHoverCtrl = {
        setCursor: (lat, lng) => {
          if (!hoverPin || !map) return;
          hoverPin.position = { lat, lng };
          if (hoverPin.map !== map) hoverPin.map = map;
        },
        clearCursor: () => {
          if (hoverPin && hoverPin.map !== null) hoverPin.map = null;
        },
      };

      mountInstance();
      fitRoute();
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(fitRoute);

      const resetBtn = detailBox.querySelector("#seg-map-reset-btn");
      resetBtn?.addEventListener("click", fitRoute);
      const onThemeChange = () => {
        mountInstance();
        fitRoute();
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(fitRoute);
      };
      const onSubtabChange = e => { if (e && e.detail && e.detail.subtab === "sp-starred") setTimeout(fitRoute, 50); };
      const onToggle = () => {
        ssSet("gs_seg_map_open", mapDet.open ? "1" : "0");
        syncMapGridState();
        if (mapDet.open) setTimeout(fitRoute, 50);
      };
      window.addEventListener?.("gs:themechange", onThemeChange);
      window.addEventListener?.("gs:subtabchange", onSubtabChange);
      mapDet?.addEventListener("toggle", onToggle);
      cleanups.push(() => {
        resetBtn?.removeEventListener("click", fitRoute);
        window.removeEventListener?.("gs:themechange", onThemeChange);
        window.removeEventListener?.("gs:subtabchange", onSubtabChange);
        mapDet?.removeEventListener("toggle", onToggle);
        disposeInstance();
      });
      return true;
    };

    let _leafletPromise = null;
    const ensureLeaflet = () => {
      if (window.L) return Promise.resolve(true);
      if (_leafletPromise) return _leafletPromise;
      if (!document.head || typeof document.createElement !== "function") return Promise.resolve(false);
      _leafletPromise = new Promise(resolve => {
        if (!document.querySelector('link[data-gs-leaflet="1"]')) {
          const lnk = document.createElement("link");
          lnk.rel = "stylesheet";
          lnk.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
          lnk.crossOrigin = "";
          lnk.dataset.gsLeaflet = "1";
          document.head.appendChild(lnk);
        }
        const sc = document.createElement("script");
        sc.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
        sc.crossOrigin = "";
        sc.async = true;
        sc.onload = () => resolve(Boolean(window.L));
        sc.onerror = () => resolve(false);
        document.head.appendChild(sc);
      });
      return _leafletPromise;
    };

    const mountLeafletFallback = () => {
      if (window.L) {
        initLeafletStreetMap();
        return;
      }
      ensureLeaflet().then(loaded => {
        if (typeof isStillActive === "function" && !isStillActive()) return;
        if (loaded) initLeafletStreetMap();
      });
    };

    if (useGoogle) {
      ensureGoogleMaps(googleKey).then(ok => {
        if (typeof isStillActive === "function" && !isStillActive()) return;
        if (ok && initGoogleStreetMap()) return;
        const lbl = detailBox.querySelector("#seg-map-provider-lbl");
        if (lbl) lbl.textContent = "街道地圖";
        mountLeafletFallback();
      });
    } else {
      mountLeafletFallback();
      const onToggle = () => {
        ssSet("gs_seg_map_open", mapDet.open ? "1" : "0");
        syncMapGridState();
      };
      mapDet?.addEventListener("toggle", onToggle);
      cleanups.push(() => mapDet?.removeEventListener("toggle", onToggle));
    }

    return () => {
      cleanups.forEach(fn => fn());
      if (activeMap) {
        try { if (typeof activeMap.remove === "function") activeMap.remove(); } catch (_) {}
        activeMap = null;
      }
    };
  }

  GS.starredMap = {
    decodePolyline,
    buildElevProfileData,
    prepareSegmentMap,
    mountSegmentMap,
  };
})();
