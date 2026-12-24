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

  function renderRouteFallbackSvg(pts, startLl, endLl, opts = {}) {
    if (!Array.isArray(pts) || pts.length < 2) {
      return { html: `<div class="empty-note" style="padding:28px 12px">尚無此路段的 GPS 軌跡資料</div>`, toPx: null };
    }
    const W = Number(opts.width || 400), H = Number(opts.height || 220), pad = Number(opts.pad || 22);
    const color = opts.color || "#fc5200";
    const svgIdAttr = opts.id === "" ? "" : ` id="${opts.id || "seg-fallback-svg"}"`;
    const toPx = buildGeoProjector(pts, W, H, pad);
    const polyPts = pts.map(toPx);
    const dAttr = polyPts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt[0].toFixed(1)} ${pt[1].toFixed(1)}`).join(" ");
    const sp = toPx(Array.isArray(startLl) && startLl.length === 2 ? startLl : pts[0]);
    const ep = toPx(Array.isArray(endLl) && endLl.length === 2 ? endLl : pts[pts.length - 1]);
    const hoverSvg = opts.includeHover === false
      ? ""
      : `<circle id="seg-svg-hover" cx="0" cy="0" r="6" fill="#38bdf8" stroke="#fff" stroke-width="2.2" visibility="hidden" />`;
    return {
      toPx,
      html: `<svg${svgIdAttr} viewBox="0 0 ${W} ${H}" style="width:100%;height:100%;display:block;touch-action:pan-y" aria-label="${opts.ariaLabel || "路段路線輪廓"}">
        <path d="${dAttr}" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
        <path d="${dAttr}" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${sp[0].toFixed(1)}" cy="${sp[1].toFixed(1)}" r="5.5" fill="#10b981" stroke="#fff" stroke-width="2" />
        <circle cx="${ep[0].toFixed(1)}" cy="${ep[1].toFixed(1)}" r="5.5" fill="#ef4444" stroke="#fff" stroke-width="2" />
        ${hoverSvg}
      </svg>`,
    };
  }

  function renderRoutePreviewSvg(encoded, opts = {}) {
    const pts = decodePolyline(encoded);
    if (pts.length < 2) return "";
    return renderRouteFallbackSvg(pts, null, null, {
      width: 440,
      height: 168,
      pad: 18,
      id: "",
      includeHover: false,
      ariaLabel: "GPX 路線預覽圖",
      ...opts,
    }).html;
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

  let _leafletPromise = null;
  function getStreetTileConfig(theme) {
    return theme === "dark"
      ? { url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", attr: "&copy; OpenStreetMap &copy; CARTO", maxZoom: 19 }
      : { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", attr: "&copy; OpenStreetMap contributors", maxZoom: 19 };
  }

  function ensureLeaflet() {
    if (window.L) return Promise.resolve(true);
    if (_leafletPromise) return _leafletPromise;
    if (typeof document === "undefined" || !document.head || typeof document.createElement !== "function") return Promise.resolve(false);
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
  }

  let _gmapsPromise = null;
  let _gmapsFailed = false;
  let _gmapsLibs = null;
  const _authFailureHooks = new Set();
  const isGoogleMapsFailed = () => _gmapsFailed;

  function ensureGoogleMaps(apiKey) {
    if (!apiKey || _gmapsFailed) return Promise.resolve(null);
    if (_gmapsLibs && _gmapsLibs.Map && _gmapsLibs.AdvancedMarkerElement) return Promise.resolve(_gmapsLibs);
    if (_gmapsPromise) return _gmapsPromise;
    if (typeof document.createElement !== "function" || !document.head) return Promise.resolve(null);
    const prevAuthFailure = window.gm_authFailure;
    window.gm_authFailure = () => {
      _gmapsFailed = true;
      _gmapsLibs = null;
      _authFailureHooks.forEach(fn => { try { fn(); } catch (_) {} });
      if (typeof prevAuthFailure === "function" && prevAuthFailure !== window.gm_authFailure) {
        try { prevAuthFailure(); } catch (_) {}
      }
    };
    const loadLibs = async () => {
      const gm = window.google && window.google.maps;
      if (!gm || _gmapsFailed) return null;
      try {
        if (typeof gm.importLibrary === "function") {
          const [mapsLib, markerLib, coreLib] = await Promise.all([
            gm.importLibrary("maps"),
            gm.importLibrary("marker"),
            gm.importLibrary("core").catch(() => ({})),
          ]);
          const MapCtor = (mapsLib && mapsLib.Map) || gm.Map;
          const PolylineCtor = (mapsLib && mapsLib.Polyline) || gm.Polyline;
          const AdvCtor = (markerLib && markerLib.AdvancedMarkerElement) || (gm.marker && gm.marker.AdvancedMarkerElement);
          const LatLngBoundsCtor = (coreLib && coreLib.LatLngBounds) || gm.LatLngBounds;
          const ColorScheme = (coreLib && coreLib.ColorScheme) || gm.ColorScheme || null;
          if (MapCtor && AdvCtor) {
            _gmapsLibs = { Map: MapCtor, Polyline: PolylineCtor, AdvancedMarkerElement: AdvCtor, LatLngBounds: LatLngBoundsCtor, ColorScheme };
            return _gmapsLibs;
          }
        }
        if (gm.Map && gm.marker && gm.marker.AdvancedMarkerElement) {
          _gmapsLibs = {
            Map: gm.Map,
            Polyline: gm.Polyline,
            AdvancedMarkerElement: gm.marker.AdvancedMarkerElement,
            LatLngBounds: gm.LatLngBounds,
            ColorScheme: gm.ColorScheme || null,
          };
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
      let settled = false;
      const done = val => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => { _gmapsFailed = true; done(null); }, 8000);
      const onFail = () => done(null);
      _authFailureHooks.add(onFail);
      window.__gsGmapsReady = () => {
        _authFailureHooks.delete(onFail);
        loadLibs().then(done);
      };
      const sc = document.createElement("script");
      sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&libraries=marker&loading=async&callback=__gsGmapsReady`;
      sc.async = true;
      sc.defer = true;
      sc.onerror = () => {
        _authFailureHooks.delete(onFail);
        _gmapsFailed = true;
        done(null);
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

  function createModalRouteMapController(routeEl, apiKey, getThemeFn) {
    if (!routeEl) return { update: () => {}, destroy: () => {} };
    const boxEl = routeEl.querySelector("#cal-modal-route-box");
    const tagEl = routeEl.querySelector("#cal-modal-route-tag");
    const svgLayer = document.createElement("div");
    svgLayer.className = "cal-modal-route-svg";
    const gmapLayer = document.createElement("div");
    gmapLayer.className = "cal-modal-route-gmap";
    if (boxEl) {
      boxEl.innerHTML = "";
      boxEl.appendChild(svgLayer);
      boxEl.appendChild(gmapLayer);
    }

    let destroyed = false;
    let map = null, haloLine = null, routeLine = null, startMarker = null, endMarker = null;
    let lMap = null, lHalo = null, lRoute = null, lStart = null, lEnd = null, lTiles = null;
    let gmapsLoading = false, leafletLoading = false, mapReady = false, stallTimer = null;
    let pendingPts = null, pendingColor = "#fc5200", BoundsCtor = null;

    const disposeGmap = () => {
      const gm = window.google && window.google.maps;
      if (startMarker) { startMarker.map = null; startMarker = null; }
      if (endMarker) { endMarker.map = null; endMarker = null; }
      if (haloLine) { haloLine.setMap(null); haloLine = null; }
      if (routeLine) { routeLine.setMap(null); routeLine = null; }
      if (map && gm?.event) { gm.event.clearInstanceListeners(map); }
      map = null;
    };

    const applyRouteToLeaflet = (pts, color) => {
      if (!lMap || !pts || pts.length < 2) return;
      lHalo.setLatLngs(pts);
      lRoute.setLatLngs(pts);
      lRoute.setStyle({ color });
      lStart.setLatLng(pts[0]);
      lEnd.setLatLng(pts[pts.length - 1]);
      if (mapReady && tagEl) tagEl.textContent = "OpenStreetMap";
      const fit = () => {
        if (!lMap || destroyed) return;
        try {
          lMap.invalidateSize(false);
          lMap.fitBounds(lRoute.getBounds(), { padding: [22, 22] });
        } catch (_) {}
      };
      fit();
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(fit);
    };

    const initLeafletFallback = () => {
      if (destroyed || lMap || !gmapLayer || routeEl.hidden) return;
      if (!window.L) {
        if (leafletLoading) return;
        leafletLoading = true;
        ensureLeaflet().then(ok => {
          leafletLoading = false;
          if (!destroyed && ok && !routeEl.hidden) {
            if (typeof requestAnimationFrame === "function") requestAnimationFrame(initLeafletFallback);
            else initLeafletFallback();
          }
        });
        return;
      }
      disposeGmap();
      gmapLayer.innerHTML = "";
      const L = window.L;
      const cfg = getStreetTileConfig(typeof getThemeFn === "function" ? getThemeFn() : "light");
      lMap = L.map(gmapLayer, {
        zoomControl: false,
        attributionControl: true,
        dragging: false,
        touchZoom: false,
        doubleClickZoom: false,
        scrollWheelZoom: false,
        boxZoom: false,
        keyboard: false,
      });
      lTiles = L.tileLayer(cfg.url, { attribution: cfg.attr, maxZoom: cfg.maxZoom });
      lTiles.once("load", () => {
        if (destroyed) return;
        mapReady = true;
        gmapLayer.classList.add("is-ready");
        if (tagEl) tagEl.textContent = "OpenStreetMap";
      });
      lTiles.addTo(lMap);
      lHalo = L.polyline([], { color: "#0f172a", weight: 6, opacity: 0.35, lineCap: "round" }).addTo(lMap);
      lRoute = L.polyline([], { color: pendingColor, weight: 4, opacity: 0.96, lineCap: "round" }).addTo(lMap);
      lStart = L.circleMarker([0, 0], { radius: 6, fillColor: "#10b981", color: "#ffffff", weight: 2, fillOpacity: 1 }).addTo(lMap);
      lEnd = L.circleMarker([0, 0], { radius: 6, fillColor: "#ef4444", color: "#ffffff", weight: 2, fillOpacity: 1 }).addTo(lMap);
      if (pendingPts && pendingPts.length >= 2) applyRouteToMapOrLeaflet(pendingPts, pendingColor);
    };

    const revertToFallback = () => {
      if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
      mapReady = false;
      gmapLayer.classList.remove("is-ready");
      if (tagEl) tagEl.textContent = "GPX 路線預覽";
      disposeGmap();
      initLeafletFallback();
    };
    _authFailureHooks.add(revertToFallback);

    const applyRouteToMapOrLeaflet = (pts, color) => {
      if (lMap) { applyRouteToLeaflet(pts, color); return; }
      const gm = window.google && window.google.maps;
      const Bnd = BoundsCtor || gm?.LatLngBounds;
      if (!map || !gm || !Bnd || !pts || pts.length < 2) return;
      try {
        const path = pts.map(p => ({ lat: p[0], lng: p[1] }));
        const bounds = new Bnd();
        path.forEach(pt => bounds.extend(pt));
        haloLine.setPath(path);
        routeLine.setPath(path);
        routeLine.setOptions({ strokeColor: color });
        startMarker.position = path[0];
        endMarker.position = path[path.length - 1];
        if (mapReady && tagEl) tagEl.textContent = "Google 街道地圖";
        const fit = () => {
          if (!map || destroyed) return;
          try { gm.event.trigger(map, "resize"); map.fitBounds(bounds, 22); } catch (_) {}
        };
        fit();
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(fit);
      } catch (_) {
        revertToFallback();
      }
    };

    const initSingleMap = gmapsLibs => {
      const gm = window.google && window.google.maps;
      const Poly = gmapsLibs?.Polyline || gm?.Polyline;
      const Bnd = gmapsLibs?.LatLngBounds || gm?.LatLngBounds;
      if (destroyed || map || lMap || !gmapLayer || !gm || !gmapsLibs || !Poly || !Bnd || routeEl.hidden) return;
      BoundsCtor = Bnd;
      try {
        const { Map: MapCtor, AdvancedMarkerElement, ColorScheme } = gmapsLibs;
        const mapOpts = {
          mapId: "DEMO_MAP_ID",
          mapTypeId: "roadmap",
          disableDefaultUI: true,
          clickableIcons: false,
          keyboardShortcuts: false,
          gestureHandling: "none",
        };
        if (ColorScheme && typeof getThemeFn === "function") {
          mapOpts.colorScheme = getThemeFn() === "dark" ? ColorScheme.DARK : ColorScheme.LIGHT;
        }
        map = new MapCtor(gmapLayer, mapOpts);
        haloLine = new Poly({ path: [], map, strokeColor: "#0f172a", strokeOpacity: 0.35, strokeWeight: 6, clickable: false, zIndex: 1 });
        routeLine = new Poly({ path: [], map, strokeColor: pendingColor, strokeOpacity: 0.96, strokeWeight: 4, clickable: false, zIndex: 2 });
        startMarker = new AdvancedMarkerElement({ position: { lat: 0, lng: 0 }, map, title: "起點", zIndex: 4, content: makeGoogleDotMarkerEl("#10b981", 12, 2) });
        endMarker = new AdvancedMarkerElement({ position: { lat: 0, lng: 0 }, map, title: "終點", zIndex: 4, content: makeGoogleDotMarkerEl("#ef4444", 12, 2) });

        stallTimer = setTimeout(() => {
          if (!mapReady && !destroyed) revertToFallback();
        }, 4500);
        gm.event.addListenerOnce(map, "tilesloaded", () => {
          if (destroyed || _gmapsFailed) return;
          if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
          mapReady = true;
          gmapLayer.classList.add("is-ready");
          if (tagEl) tagEl.textContent = "Google 街道地圖";
        });
        if (pendingPts && pendingPts.length >= 2) applyRouteToMapOrLeaflet(pendingPts, pendingColor);
      } catch (_) {
        revertToFallback();
      }
    };

    const update = (encoded, color) => {
      if (destroyed) return;
      const pts = decodePolyline(encoded);
      if (pts.length < 2) {
        routeEl.hidden = true;
        pendingPts = null;
        return;
      }
      routeEl.hidden = false;
      pendingPts = pts;
      pendingColor = color || "#fc5200";
      svgLayer.innerHTML = renderRoutePreviewSvg(encoded, { color: pendingColor });
      if (!mapReady && tagEl) tagEl.textContent = "GPX 路線預覽";
      if (map || lMap) {
        applyRouteToMapOrLeaflet(pts, pendingColor);
        return;
      }
      if (apiKey && !isGoogleMapsFailed()) {
        if (!gmapsLoading) {
          gmapsLoading = true;
          ensureGoogleMaps(apiKey).then(libs => {
            gmapsLoading = false;
            if (destroyed || routeEl.hidden) return;
            if (libs) {
              if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => initSingleMap(libs));
              else initSingleMap(libs);
            } else {
              initLeafletFallback();
            }
          }).catch(() => { gmapsLoading = false; if (!destroyed && !routeEl.hidden) initLeafletFallback(); });
        }
        return;
      }
      initLeafletFallback();
    };

    const destroy = () => {
      destroyed = true;
      _authFailureHooks.delete(revertToFallback);
      if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
      disposeGmap();
      if (lMap) {
        try { lMap.remove(); } catch (_) {}
        lMap = null;
      }
      lHalo = lRoute = lStart = lEnd = lTiles = null;
    };

    return { update, destroy };
  }

  GS.starredGeo = {
    decodePolyline,
    buildGeoProjector,
    renderRouteFallbackSvg,
    renderRoutePreviewSvg,
    bindFallbackSvgHover,
    createModalRouteMapController,
    ensureGoogleMaps,
    ensureLeaflet,
    getStreetTileConfig,
    isGoogleMapsFailed,
    makeGoogleDotMarkerEl,
  };
})();
