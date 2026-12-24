/* 星號路段路線 Polyline 解碼、SVG 備援投影繪製與 Google Maps SDK 載入器 */
(() => {
  const GS = (window.GS = window.GS || {});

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

  function bindFallbackSvgHover(detailBox, svgFallback, epPts, onSelectIdx, onClear) {
    const fbSvg = detailBox && detailBox.querySelector("#seg-fallback-svg");
    if (!fbSvg || !svgFallback || !svgFallback.toPx || !Array.isArray(epPts) || !epPts.length) return;
    const pxPts = epPts.map((p, i) => {
      if (p.lat === null || p.lng === null) return null;
      const xy = svgFallback.toPx([p.lat, p.lng]);
      return { i, x: xy[0], y: xy[1] };
    }).filter(Boolean);
    if (!pxPts.length) return;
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
      onSelectIdx(best);
    });
    fbSvg.addEventListener("mouseleave", onClear);
  }

  let _gmapsPromise = null;
  let _gmapsFailed = false;
  let _gmapsLibs = null;

  function ensureGoogleMaps(apiKey) {
    if (!apiKey || _gmapsFailed) return Promise.resolve(null);
    if (_gmapsLibs && _gmapsLibs.Map && _gmapsLibs.AdvancedMarkerElement) return Promise.resolve(_gmapsLibs);
    if (_gmapsPromise) return _gmapsPromise;
    if (typeof document.createElement !== "function" || !document.head) return Promise.resolve(null);
    const loadLibs = async () => {
      const gm = window.google && window.google.maps;
      if (!gm) return null;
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
            return _gmapsLibs;
          }
        }
        if (gm.Map && gm.marker && gm.marker.AdvancedMarkerElement) {
          _gmapsLibs = { Map: gm.Map, AdvancedMarkerElement: gm.marker.AdvancedMarkerElement, ColorScheme: gm.ColorScheme || null };
          return _gmapsLibs;
        }
      } catch (_) {}
      return null;
    };
    if (window.google && window.google.maps) {
      _gmapsPromise = loadLibs();
      return _gmapsPromise;
    }
    _gmapsPromise = new Promise(resolve => {
      window.gm_authFailure = () => {
        _gmapsFailed = true;
        resolve(null);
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
        resolve(null);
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

  GS.starredGeo = {
    decodePolyline,
    buildGeoProjector,
    renderRouteFallbackSvg,
    bindFallbackSvgHover,
    ensureGoogleMaps,
    isGoogleMapsFailed: () => _gmapsFailed,
    makeGoogleDotMarkerEl,
  };
})();
