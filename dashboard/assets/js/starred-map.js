/* 星號路段互動式地圖掛載引擎（Google Maps、Leaflet 與 SVG 備援） */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, ssGet, ssSet, esc, ico, getTheme } = GS.core;
  const {
    decodePolyline, renderRouteFallbackSvg, bindFallbackSvgHover,
    ensureGoogleMaps, isGoogleMapsFailed, makeGoogleDotMarkerEl,
  } = GS.starredGeo;
  const { buildElevProfileData, renderElevProfileHtml, createElevSyncController } = GS.starredElev;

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
    const useGoogle = Boolean(googleKey) && !isGoogleMapsFailed();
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

    const elevCtrl = createElevSyncController(detailBox, epPts, () => mapHoverCtrl);
    bindFallbackSvgHover(
      detailBox,
      svgFallback,
      epPts,
      idx => elevCtrl.syncAtIdx(idx, true),
      () => elevCtrl.clearSync(true),
    );

    const cleanups = [];
    const bindMapLifecycle = fitRoute => {
      const resetBtn = detailBox.querySelector("#seg-map-reset-btn");
      resetBtn?.addEventListener("click", fitRoute);
      const onSubtabChange = e => { if (e && e.detail && e.detail.subtab === "sp-starred") setTimeout(fitRoute, 45); };
      const onToggle = () => {
        ssSet("gs_seg_map_open", mapDet.open ? "1" : "0");
        syncMapGridState();
        if (mapDet.open) setTimeout(fitRoute, 45);
      };
      window.addEventListener?.("gs:subtabchange", onSubtabChange);
      mapDet?.addEventListener("toggle", onToggle);
      cleanups.push(() => {
        resetBtn?.removeEventListener("click", fitRoute);
        window.removeEventListener?.("gs:subtabchange", onSubtabChange);
        mapDet?.removeEventListener("toggle", onToggle);
      });
    };

    const initLeafletStreetMap = () => {
      if (typeof window.L === "undefined" || !canvasEl) return;
      canvasEl.innerHTML = "";
      const L = window.L;
      const map = L.map(canvasEl, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
      activeMap = map;

      let tileLayer = null;
      const applyStreetTiles = () => {
        const cfg = getTheme() === "dark"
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
        setCursor: (lat, lng) => hoverDot.setLatLng([lat, lng]).setStyle({ fillOpacity: 1, opacity: 1 }),
        clearCursor: () => hoverDot.setStyle({ fillOpacity: 0, opacity: 0 }),
      };
      hitLine.on("mousemove", ev => {
        if (ev && ev.latlng) {
          const idx = elevCtrl.nearestIdx(ev.latlng.lat, ev.latlng.lng);
          if (idx >= 0) elevCtrl.syncAtIdx(idx, true);
        }
      });
      hitLine.on("mouseout", () => elevCtrl.clearSync(true));

      const fitRoute = () => {
        try {
          map.invalidateSize(false);
          map.fitBounds(routeLine.getBounds(), { padding: [24, 24] });
        } catch (_) {}
      };
      fitRoute();
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(fitRoute);

      bindMapLifecycle(fitRoute);
      window.addEventListener?.("gs:themechange", applyStreetTiles);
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
        window.removeEventListener?.("gs:themechange", applyStreetTiles);
        if (ro) ro.disconnect();
      });
    };

    const initGoogleStreetMap = gmapsLibs => {
      if (!canvasEl || !window.google || !window.google.maps || !gmapsLibs) return false;
      const gm = window.google.maps;
      const { Map: MapCtor, AdvancedMarkerElement, ColorScheme } = gmapsLibs;
      const path = mapPts.map(p => ({ lat: p[0], lng: p[1] }));
      const bounds = new gm.LatLngBounds();
      path.forEach(pt => bounds.extend(pt));
      const sp = startLl || mapPts[0];
      const ep = endLl || mapPts[mapPts.length - 1];

      let map = null, hitLine = null, startMarker = null, endMarker = null, hoverPin = null;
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
        const mapOpts = {
          mapId: "DEMO_MAP_ID",
          mapTypeId: "roadmap",
          mapTypeControl: false,
          streetViewControl: false,
          rotateControl: false,
          fullscreenControl: true,
          gestureHandling: "cooperative",
        };
        if (ColorScheme) mapOpts.colorScheme = getTheme() === "dark" ? ColorScheme.DARK : ColorScheme.LIGHT;
        map = new MapCtor(canvasEl, mapOpts);
        activeMap = map;

        new gm.Polyline({ path, map, strokeColor: "#0f172a", strokeOpacity: 0.35, strokeWeight: 6, clickable: false, zIndex: 1 });
        new gm.Polyline({ path, map, strokeColor: "#fc5200", strokeOpacity: 0.96, strokeWeight: 4, clickable: false, zIndex: 2 });
        hitLine = new gm.Polyline({ path, map, strokeColor: "#fc5200", strokeOpacity: 0.001, strokeWeight: 20, clickable: true, zIndex: 3 });

        startMarker = new AdvancedMarkerElement({ position: { lat: sp[0], lng: sp[1] }, map, title: "起點", zIndex: 4, content: makeGoogleDotMarkerEl("#10b981", 12, 2) });
        endMarker = new AdvancedMarkerElement({ position: { lat: ep[0], lng: ep[1] }, map, title: "終點", zIndex: 4, content: makeGoogleDotMarkerEl("#ef4444", 12, 2) });
        hoverPin = new AdvancedMarkerElement({ position: { lat: sp[0], lng: sp[1] }, map: null, zIndex: 10, content: makeGoogleDotMarkerEl("#38bdf8", 13, 2.2) });

        hitLine.addListener("mousemove", ev => {
          if (ev && ev.latLng) {
            const idx = elevCtrl.nearestIdx(ev.latLng.lat(), ev.latLng.lng());
            if (idx >= 0) elevCtrl.syncAtIdx(idx, true);
          }
        });
        hitLine.addListener("mouseout", () => elevCtrl.clearSync(true));
        map.addListener("mouseout", () => elevCtrl.clearSync(true));
      };

      const fitRoute = () => {
        if (!map) return;
        try { gm.event.trigger(map, "resize"); map.fitBounds(bounds, 24); } catch (_) {}
      };

      mapHoverCtrl = {
        setCursor: (lat, lng) => {
          if (!hoverPin || !map) return;
          hoverPin.position = { lat, lng };
          if (hoverPin.map !== map) hoverPin.map = map;
        },
        clearCursor: () => { if (hoverPin && hoverPin.map !== null) hoverPin.map = null; },
      };

      mountInstance();
      fitRoute();
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(fitRoute);

      bindMapLifecycle(fitRoute);
      const onThemeChange = () => {
        mountInstance();
        fitRoute();
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(fitRoute);
      };
      window.addEventListener?.("gs:themechange", onThemeChange);
      cleanups.push(() => {
        window.removeEventListener?.("gs:themechange", onThemeChange);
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
      if (window.L) { initLeafletStreetMap(); return; }
      ensureLeaflet().then(loaded => {
        if (typeof isStillActive === "function" && !isStillActive()) return;
        if (loaded) initLeafletStreetMap();
      });
    };

    if (useGoogle) {
      ensureGoogleMaps(googleKey).then(libs => {
        if (typeof isStillActive === "function" && !isStillActive()) return;
        if (libs && initGoogleStreetMap(libs)) return;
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

  GS.starredMap = { decodePolyline, buildElevProfileData, prepareSegmentMap, mountSegmentMap };
})();
