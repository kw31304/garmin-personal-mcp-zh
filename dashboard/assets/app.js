/* Garmin + Strava Multi-Page Dashboard Client */
(() => {
  const DATA = window.DASHBOARD_DATA || { strava: {}, garmin: {}, completeness: {} };
  let ACTIVE_SUBTAB = "";

  function ssGet(key) {
    try { return sessionStorage.getItem(key); } catch (_) { return null; }
  }
  function ssSet(key, val) {
    try { sessionStorage.setItem(key, String(val)); } catch (_) {}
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
    ssSet(scrollStorageKey(pageKey, ACTIVE_SUBTAB), Math.round(getDocScrollY()));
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
    location.href = "index.html";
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

  /* ---------------- Theme Toggle ---------------- */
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

  /* ---------------- SVG Charts (Smooth Area, Pill Bars, Donut + Drag Scrub) ---------------- */
  function buildSmoothPath(pts) {
    if (!pts.length) return "";
    if (pts.length === 1) return `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
      const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
      const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
      const cp2y = p2[1] - (p3[1] - p1[1]) / 6;
      d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
    }
    return d;
  }

  function renderBarChart(containerId, items, opts) {
    const { valueKey, labelKey, color, unit, tipFormatter } = opts;
    const W = 560, H = 200, padL = 36, padR = 10, padT = 16, padB = 28;
    const cw = W - padL - padR, ch = H - padT - padB;
    const vals = items.map(d => Number(d[valueKey] || 0));
    const maxVal = Math.max(...vals, 1);
    const bw = cw / Math.max(items.length, 1);
    const barW = Math.max(5, Math.min(24, bw * 0.58));
    const barRx = Math.min(6, barW / 2);

    const gridLines = [0, 0.5, 1].map(f => {
      const y = padT + ch * (1 - f);
      const v = Math.round(maxVal * f * 10) / 10;
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--grid-line)" stroke-dasharray="${f === 0 ? "" : "3 4"}" />` +
             `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" fill="var(--muted)" font-size="10">${v}</text>`;
    }).join("");

    const bars = items.map((d, i) => {
      const v = Number(d[valueKey] || 0);
      const bh = (v / maxVal) * ch;
      const cx = padL + i * bw + bw / 2;
      const x = padL + i * bw + (bw - barW) / 2;
      const y = padT + ch - bh;
      const fill = typeof color === "function" ? color(d) : color;
      const showLbl = items.length <= 14 || i % Math.ceil(items.length / 7) === 0 || i === items.length - 1;
      const tip = esc(tipFormatter ? tipFormatter(d) : `${d[labelKey]}：${v} ${unit}`);
      return `<g class="svg-pt" data-idx="${i}" data-x="${cx.toFixed(1)}" data-tip="${tip}">` +
             `<rect x="${(padL + i * bw).toFixed(1)}" y="${padT}" width="${bw.toFixed(1)}" height="${ch}" fill="transparent" />` +
             `<rect class="bar-rect" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(bh, v > 0 ? 3 : 0).toFixed(1)}" rx="${barRx.toFixed(1)}" fill="${fill}" opacity="0.92" />` +
             (showLbl ? `<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--muted)" font-size="9.5">${esc(d[labelKey])}</text>` : "") +
             `</g>`;
    }).join("");

    return `<div class="chart-wrap" id="${containerId}">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" data-mode="bar" data-w="${W}" data-pad-l="${padL}" data-pad-r="${padR}" data-count="${items.length}">
        ${gridLines}
        <line class="chart-guide" x1="0" y1="${padT}" x2="0" y2="${padT + ch}" visibility="hidden" />
        ${bars}
      </svg>
      <div class="chart-tip">點選或左右拖曳圖表查看數值</div>
    </div>`;
  }

  function renderLineChart(containerId, items, seriesList, unit, opts) {
    const W = 560, H = 200, padL = 36, padR = 12, padT = 16, padB = 28;
    const cw = W - padL - padR, ch = H - padT - padB;
    const baseY = padT + ch;
    const tl = opts && opts.targetLine && opts.targetLine.value !== null && opts.targetLine.value !== undefined && !Number.isNaN(Number(opts.targetLine.value))
      ? { value: Number(opts.targetLine.value), label: opts.targetLine.label || "目標", color: opts.targetLine.color || "#10b981" }
      : null;
    const allVals = [];
    items.forEach(d => seriesList.forEach(s => {
      if (d[s.key] !== null && d[s.key] !== undefined) allVals.push(Number(d[s.key]));
    }));
    if (tl) allVals.push(tl.value);
    if (!allVals.length) return `<div class="empty-note">尚無資料</div>`;

    let minV = Math.min(...allVals);
    let maxV = Math.max(...allVals);
    if (minV === maxV) { minV -= 5; maxV += 5; }
    const span = maxV - minV;
    const yMin = Math.max(0, Math.floor(minV - span * 0.14));
    const yMax = Math.ceil(maxV + span * 0.14);

    const mapX = i => padL + (items.length <= 1 ? cw / 2 : (i / (items.length - 1)) * cw);
    const mapY = v => padT + ch - ((v - yMin) / Math.max(yMax - yMin, 1)) * ch;

    const gridLines = [0, 0.5, 1].map(f => {
      const val = Math.round((yMin + (yMax - yMin) * f) * 10) / 10;
      const y = padT + ch * (1 - f);
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--grid-line)" stroke-dasharray="${f === 0 ? "" : "3 4"}" />` +
             `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" fill="var(--muted)" font-size="10">${val}</text>`;
    }).join("");

    const gradDefs = seriesList.map((s, si) => {
      const gid = `${containerId}-grad-${si}`;
      return `<linearGradient id="${esc(gid)}" x1="0" y1="0" x2="0" y2="1">` +
             `<stop offset="0%" stop-color="${s.color}" stop-opacity="0.26" />` +
             `<stop offset="100%" stop-color="${s.color}" stop-opacity="0.01" />` +
             `</linearGradient>`;
    }).join("");

    const paths = seriesList.map((s, si) => {
      const gid = `${containerId}-grad-${si}`;
      const segments = [];
      let curSeg = [];
      items.forEach((d, i) => {
        if (d[s.key] !== null && d[s.key] !== undefined) {
          curSeg.push([mapX(i), mapY(Number(d[s.key]))]);
        } else if (curSeg.length) {
          segments.push(curSeg);
          curSeg = [];
        }
      });
      if (curSeg.length) segments.push(curSeg);

      const segHtml = segments.map(seg => {
        const lineD = buildSmoothPath(seg);
        const areaD = seg.length >= 2
          ? `${lineD} L ${seg[seg.length - 1][0].toFixed(1)} ${baseY.toFixed(1)} L ${seg[0][0].toFixed(1)} ${baseY.toFixed(1)} Z`
          : "";
        return (areaD ? `<path d="${areaD}" fill="url(#${esc(gid)})" />` : "") +
               `<path d="${lineD}" fill="none" stroke="${s.color}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" />`;
      }).join("");

      const showDots = items.length <= 24;
      const dots = showDots ? segments.flat().map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.4" fill="${s.color}" />`).join("") : "";
      return `${segHtml}${dots}`;
    }).join("");

    const hitW = cw / Math.max(items.length, 1);
    const step = Math.max(1, Math.ceil(items.length / 6));
    const hitTargets = items.map((d, i) => {
      const x = mapX(i);
      const parts = seriesList.map(s => `${s.label}: ${d[s.key] ?? "無"}`).join(" ｜ ");
      const showLbl = i === 0 || i === items.length - 1 || (i % step === 0 && items.length - 1 - i >= Math.ceil(step * 0.5));
      const tipText = opts && opts.tipFormatter ? opts.tipFormatter(d) : `${d.date}：${parts} ${unit}`;
      const rings = seriesList.map(s => {
        const raw = d[s.key];
        if (raw === null || raw === undefined) return "";
        return `<circle class="pt-ring" cx="${x.toFixed(1)}" cy="${mapY(Number(raw)).toFixed(1)}" r="5" fill="#ffffff" stroke="${s.color}" stroke-width="2.5" />`;
      }).join("");
      return `<g class="svg-pt" data-idx="${i}" data-x="${x.toFixed(1)}" data-date="${esc(d.date || "")}" data-tip="${esc(tipText)}">` +
             `<rect x="${(x - hitW / 2).toFixed(1)}" y="${padT}" width="${hitW.toFixed(1)}" height="${ch}" fill="transparent" />` +
             rings +
             (showLbl ? `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--muted)" font-size="9.5">${esc(d.label)}</text>` : "") +
             `</g>`;
    }).join("");

    const targetSvg = tl
      ? (() => {
          const ty = mapY(tl.value);
          return `<line x1="${padL}" y1="${ty.toFixed(1)}" x2="${W - padR}" y2="${ty.toFixed(1)}" stroke="${tl.color}" stroke-width="1.4" stroke-dasharray="4 3" opacity="0.88" />` +
                 `<text x="${W - padR}" y="${Math.max(padT + 9, ty - 4).toFixed(1)}" text-anchor="end" fill="${tl.color}" font-size="9.5" font-weight="600">${esc(tl.label)}</text>`;
        })()
      : "";

    return `<div class="chart-wrap" id="${containerId}">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" data-mode="line" data-w="${W}" data-pad-l="${padL}" data-pad-r="${padR}" data-count="${items.length}">
        <defs>${gradDefs}</defs>
        ${gridLines}
        ${targetSvg}
        <line class="chart-guide" x1="0" y1="${padT}" x2="0" y2="${baseY}" visibility="hidden" />
        ${paths}
        ${hitTargets}
      </svg>
      <div class="chart-tip">點選或左右拖曳圖表查看數值</div>
    </div>`;
  }

  function renderDonutBreakdown(containerId, items, centerTop, centerVal, centerSub) {
    if (!Array.isArray(items) || !items.length) return `<div class="empty-note">尚無資料</div>`;
    const r = 64, cx = 88, cy = 88;
    const circ = 2 * Math.PI * r;
    const gap = items.length > 1 ? 3 : 0;
    let offset = 0;

    const arcs = items.map((it, idx) => {
      const frac = Math.max(0, Number(it.pct || 0)) / 100;
      const segLen = Math.max(0, frac * circ - gap);
      const dashArray = `${segLen.toFixed(2)} ${(circ - segLen).toFixed(2)}`;
      const dashOffset = (-offset).toFixed(2);
      offset += frac * circ;
      return `<circle class="donut-arc" data-didx="${idx}" data-tip="${esc(it.tip)}" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${it.color}" stroke-width="20" stroke-dasharray="${dashArray}" stroke-dashoffset="${dashOffset}" transform="rotate(-90 ${cx} ${cy})" />`;
    }).join("");

    const rows = items.map((it, idx) => `
      <div class="cat-bar-row" data-didx="${idx}" data-tip="${esc(it.tip)}">
        <div class="cat-bar-name"><span class="cat-bar-dot" style="background:${it.color}"></span><span>${esc(it.label)}</span></div>
        <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${Math.min(100, Math.max(2, Number(it.pct || 0)))}%;background:${it.color}"></div></div>
        <div class="cat-bar-pct">${it.pct}%</div>
      </div>`).join("");

    return `<div class="chart-wrap donut-panel" id="${containerId}">
      <div class="donut-hero">
        <svg class="donut-svg" viewBox="0 0 176 176" aria-label="${esc(centerTop)}">
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border)" stroke-width="20" />
          ${arcs}
          <text x="${cx}" y="${cy - 14}" text-anchor="middle" fill="var(--muted)" font-size="10.5" font-weight="600">${esc(centerTop)}</text>
          <text x="${cx}" y="${cy + 9}" text-anchor="middle" fill="var(--text-strong)" font-size="22" font-weight="750">${esc(centerVal)}</text>
          <text x="${cx}" y="${cy + 25}" text-anchor="middle" fill="var(--muted)" font-size="10">${esc(centerSub)}</text>
        </svg>
      </div>
      <div class="cat-bars">${rows}</div>
      <div class="chart-tip">點選或滑過類別查看詳細比例</div>
    </div>`;
  }

  function bindChartTips(root) {
    root.querySelectorAll(".chart-wrap").forEach(wrap => {
      const tipEl = wrap.querySelector(".chart-tip");
      const svg = wrap.querySelector(".chart-svg");
      if (tipEl && svg) {
        const pts = [...svg.querySelectorAll(".svg-pt")];
        const guide = svg.querySelector(".chart-guide");
        const count = Number(svg.dataset.count || pts.length || 0);
        const W = Number(svg.dataset.w || 560);
        const padL = Number(svg.dataset.padL || 34);
        const padR = Number(svg.dataset.padR || 10);
        const cw = Math.max(W - padL - padR, 1);
        const mode = svg.dataset.mode || "bar";

        const activateIdx = idx => {
          if (!pts.length) return;
          const clamped = Math.max(0, Math.min(pts.length - 1, idx));
          const pt = pts[clamped];
          svg.classList.add("has-active");
          pts.forEach((p, k) => p.classList.toggle("active", k === clamped));
          if (guide && pt.dataset.x) {
            guide.setAttribute("x1", pt.dataset.x);
            guide.setAttribute("x2", pt.dataset.x);
            guide.setAttribute("visibility", "visible");
          }
          tipEl.textContent = pt.dataset.tip || "";
          if (typeof wrap._onSelect === "function") {
            wrap._onSelect(clamped, pt.dataset.date || "", pt);
          }
        };
        wrap._activateIdx = activateIdx;

        const idxFromClientX = clientX => {
          if (!svg.getBoundingClientRect || !count) return 0;
          const rect = svg.getBoundingClientRect();
          if (!rect.width) return 0;
          const svgX = ((clientX - rect.left) / rect.width) * W;
          const ratio = (svgX - padL) / cw;
          if (mode === "line") {
            return count <= 1 ? 0 : Math.round(ratio * (count - 1));
          }
          return Math.floor(ratio * count);
        };

        pts.forEach((pt, idx) => {
          pt.addEventListener("click", () => activateIdx(idx));
        });

        let mouseDown = false;
        svg.addEventListener("pointerdown", e => {
          if (e.pointerType === "touch") return;
          mouseDown = true;
          activateIdx(idxFromClientX(e.clientX));
        });
        svg.addEventListener("pointermove", e => {
          if (e.pointerType === "touch") return;
          if (mouseDown || e.pointerType === "mouse") {
            activateIdx(idxFromClientX(e.clientX));
          }
        });
        const stopMouse = () => { mouseDown = false; };
        svg.addEventListener("pointerup", stopMouse);
        svg.addEventListener("pointercancel", stopMouse);
        svg.addEventListener("pointerleave", stopMouse);

        let touchStartX = 0, touchStartY = 0, touchScrubbing = false;
        svg.addEventListener("touchstart", e => {
          const t = e.touches && e.touches[0];
          if (!t) return;
          touchStartX = t.clientX;
          touchStartY = t.clientY;
          touchScrubbing = false;
          activateIdx(idxFromClientX(t.clientX));
        }, { passive: true });
        svg.addEventListener("touchmove", e => {
          const t = e.touches && e.touches[0];
          if (!t) return;
          const dx = t.clientX - touchStartX;
          const dy = t.clientY - touchStartY;
          if (!touchScrubbing && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
            touchScrubbing = true;
          }
          if (touchScrubbing) {
            if (e.cancelable) e.preventDefault();
            activateIdx(idxFromClientX(t.clientX));
          }
        }, { passive: false });
        svg.addEventListener("touchend", () => { touchScrubbing = false; }, { passive: true });
      }

      const ratioBar = wrap.querySelector(".ratio-bar");
      if (tipEl && ratioBar) {
        const segs = [...ratioBar.querySelectorAll(".ratio-seg")];
        const selectSeg = seg => {
          if (!seg) return;
          ratioBar.classList.add("has-active");
          segs.forEach(s => s.classList.toggle("active", s === seg));
          tipEl.textContent = seg.dataset.tip || "";
        };
        const segAtClientX = clientX => {
          if (!ratioBar.getBoundingClientRect) return segs[0];
          const rect = ratioBar.getBoundingClientRect();
          if (!rect.width) return segs[0];
          const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
          let acc = 0;
          for (const s of segs) {
            acc += Number(s.dataset.pct || 0);
            if (pct <= acc) return s;
          }
          return segs[segs.length - 1];
        };
        segs.forEach(seg => seg.addEventListener("click", () => selectSeg(seg)));
        let rMouseDown = false;
        ratioBar.addEventListener("pointerdown", e => {
          if (e.pointerType === "touch") return;
          rMouseDown = true;
          selectSeg(segAtClientX(e.clientX));
        });
        ratioBar.addEventListener("pointermove", e => {
          if (e.pointerType === "touch") return;
          if (rMouseDown || e.pointerType === "mouse") selectSeg(segAtClientX(e.clientX));
        });
        ratioBar.addEventListener("pointerup", () => { rMouseDown = false; });
        ratioBar.addEventListener("pointerleave", () => { rMouseDown = false; });
        let rStartX = 0, rStartY = 0, rScrub = false;
        ratioBar.addEventListener("touchstart", e => {
          const t = e.touches && e.touches[0];
          if (!t) return;
          rStartX = t.clientX;
          rStartY = t.clientY;
          rScrub = false;
          selectSeg(segAtClientX(t.clientX));
        }, { passive: true });
        ratioBar.addEventListener("touchmove", e => {
          const t = e.touches && e.touches[0];
          if (!t) return;
          const dx = t.clientX - rStartX, dy = t.clientY - rStartY;
          if (!rScrub && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) rScrub = true;
          if (rScrub) {
            if (e.cancelable) e.preventDefault();
            selectSeg(segAtClientX(t.clientX));
          }
        }, { passive: false });
      }

      if (tipEl && wrap.classList.contains("donut-panel")) {
        const arcs = [...wrap.querySelectorAll(".donut-arc")];
        const rows = [...wrap.querySelectorAll(".cat-bar-row")];
        const activateDonut = didx => {
          wrap.classList.add("has-active");
          arcs.forEach(a => a.classList.toggle("active", a.dataset.didx === String(didx)));
          rows.forEach(r => r.classList.toggle("active", r.dataset.didx === String(didx)));
          const hit = rows.find(r => r.dataset.didx === String(didx)) || arcs.find(a => a.dataset.didx === String(didx));
          if (hit && hit.dataset.tip) tipEl.textContent = hit.dataset.tip;
        };
        [...arcs, ...rows].forEach(node => {
          node.addEventListener("mouseenter", () => activateDonut(node.dataset.didx));
          node.addEventListener("click", () => activateDonut(node.dataset.didx));
        });
      }
    });
  }

  function bindSubtabs(contentRoot, tabs) {
    const pageKey = document.body.dataset.page || "";
    const dockSlot = document.getElementById("bottom-subtabs");
    const tabHost = dockSlot || contentRoot;
    const savedSub = ssGet(`gs_subtab_${pageKey}`);
    const hasSaved = Boolean(Array.isArray(tabs) && tabs.some(t => t.id === savedSub));
    const initialSub = hasSaved ? savedSub : (Array.isArray(tabs) && tabs[0] ? tabs[0].id : "");
    ACTIVE_SUBTAB = initialSub;

    if (dockSlot && Array.isArray(tabs)) {
      dockSlot.innerHTML = tabs.map(t =>
        `<button class="subtab-btn${t.id === initialSub ? " active" : ""}" data-sub="${esc(t.id)}">${esc(t.label)}</button>`
      ).join("");
    }
    if (initialSub) {
      contentRoot.querySelectorAll(".subpanel").forEach(p => p.classList.toggle("active", p.id === `sub-${initialSub}`));
    }
    tabHost.querySelectorAll(".subtab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.sub;
        if (target === ACTIVE_SUBTAB) {
          setDocScrollY(0, true);
          saveScrollNow(pageKey);
          return;
        }
        saveScrollNow(pageKey);
        ACTIVE_SUBTAB = target;
        ssSet(`gs_subtab_${pageKey}`, target);
        tabHost.querySelectorAll(".subtab-btn").forEach(b => b.classList.toggle("active", b === btn));
        contentRoot.querySelectorAll(".subpanel").forEach(p => p.classList.toggle("active", p.id === `sub-${target}`));
        restoreScrollNow(pageKey, target);
        if (typeof CustomEvent === "function" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(new CustomEvent("gs:subtabchange", { detail: { subtab: target } }));
        }
      });
    });
  }

  /* ---------------- Shared Horizontal Swipe & Stage Transition ---------------- */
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
      paneEl, badgeEl,
      canPrev, canNext,
      prevLabel, nextLabel,
      edgePrevLabel, edgeNextLabel,
      onPrev, onNext,
      onSuppressClick,
      shouldIgnoreTarget,
    } = opts;
    if (!paneEl) return;

    let dragActive = false, dragMode = "", startX = 0, startY = 0, lastDx = 0, lastOffset = 0, lastOp = 1;
    const hideBadge = () => {
      if (!badgeEl) return;
      badgeEl.className = "cal-swipe-badge";
      badgeEl.textContent = "";
    };
    const showBadge = dx => {
      if (!badgeEl || Math.abs(dx) < 20) { hideBadge(); return; }
      const isPrev = dx > 0;
      const valid = isPrev ? canPrev() : canNext();
      const sideCls = isPrev ? "left" : "right";
      badgeEl.textContent = valid
        ? (isPrev ? prevLabel() : nextLabel())
        : (isPrev ? (edgePrevLabel || "已是最前") : (edgeNextLabel || "已是最後"));
      badgeEl.className = `cal-swipe-badge show ${sideCls}${valid ? "" : " edge"}`;
    };
    const onStart = (x, y, target) => {
      if (shouldIgnoreTarget && shouldIgnoreTarget(target)) return;
      dragActive = true;
      dragMode = "";
      startX = x;
      startY = y;
      lastDx = 0;
      lastOffset = 0;
      lastOp = 1;
    };
    const onMove = (x, y, e) => {
      if (!dragActive) return;
      const dx = x - startX;
      const dy = y - startY;
      if (!dragMode) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          dragMode = "swipe";
          paneEl.classList.add("dragging");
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
        paneEl.style.transform = `translateX(${lastOffset.toFixed(1)}px)`;
        paneEl.style.opacity = lastOp.toFixed(2);
        showBadge(dx);
      }
    };
    const onEnd = () => {
      if (!dragActive && dragMode !== "swipe") return;
      const wasSwipe = dragMode === "swipe";
      const dx = lastDx;
      const snapMeta = { offset: lastOffset, opacity: lastOp };
      dragActive = false;
      dragMode = "";
      paneEl.classList.remove("dragging");
      hideBadge();
      if (wasSwipe) {
        if (onSuppressClick) onSuppressClick();
        const switched = dx > 48
          ? (canPrev() && onPrev(snapMeta))
          : (dx < -48 ? (canNext() && onNext(snapMeta)) : false);
        if (!switched) {
          paneEl.style.transform = "";
          paneEl.style.opacity = "";
        }
      }
    };

    paneEl.addEventListener("pointerdown", e => {
      if (e.pointerType === "touch") return;
      if (e.button !== 0) return;
      onStart(e.clientX, e.clientY, e.target);
    });
    paneEl.addEventListener("pointermove", e => {
      if (e.pointerType === "touch") return;
      onMove(e.clientX, e.clientY, e);
    });
    paneEl.addEventListener("pointerup", onEnd);
    paneEl.addEventListener("pointercancel", onEnd);
    paneEl.addEventListener("pointerleave", onEnd);

    paneEl.addEventListener("touchstart", e => {
      const t = e.touches && e.touches[0];
      if (t) onStart(t.clientX, t.clientY, e.target);
    }, { passive: true });
    paneEl.addEventListener("touchmove", e => {
      const t = e.touches && e.touches[0];
      if (t) onMove(t.clientX, t.clientY, e);
    }, { passive: false });
    paneEl.addEventListener("touchend", onEnd, { passive: true });
    paneEl.addEventListener("touchcancel", onEnd, { passive: true });
  }

  /* ---------------- Page 1: Training Calendar ---------------- */
  let CAL_MONTH = ssGet("gs_cal_month");
  let CAL_SELECTED_DATE = ssGet("gs_cal_date");

  function saveCalendarState() {
    ssSet("gs_cal_month", CAL_MONTH || "");
    ssSet("gs_cal_date", CAL_SELECTED_DATE || "");
  }

  function buildMonthOptions() {
    const s = DATA.strava || {};
    const gc = (DATA.completeness && DATA.completeness.garmin) || {};
    const candidates = [s.earliest_date, gc.earliest_date, s.latest_date, gc.latest_date].filter(Boolean).sort();
    const minYm = candidates.length ? candidates[0].slice(0, 7) : new Date().toISOString().slice(0, 7);
    const maxYm = candidates.length ? candidates[candidates.length - 1].slice(0, 7) : minYm;
    const out = [];
    let [y, m] = minYm.split("-").map(Number);
    const [ey, em] = maxYm.split("-").map(Number);
    while (y < ey || (y === ey && m <= em)) {
      out.push(`${y}-${String(m).padStart(2, "0")}`);
      m += 1;
      if (m === 13) { m = 1; y += 1; }
    }
    return out.reverse();
  }

  function renderCalendarPage(anim) {
    const el = document.getElementById("page-calendar");
    if (!el) return;
    const actsByDate = (DATA.strava && DATA.strava.calendar_by_date) || {};
    const healthByDate = (DATA.garmin && DATA.garmin.calendar_health) || {};
    const months = buildMonthOptions();
    if (!CAL_MONTH || !months.includes(CAL_MONTH)) {
      CAL_MONTH = months[0] || new Date().toISOString().slice(0, 7);
    }
    if (!CAL_SELECTED_DATE || !CAL_SELECTED_DATE.startsWith(CAL_MONTH)) {
      const mDates = Object.keys(actsByDate).filter(d => d.startsWith(CAL_MONTH)).sort();
      const hDates = Object.keys(healthByDate).filter(d => d.startsWith(CAL_MONTH)).sort();
      CAL_SELECTED_DATE = mDates.length ? mDates[mDates.length - 1]
        : (hDates.length ? hDates[hDates.length - 1] : `${CAL_MONTH}-01`);
    }
    saveCalendarState();

    const [yr, mo] = CAL_MONTH.split("-").map(Number);
    const firstDay = new Date(yr, mo - 1, 1);
    const daysInMonth = new Date(yr, mo, 0).getDate();
    const startOffset = (firstDay.getDay() + 6) % 7;
    const todayIso = new Date().toISOString().slice(0, 10);

    let mActs = 0, mSec = 0, mKm = 0, mElev = 0, mStravaCal = 0, mEpocSum = 0, mEpocDays = 0;
    const mSleep = [], mHrv = [], mRhr = [], mSteps = [], mCalTot = [], mCalAct = [], mCalRest = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dIso = `${CAL_MONTH}-${String(d).padStart(2, "0")}`;
      (actsByDate[dIso] || []).forEach(a => {
        mActs += 1;
        mSec += Number(a.moving_seconds || 0);
        mKm += Number(a.distance_km || 0);
        mElev += Number(a.elevation_gain_m || 0);
        if (a.calories) mStravaCal += Number(a.calories);
      });
      const h = healthByDate[dIso];
      if (h) {
        if (h.sl_h !== undefined) mSleep.push(h.sl_h);
        if (h.hrv !== undefined) mHrv.push(h.hrv);
        if (h.rhr !== undefined) mRhr.push(h.rhr);
        if (h.steps !== undefined) mSteps.push(h.steps);
        if (h.cal_tot !== undefined) mCalTot.push(h.cal_tot);
        if (h.cal_act !== undefined) mCalAct.push(h.cal_act);
        if (h.cal_rest !== undefined) mCalRest.push(h.cal_rest);
        if (h.epoc !== undefined) { mEpocSum += Number(h.epoc); mEpocDays += 1; }
      }
    }
    const avg = arr => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length) : null;
    const mSleepAvg = avg(mSleep), mHrvAvg = avg(mHrv), mRhrAvg = avg(mRhr), mStepsAvg = avg(mSteps);
    const mCalTotAvg = avg(mCalTot), mCalActAvg = avg(mCalAct), mCalRestAvg = avg(mCalRest);

    const monthOpts = months.map(ym => `<option value="${ym}" ${ym === CAL_MONTH ? "selected" : ""}>${ym.replace("-", " 年 ")} 月</option>`).join("");
    const curIdx = months.indexOf(CAL_MONTH);

    const dowHeaders = ["一", "二", "三", "四", "五", "六", "日"].map(w => `<div class="cal-dow">週${w}</div>`).join("");
    let cellsHtml = "";
    for (let i = 0; i < startOffset; i++) cellsHtml += `<div class="cal-cell empty"></div>`;
    for (let d = 1; d <= daysInMonth; d++) {
      const dIso = `${CAL_MONTH}-${String(d).padStart(2, "0")}`;
      const list = actsByDate[dIso] || [];
      const h = healthByDate[dIso] || null;
      const isSel = dIso === CAL_SELECTED_DATE;
      const isToday = dIso === todayIso;

      const pills = list.slice(0, 2).map(a =>
        `<div class="cal-w-pill" style="background:${sportColor(a.type)}" title="${esc(a.name)}">${a.distance_km > 0 ? `${a.distance_km}k` : esc(a.type)}</div>`
      ).join("") + (list.length > 2 ? `<div class="cal-w-pill" style="background:#475569">+${list.length - 2}</div>` : "");

      const hBadges = h ? [
        h.sl_h !== undefined ? `<span style="color:#6366f1">${h.sl_h.toFixed(1)}h</span>` : "",
        h.hrv !== undefined ? `<span style="color:#10b981">${h.hrv}ms</span>` : "",
        h.rhr !== undefined && h.hrv === undefined ? `<span style="color:#f43f5e">${h.rhr}♥</span>` : "",
        h.epoc !== undefined ? `<span style="color:var(--garmin)" title="Garmin 運動負荷 EPOC：${h.epoc}">${Math.round(h.epoc)}EP</span>` : "",
        h.cal_tot !== undefined ? `<span style="color:var(--amber)" title="Garmin 每日熱量：靜態 ${h.cal_rest ?? "—"} / 動態 ${h.cal_act ?? "—"} / 總 ${h.cal_tot} kcal">${h.cal_tot}卡</span>` : "",
      ].filter(Boolean).join(" ") : "";

      const dots = [
        ...list.slice(0, 3).map(a => `<span class="cal-dot" style="background:${sportColor(a.type)}"></span>`),
        h && h.epoc !== undefined ? `<span class="cal-dot" style="background:#f59e0b"></span>` : "",
        h && h.sl_h !== undefined ? `<span class="cal-dot" style="background:#818cf8"></span>` : "",
        h && h.hrv !== undefined ? `<span class="cal-dot" style="background:#10b981"></span>` : "",
      ].join("");

      cellsHtml += `
        <div class="cal-cell ${isSel ? "selected" : ""} ${isToday ? "today" : ""}" data-date="${dIso}">
          <div class="cal-day-head"><span class="cal-day-num">${d}</span></div>
          ${pills}
          <div class="cal-h-row">${hBadges}</div>
          <div class="cal-dots">${dots}</div>
        </div>`;
    }

    function buildDetailHtml(dIso) {
      const selActs = actsByDate[dIso] || [];
      const selHealth = healthByDate[dIso] || null;
      const selObj = new Date(dIso + "T00:00:00");
      const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
      const selTitle = `${dIso}（週${weekdays[selObj.getDay()]}）`;
      const isToday = dIso === todayIso;

      const selActsHtml = selActs.length
        ? selActs.map(a => `
            <div class="cal-act-item">
              <div class="act-card-top">
                <span class="badge badge-strava">${esc(a.type)}</span>
                <span style="font-size:0.76rem;color:var(--muted)">${esc((a.start_date_local || "").slice(11, 16))}</span>
              </div>
              <div class="act-card-name">${actLink(a)}${fitLink(a)}</div>
              <div class="act-card-metrics">
                <div>距離<strong>${a.distance_km} km</strong></div>
                <div>時間<strong>${esc(a.moving_time)}</strong></div>
                <div>爬升<strong>${a.elevation_gain_m} m</strong></div>
                <div>均心<strong>${a.avg_hr ? Math.round(a.avg_hr) + " bpm" : "—"}</strong></div>
                <div>均功<strong>${a.avg_watts ? Math.round(a.avg_watts) + " W" : "—"}</strong></div>
                <div>均速<strong>${a.avg_speed_kmh ? a.avg_speed_kmh + " km/h" : "—"}</strong></div>
                <div>卡路里<strong>${a.calories !== null && a.calories !== undefined ? `${Number(a.calories).toLocaleString()} kcal` : (a.kilojoules ? `${Math.round(a.kilojoules).toLocaleString()} kJ` : "—")}</strong></div>
              </div>
            </div>`).join("")
        : `<div class="empty-note" style="padding:8px 0">當日無 Strava 運動紀錄（休息日）</div>`;

      const selHealthHtml = selHealth ? `
        <div class="health-chips">
          <div class="health-chip">睡眠時長<strong>${selHealth.sl_h !== undefined ? `${selHealth.sl_h} hr` : "—"}</strong></div>
          <div class="health-chip">睡眠分數<strong>${selHealth.sl_sc !== undefined ? `${selHealth.sl_sc} 分` : "—"}</strong></div>
          <div class="health-chip">夜間 HRV<strong>${selHealth.hrv !== undefined ? `${selHealth.hrv} ms` : "—"}</strong></div>
          <div class="health-chip">Body Battery<strong>${selHealth.bb_h !== undefined ? `${selHealth.bb_l}–${selHealth.bb_h}` : "—"}</strong></div>
          <div class="health-chip">靜止心率<strong>${selHealth.rhr !== undefined ? `${selHealth.rhr} bpm` : "—"}</strong></div>
          <div class="health-chip">平均壓力<strong>${selHealth.st !== undefined ? selHealth.st : "—"}</strong></div>
          <div class="health-chip">步數<strong>${selHealth.steps !== undefined ? selHealth.steps.toLocaleString() : "—"}</strong></div>
          <div class="health-chip">飲水<strong>${selHealth.hyd !== undefined ? `${selHealth.hyd} ml` : "—"}</strong></div>
          <div class="health-chip">靜態卡路里<strong>${selHealth.cal_rest !== undefined ? `${selHealth.cal_rest.toLocaleString()} kcal` : "—"}</strong></div>
          <div class="health-chip">動態卡路里<strong>${selHealth.cal_act !== undefined ? `${selHealth.cal_act.toLocaleString()} kcal` : "—"}</strong></div>
          <div class="health-chip">總卡路里<strong>${selHealth.cal_tot !== undefined ? `${selHealth.cal_tot.toLocaleString()} kcal` : "—"}</strong></div>
          <div class="health-chip">EPOC 負荷<strong>${selHealth.epoc !== undefined ? selHealth.epoc : "—"}</strong></div>
          <div class="health-chip">有氧／無氧效益<strong>${selHealth.aero_te !== undefined ? `${selHealth.aero_te} / ${selHealth.anaero_te ?? "—"}${selHealth.te_lbl ? `（${esc(fmtTeLabel(selHealth.te_lbl))}）` : ""}` : "—"}</strong></div>
          <div class="health-chip">體重 / VO2<strong>${selHealth.wt !== undefined ? `${selHealth.wt} kg` : "—"} / ${selHealth.vo2 !== undefined ? selHealth.vo2 : "—"}</strong></div>
        </div>` : `<div class="empty-note" style="padding:8px 0">當日無 Garmin 健康紀錄</div>`;

      return `
        <div class="card">
          <div class="cal-side-head">
            <div>
              <div class="cal-side-title">${esc(selTitle)}</div>
              <div class="cal-side-sub">${selActs.length ? `${selActs.length} 筆 Strava 運動紀錄` : "本日無運動紀錄"}</div>
            </div>
            <span class="badge ${isToday ? "badge-today" : ""}">${isToday ? "今日" : "已選取"}</span>
          </div>
          ${selActsHtml}
        </div>
        <div class="card">
          <div class="cal-side-head" style="margin-bottom:10px">
            <div>
              <div class="cal-side-title" style="font-size:0.98rem">Garmin 健康與恢復</div>
              <div class="cal-side-sub">睡眠 · HRV · 熱量 · EPOC 負荷</div>
            </div>
          </div>
          ${selHealthHtml}
        </div>`;
    }

    const { enterStyle, enterCls, fadeCls, outHtml } = buildStageAnimMeta(anim, "cal-grid cal-grid-out");

    el.innerHTML = `
      <div class="cal-layout">
        <div class="card">
          <div class="cal-toolbar">
            <div class="cal-month-group">
              <select class="cal-month-sel" id="cal-month-sel" aria-label="切換月份">${monthOpts}</select>
              <div class="cal-month-meta">
                <span><strong style="color:var(--strava)">${mActs} 次</strong> · ${(mSec / 3600).toFixed(1)} 小時 · ${mKm.toFixed(1)} km · 爬升 ${Math.round(mElev).toLocaleString()} m</span>
                ${mStravaCal > 0 ? `<span>活動消耗 ${Math.round(mStravaCal).toLocaleString()} kcal</span>` : ""}
              </div>
            </div>
            <div class="cal-nav">
              <button class="cal-nav-pill" id="cal-latest" type="button">最新</button>
              <button class="cal-nav-circle" id="cal-prev" type="button" ${curIdx >= months.length - 1 ? "disabled" : ""} aria-label="上個月">${ico("chevron-left")}</button>
              <button class="cal-nav-circle" id="cal-next" type="button" ${curIdx <= 0 ? "disabled" : ""} aria-label="下個月">${ico("chevron-right")}</button>
            </div>
          </div>

          <div class="cal-stage" id="cal-stage">
            ${outHtml}
            <div class="cal-grid${enterCls}" id="cal-grid-active" style="${enterStyle}">${dowHeaders}${cellsHtml}</div>
            <div class="cal-swipe-badge" id="cal-swipe-badge"></div>
          </div>

          <div class="cal-summary${fadeCls}">
            <span><strong style="color:var(--garmin)">Garmin 月均</strong>：睡眠 ${mSleepAvg !== null ? mSleepAvg.toFixed(1) + " hr" : "—"} ｜ HRV ${mHrvAvg !== null ? Math.round(mHrvAvg) + " ms" : "—"} ｜ 靜止心率 ${mRhrAvg !== null ? Math.round(mRhrAvg) + " bpm" : "—"} ｜ 步數 ${mStepsAvg !== null ? Math.round(mStepsAvg).toLocaleString() : "—"} ｜ 卡路里 ${mCalTotAvg !== null ? `總 ${Math.round(mCalTotAvg).toLocaleString()}（靜 ${mCalRestAvg !== null ? Math.round(mCalRestAvg).toLocaleString() : "—"} / 動 ${mCalActAvg !== null ? Math.round(mCalActAvg).toLocaleString() : "—"}）` : "—"}${mEpocDays > 0 ? ` ｜ 月總 EPOC ${Math.round(mEpocSum).toLocaleString()}` : ""}</span>
          </div>
        </div>

        <div class="cal-side-col${fadeCls}" id="cal-detail">${buildDetailHtml(CAL_SELECTED_DATE)}</div>
      </div>
    `;

    const calStage = el.querySelector("#cal-stage");
    const calGrid = el.querySelector("#cal-grid-active");
    const swipeBadge = el.querySelector("#cal-swipe-badge");
    finishStageTransition(calStage, calGrid, anim, ".cal-grid-out");

    const selectDateInPlace = dIso => {
      if (!dIso || dIso === CAL_SELECTED_DATE) return;
      CAL_SELECTED_DATE = dIso;
      saveCalendarState();
      el.querySelectorAll(".cal-cell[data-date]").forEach(c => {
        c.classList.toggle("selected", c.dataset.date === dIso);
      });
      const detailEl = el.querySelector("#cal-detail");
      if (detailEl) detailEl.innerHTML = buildDetailHtml(dIso);
    };

    const goMonth = (deltaIdx, dragMeta) => {
      const next = curIdx + deltaIdx;
      if (next >= 0 && next < months.length) {
        const dir = deltaIdx > 0 ? "prev" : "next";
        const prevHtml = calGrid ? calGrid.innerHTML : "";
        const prevHeight = calGrid ? (calGrid.offsetHeight || 0) : 0;
        CAL_MONTH = months[next];
        renderCalendarPage({
          dir,
          fromOffset: dragMeta ? dragMeta.offset : 0,
          fromOpacity: dragMeta ? dragMeta.opacity : 0.92,
          prevHtml,
          prevHeight,
        });
        return true;
      }
      return false;
    };

    el.querySelector("#cal-prev")?.addEventListener("click", () => goMonth(1));
    el.querySelector("#cal-next")?.addEventListener("click", () => goMonth(-1));
    el.querySelector("#cal-latest")?.addEventListener("click", () => {
      if (CAL_MONTH === months[0]) return;
      const prevHtml = calGrid ? calGrid.innerHTML : "";
      const prevHeight = calGrid ? (calGrid.offsetHeight || 0) : 0;
      CAL_MONTH = months[0];
      CAL_SELECTED_DATE = null;
      renderCalendarPage({ dir: "next", fromOffset: 0, fromOpacity: 0.92, prevHtml, prevHeight });
    });
    el.querySelector("#cal-month-sel")?.addEventListener("change", e => {
      const nextYm = e.target.value;
      const nextIdx = months.indexOf(nextYm);
      const dir = nextIdx > curIdx ? "prev" : "next";
      const prevHtml = calGrid ? calGrid.innerHTML : "";
      const prevHeight = calGrid ? (calGrid.offsetHeight || 0) : 0;
      CAL_MONTH = nextYm;
      renderCalendarPage({ dir, fromOffset: 0, fromOpacity: 0.92, prevHtml, prevHeight });
    });

    let suppressNextClick = false;
    el.querySelectorAll(".cal-cell[data-date]").forEach(cell => {
      cell.addEventListener("click", () => {
        if (suppressNextClick) { suppressNextClick = false; return; }
        selectDateInPlace(cell.dataset.date);
      });
    });

    bindHorizontalSwipe({
      paneEl: calGrid,
      badgeEl: swipeBadge,
      canPrev: () => curIdx < months.length - 1,
      canNext: () => curIdx > 0,
      prevLabel: () => `◀ ${months[curIdx + 1].replace("-", " 年 ")} 月`,
      nextLabel: () => `${months[curIdx - 1].replace("-", " 年 ")} 月 ▶`,
      edgePrevLabel: "已是最早月份",
      edgeNextLabel: "已是最新月份",
      onPrev: snapMeta => goMonth(1, snapMeta),
      onNext: snapMeta => goMonth(-1, snapMeta),
      onSuppressClick: () => {
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 60);
      },
    });
  }

  /* ---------------- Page 2: Sport (with Level-2 Sub-Tabs) ---------------- */
  const _NOW = new Date();
  const CUR_YEAR = String(_NOW.getFullYear());
  const CUR_MONTH = String(_NOW.getMonth() + 1).padStart(2, "0");
  const _ssY = ssGet("gs_hist_year");
  const _ssM = ssGet("gs_hist_month");
  const _ssQ = ssGet("gs_hist_q");
  const _ssP = ssGet("gs_hist_page");
  let HIST_YEAR = _ssY !== null ? _ssY : CUR_YEAR;
  let HIST_MONTH = _ssM !== null ? _ssM : CUR_MONTH;
  let HIST_QUERY = _ssQ !== null ? _ssQ : "";
  let HIST_PAGE = _ssP ? Math.max(1, Number(_ssP) || 1) : 1;
  const HIST_PAGE_SIZE = 10;

  function saveHistoryState() {
    ssSet("gs_hist_year", HIST_YEAR);
    ssSet("gs_hist_month", HIST_MONTH);
    ssSet("gs_hist_q", HIST_QUERY);
    ssSet("gs_hist_page", HIST_PAGE);
  }

  function getAllStravaActivities() {
    const byDate = (DATA.strava && DATA.strava.calendar_by_date) || {};
    const list = Object.values(byDate).flat();
    if (!list.length) return (DATA.strava && DATA.strava.recent_10) || [];
    list.sort((a, b) => (b.start_date_local || b.date || "").localeCompare(a.start_date_local || a.date || ""));
    return list;
  }

  function buildPageTokens(cur, total) {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const keep = new Set([1, 2, total - 1, total, cur - 1, cur, cur + 1].filter(p => p >= 1 && p <= total));
    const sorted = [...keep].sort((a, b) => a - b);
    const tokens = [];
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i] - sorted[i - 1] > 1) tokens.push("...");
      tokens.push(sorted[i]);
    }
    return tokens;
  }

  function renderHistoryList(anim) {
    const sumEl = document.getElementById("hist-summary");
    const listEl = document.getElementById("hist-list");
    if (!sumEl || !listEl) return;

    const all = getAllStravaActivities();
    const q = HIST_QUERY.trim().toLowerCase();
    const filtered = all.filter(a => {
      const d = a.date || "";
      if (HIST_YEAR && !d.startsWith(HIST_YEAR)) return false;
      if (HIST_MONTH && d.slice(5, 7) !== HIST_MONTH) return false;
      if (q) {
        const hay = `${a.name || ""} ${a.type || ""} ${d}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalPages = Math.max(1, Math.ceil(filtered.length / HIST_PAGE_SIZE));
    if (HIST_PAGE > totalPages) HIST_PAGE = totalPages;
    if (HIST_PAGE < 1) HIST_PAGE = 1;
    const startIdx = (HIST_PAGE - 1) * HIST_PAGE_SIZE;
    const shown = filtered.slice(startIdx, startIdx + HIST_PAGE_SIZE);

    const totSec = filtered.reduce((acc, a) => acc + Number(a.moving_seconds || 0), 0);
    const totKm = filtered.reduce((acc, a) => acc + Number(a.distance_km || 0), 0);
    const totElev = filtered.reduce((acc, a) => acc + Number(a.elevation_gain_m || 0), 0);

    sumEl.innerHTML = `符合 <strong>${filtered.length}</strong> / ${all.length} 筆 ｜ ${(totSec / 3600).toFixed(1)} 小時 ｜ ${totKm.toFixed(1)} km ｜ 爬升 ${Math.round(totElev).toLocaleString()} m`;

    if (!shown.length) {
      listEl.innerHTML = `<div class="empty-note">查無符合條件的 Strava 活動。</div>`;
      return;
    }

    const desktopRows = shown.map(a => `
      <tr>
        <td>${esc(a.date)}</td>
        <td><span class="badge badge-strava">${esc(a.type)}</span></td>
        <td>${actLink(a)}${fitLink(a)}</td>
        <td class="num">${a.distance_km} km</td>
        <td class="num">${esc(a.moving_time)}</td>
        <td class="num">${a.elevation_gain_m} m</td>
        <td class="num">${a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : "—"}</td>
        <td class="num">${a.avg_watts ? `${Math.round(a.avg_watts)} W` : "—"}</td>
      </tr>`).join("");

    const mobileCards = shown.map(a => `
      <div class="act-card">
        <div class="act-card-top">
          <span class="badge badge-strava">${esc(a.type)}</span>
          <span style="font-size:0.78rem;color:var(--muted)">${esc(a.date)}</span>
        </div>
        <div class="act-card-name">${actLink(a)}${fitLink(a)}</div>
        <div class="act-card-metrics">
          <div>距離<strong>${a.distance_km} km</strong></div>
          <div>時間<strong>${esc(a.moving_time)}</strong></div>
          <div>爬升<strong>${a.elevation_gain_m} m</strong></div>
          <div>均心<strong>${a.avg_hr ? Math.round(a.avg_hr) + " bpm" : "—"}</strong></div>
          <div>均功<strong>${a.avg_watts ? Math.round(a.avg_watts) + " W" : "—"}</strong></div>
          <div>負荷<strong>${a.suffer_score ? Math.round(a.suffer_score) : "—"}</strong></div>
        </div>
      </div>`).join("");

    const paneInnerHtml = `
      <div class="desktop-table table-wrap">
        <table>
          <thead><tr><th>日期</th><th>種類</th><th>名稱</th><th class="num">距離</th><th class="num">移動時間</th><th class="num">爬升</th><th class="num">均心</th><th class="num">均功</th></tr></thead>
          <tbody>${desktopRows}</tbody>
        </table>
      </div>
      <div class="mobile-list">${mobileCards}</div>
    `;

    if (totalPages <= 1) {
      listEl.innerHTML = paneInnerHtml;
      return;
    }

    const tokens = buildPageTokens(HIST_PAGE, totalPages);
    const btnHtml = tokens.map(t =>
      t === "..."
        ? `<span class="page-ellipsis">……</span>`
        : `<button class="page-btn ${t === HIST_PAGE ? "active" : ""}" data-page="${t}">${t}</button>`
    ).join("");
    const pagerHtml = `
      <div class="pager" role="navigation" aria-label="活動分頁">
        <button class="page-btn" data-page="${HIST_PAGE - 1}" ${HIST_PAGE <= 1 ? "disabled" : ""} aria-label="上一頁">${ico("chevron-left", "ico ico-sm")}</button>
        ${btnHtml}
        <button class="page-btn" data-page="${HIST_PAGE + 1}" ${HIST_PAGE >= totalPages ? "disabled" : ""} aria-label="下一頁">${ico("chevron-right", "ico ico-sm")}</button>
      </div>
      <div class="hist-swipe-hint">左右滑動／拖曳可切換分頁（第 ${HIST_PAGE} / ${totalPages} 頁）</div>`;

    const { enterStyle, enterCls, outHtml } = buildStageAnimMeta(anim, "hist-pane hist-pane-out");
    listEl.innerHTML = `
      <div class="hist-stage" id="hist-stage">
        ${outHtml}
        <div class="hist-pane${enterCls}" id="hist-pane-active" style="${enterStyle}">${paneInnerHtml}</div>
        <div class="cal-swipe-badge" id="hist-swipe-badge"></div>
      </div>
      ${pagerHtml}
    `;

    const histStage = listEl.querySelector("#hist-stage");
    const histPane = listEl.querySelector("#hist-pane-active");
    const histBadge = listEl.querySelector("#hist-swipe-badge");
    finishStageTransition(histStage, histPane, anim, ".hist-pane-out");

    const goHistPage = (targetPage, dragMeta) => {
      if (targetPage < 1 || targetPage > totalPages || targetPage === HIST_PAGE) return false;
      const dir = targetPage < HIST_PAGE ? "prev" : "next";
      const prevHtml = histPane ? histPane.innerHTML : "";
      const prevHeight = histPane ? (histPane.offsetHeight || 0) : 0;
      HIST_PAGE = targetPage;
      saveHistoryState();
      renderHistoryList({
        dir,
        fromOffset: dragMeta ? dragMeta.offset : 0,
        fromOpacity: dragMeta ? dragMeta.opacity : 0.92,
        prevHtml,
        prevHeight,
      });
      return true;
    };

    listEl.querySelectorAll(".page-btn[data-page]").forEach(btn => {
      btn.addEventListener("click", () => goHistPage(Number(btn.dataset.page)));
    });

    let suppressHistClick = false;
    histPane?.addEventListener("click", e => {
      if (suppressHistClick) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation?.();
        suppressHistClick = false;
      }
    }, true);

    bindHorizontalSwipe({
      paneEl: histPane,
      badgeEl: histBadge,
      canPrev: () => HIST_PAGE > 1,
      canNext: () => HIST_PAGE < totalPages,
      prevLabel: () => `◀ 第 ${HIST_PAGE - 1} 頁`,
      nextLabel: () => `第 ${HIST_PAGE + 1} 頁 ▶`,
      edgePrevLabel: "已是第 1 頁",
      edgeNextLabel: "已是最後一頁",
      onPrev: snapMeta => goHistPage(HIST_PAGE - 1, snapMeta),
      onNext: snapMeta => goHistPage(HIST_PAGE + 1, snapMeta),
      shouldIgnoreTarget: target => {
        const tw = target?.closest?.(".table-wrap");
        return Boolean(tw && tw.scrollWidth > tw.clientWidth + 2);
      },
      onSuppressClick: () => {
        suppressHistClick = true;
        setTimeout(() => { suppressHistClick = false; }, 60);
      },
    });
  }

  const STARRED_GROUP_COLORS = ["#fc5200", "#0ea5e9", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#14b8a6", "#64748b"];
  const STARRED_PREFS_LS_KEY = "gs_starred_prefs_v1";

  function fmtDurSec(sec) {
    if (sec === null || sec === undefined || Number.isNaN(Number(sec))) return "";
    const total = Math.max(0, Math.round(Number(sec)));
    if (total <= 0) return "";
    const h = Math.floor(total / 3600);
    const rem = total % 3600;
    const m = Math.floor(rem / 60);
    const s = rem % 60;
    const pad = n => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function parseTargetSeconds(raw) {
    const str = String(raw || "").trim();
    if (!str) return null;
    if (/^\d+$/.test(str)) {
      const n = Number(str);
      return n > 0 ? n : null;
    }
    const parts = str.split(":").map(x => x.trim());
    if (parts.some(p => !/^\d+$/.test(p))) return null;
    if (parts.length === 2) {
      const m = Number(parts[0]), s = Number(parts[1]);
      if (s >= 60) return null;
      const tot = m * 60 + s;
      return tot > 0 ? tot : null;
    }
    if (parts.length === 3) {
      const h = Number(parts[0]), m = Number(parts[1]), s = Number(parts[2]);
      if (m >= 60 || s >= 60) return null;
      const tot = h * 3600 + m * 60 + s;
      return tot > 0 ? tot : null;
    }
    return null;
  }

  function normalizeStarredPrefs(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const rawGroups = Array.isArray(src.groups) ? src.groups : [];
    const seen = new Set();
    const groups = [];
    rawGroups.forEach((g, idx) => {
      if (!g || typeof g !== "object") return;
      const name = String(g.name || "").trim().slice(0, 40);
      if (!name) return;
      let gid = String(g.id || "").trim();
      if (!gid || seen.has(gid)) {
        gid = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      }
      seen.add(gid);
      const color = /^#[0-9a-fA-F]{6}$/.test(String(g.color || "").trim())
        ? String(g.color).trim().toLowerCase()
        : STARRED_GROUP_COLORS[0];
      const ord = Number.isFinite(Number(g.order)) ? Number(g.order) : idx;
      groups.push({ id: gid, name, color, order: ord });
    });
    groups.sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, "zh-Hant"));
    groups.forEach((g, i) => { g.order = i; });

    const validGids = new Set(groups.map(g => g.id));
    const rawSegs = src.segments && typeof src.segments === "object" ? src.segments : {};
    const segments = {};
    Object.entries(rawSegs).forEach(([rawSid, val]) => {
      const sid = String(rawSid || "").trim();
      if (!sid || !val || typeof val !== "object") return;
      const cleaned = {};
      const cname = String(val.custom_name || "").trim().slice(0, 80);
      if (cname) cleaned.custom_name = cname;
      const gid = String(val.group_id || "").trim();
      if (gid && validGids.has(gid)) cleaned.group_id = gid;
      if (val.pinned) cleaned.pinned = true;
      if (val.hidden) cleaned.hidden = true;
      if (val.target_seconds !== null && val.target_seconds !== undefined && val.target_seconds !== "") {
        const ts = Math.round(Number(val.target_seconds));
        if (Number.isFinite(ts) && ts > 0) cleaned.target_seconds = ts;
      }
      const note = String(val.note || "").trim().slice(0, 160);
      if (note) cleaned.note = note;
      if (Object.keys(cleaned).length) segments[sid] = cleaned;
    });
    return { version: 1, groups, segments };
  }

  function getStarredPrefs() {
    const serverPrefs = DATA.strava && DATA.strava.starred_prefs;
    if (location && location.protocol === "file:") {
      try {
        const cached = localStorage.getItem(STARRED_PREFS_LS_KEY);
        if (cached) return normalizeStarredPrefs(JSON.parse(cached));
      } catch (_) {}
    }
    if (serverPrefs) return normalizeStarredPrefs(serverPrefs);
    try {
      const cached = localStorage.getItem(STARRED_PREFS_LS_KEY);
      if (cached) return normalizeStarredPrefs(JSON.parse(cached));
    } catch (_) {}
    return normalizeStarredPrefs({});
  }

  async function persistStarredPrefs(nextPrefs, onStatus) {
    const norm = normalizeStarredPrefs(nextPrefs);
    if (!DATA.strava) DATA.strava = {};
    DATA.strava.starred_prefs = norm;
    try { localStorage.setItem(STARRED_PREFS_LS_KEY, JSON.stringify(norm)); } catch (_) {}
    if (typeof fetch !== "function" || (location && location.protocol === "file:")) {
      if (onStatus) onStatus("已暫存於此瀏覽器（啟動本機伺服器即可跨裝置同步）");
      return norm;
    }
    if (onStatus) onStatus("儲存中...");
    try {
      const resp = await fetch("/api/starred-prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefs: norm }),
      });
      if (resp.ok) {
        const res = await resp.json();
        if (res && res.prefs) DATA.strava.starred_prefs = normalizeStarredPrefs(res.prefs);
        if (onStatus) onStatus("已同步儲存至本機（電腦／手機共用）");
        return DATA.strava.starred_prefs;
      }
    } catch (_) {}
    if (onStatus) onStatus("已暫存於瀏覽器（連線本機伺服器後即可同步）");
    return norm;
  }

  function resolveStarredSegments(rawSegs, prefs) {
    const p = normalizeStarredPrefs(prefs);
    const groupById = Object.fromEntries(p.groups.map(g => [g.id, g]));
    const mapped = (Array.isArray(rawSegs) ? rawSegs : []).map(seg => {
      const orig = seg.original_name || seg.name || `Segment ${seg.id}`;
      const pref = p.segments[seg.id] || {};
      const custom = pref.custom_name || "";
      const grp = pref.group_id && groupById[pref.group_id] ? groupById[pref.group_id] : null;
      const tSec = pref.target_seconds > 0 ? Number(pref.target_seconds) : null;
      return {
        ...seg,
        original_name: orig,
        name: custom || orig,
        display_name: custom || orig,
        has_custom_name: Boolean(custom && custom !== orig),
        group_id: grp ? grp.id : "",
        group: grp,
        pinned: Boolean(pref.pinned),
        hidden: Boolean(pref.hidden),
        target_seconds: tSec,
        target_time: tSec ? fmtDurSec(tSec) : null,
        note: pref.note || "",
      };
    });
    mapped.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const ao = a.group ? a.group.order : 9999;
      const bo = b.group ? b.group.order : 9999;
      if (ao !== bo) return ao - bo;
      if ((b.attempt_count || 0) !== (a.attempt_count || 0)) return (b.attempt_count || 0) - (a.attempt_count || 0);
      if ((b.vam_best || 0) !== (a.vam_best || 0)) return (b.vam_best || 0) - (a.vam_best || 0);
      return (b.distance_km || 0) - (a.distance_km || 0);
    });
    return mapped;
  }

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

  function renderSportPage() {
    const el = document.getElementById("page-sport");
    if (!el) return;
    document.querySelectorAll?.("body > #starred-mgr-panel").forEach(n => n.remove?.());
    const s = DATA.strava;
    const rh = s.ride_highlights;

    const windowsHtml = s.windows.map((w, idx) => `
      <div class="card${idx === 1 ? " card-accent" : ""}">
        <div class="kpi-head">
          <span class="kpi-ico-chip${idx === 1 ? "" : " tint-strava"}">${ico("bike")}</span>
          <div class="kpi-label">近 ${w.days} 天</div>
        </div>
        <div class="kpi-val">${w.hours}<span class="kpi-unit">小時</span></div>
        <div class="kpi-foot">${w.count} 次活動 · ${w.km} km · 爬升 ${w.elevation_m.toLocaleString()} m</div>
        <div class="kpi-foot" style="margin-top:4px;opacity:0.78;font-size:0.72rem">${esc(w.range)}</div>
      </div>`).join("");

    const rideCardsHtml = rh ? `
      <div class="grid-4">
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-strava">${ico("bike")}</span>
            <div class="kpi-label">生涯騎乘總計</div>
          </div>
          <div class="kpi-val">${rh.total_km.toLocaleString()}<span class="kpi-unit">km</span></div>
          <div class="kpi-foot">${rh.total_count} 次 · ${rh.total_hours.toLocaleString()} 小時 · 爬升 ${rh.total_elevation_m.toLocaleString()} m</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-garmin">${ico("calendar")}</span>
            <div class="kpi-label">單次最長距離</div>
          </div>
          <div class="kpi-val" style="color:var(--strava)">${rh.longest_ride.distance_km}<span class="kpi-unit">km</span></div>
          <div class="kpi-foot">${actLink(rh.longest_ride)}${fitLink(rh.longest_ride)}（${esc(rh.longest_ride.date)}，${esc(rh.longest_ride.moving_time)}）</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-amber">▲</span>
            <div class="kpi-label">單次最大爬升</div>
          </div>
          <div class="kpi-val" style="color:var(--amber)">${rh.biggest_climb.elevation_gain_m}<span class="kpi-unit">m</span></div>
          <div class="kpi-foot">${actLink(rh.biggest_climb)}${fitLink(rh.biggest_climb)}（${esc(rh.biggest_climb.date)}，${rh.biggest_climb.distance_km} km）</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-green">⚡</span>
            <div class="kpi-label">100K 最快整場</div>
          </div>
          <div class="kpi-val">${rh.fastest_100k ? esc(rh.fastest_100k.moving_time) : '<span style="color:var(--muted)">尚無資料</span>'}</div>
          <div class="kpi-foot">${rh.fastest_100k ? `${actLink(rh.fastest_100k)}${fitLink(rh.fastest_100k)}（${esc(rh.fastest_100k.date)}，${rh.fastest_100k.distance_km} km / ${rh.fastest_100k.avg_speed_kmh} km/h）` : "尚無符合 95–108 km 區間之騎乘"}</div>
        </div>
      </div>` : `<div class="card empty-note">尚無資料</div>`;

    const pbHtml = s.run_pbs.map(p => `
      <div class="card">
        <div class="kpi-label">${esc(p.label)}（整場成績）</div>
        <div class="kpi-val">${p.best ? esc(p.best.moving_time) : '<span style="color:var(--muted);font-size:1rem">尚無資料</span>'}</div>
        <div class="kpi-foot">${p.best ? `${actLink(p.best, p.best.date)}${fitLink(p.best)} · ${p.best.distance_km} km · ${esc(p.best.avg_pace_per_km || "")}/km` : "未有該距離區間整場跑步紀錄"}</div>
      </div>`).join("");

    const share = s.sport_share_90d;
    const shareTotalHrs = Math.round(share.items.reduce((acc, it) => acc + Number(it.hours || 0), 0) * 10) / 10;
    const shareDonutItems = share.items.map(it => ({
      label: it.type,
      pct: it.pct,
      color: sportColor(it.type),
      tip: `${it.type}：${it.hours} 小時（${it.pct}% ／ ${it.count} 次）`,
    }));

    const allActs = getAllStravaActivities();
    const years = [...new Set([CUR_YEAR, ...allActs.map(a => (a.date || "").slice(0, 4)).filter(Boolean)])].sort().reverse();
    const yearOpts = `<option value="">全部年份</option>` + years.map(y => `<option value="${y}" ${HIST_YEAR === y ? "selected" : ""}>${y} 年</option>`).join("");
    const monthOpts = `<option value="">全部月份</option>` + Array.from({ length: 12 }, (_, i) => {
      const mm = String(i + 1).padStart(2, "0");
      return `<option value="${mm}" ${HIST_MONTH === mm ? "selected" : ""}>${mm} 月</option>`;
    }).join("");

    const rawStarredSegs = Array.isArray(s.starred_segments) ? s.starred_segments : [];

    const sportRecRows = s.sport_records.map(r => `
      <tr>
        <td><span class="badge">${esc(r.type)}</span></td>
        <td class="num">${r.count}</td>
        <td class="num">${r.hours} hr</td>
        <td class="num">${r.km.toLocaleString()} km</td>
        <td class="num">${r.elevation_m.toLocaleString()} m</td>
        <td class="num">${actLink(r.longest_dist, `${r.longest_dist.distance_km} km`)}${fitLink(r.longest_dist)}</td>
      </tr>`).join("");

    el.innerHTML = `
      <div id="sub-sp-overview" class="subpanel active">
        <div class="section-title">近況運動量<span class="section-sub">已同步 ${s.total_activities} 筆活動（${esc(s.earliest_date)} ~ ${esc(s.latest_date)}）</span></div>
        <div class="grid-3">${windowsHtml}</div>
        <div class="section-title">騎乘里程碑<span class="section-sub">依 Strava 全部騎乘活動計算（含 Ride / VirtualRide）</span></div>
        ${rideCardsHtml}
      </div>

      <div id="sub-sp-trends" class="subpanel">
        <div class="grid-2-asym">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">每週總運動時數（近 12 週）</div>
              <span class="section-sub">單位：小時</span>
            </div>
            ${renderBarChart("chart-weekly", s.weekly_12, {
              valueKey: "hours", labelKey: "label", color: "#0d9488", unit: "小時",
              tipFormatter: d => `${d.week_start} 週：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
            })}
          </div>
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">近 90 天運動種類占比</div>
              <span class="section-sub">${esc(share.range)}</span>
            </div>
            ${renderDonutBreakdown("donut-sport-90d", shareDonutItems, "近 90 天總計", `${shareTotalHrs}h`, `${share.items.reduce((a, b) => a + b.count, 0)} 次活動`)}
          </div>
        </div>
        <div class="${(DATA.garmin && DATA.garmin.epoc_summary) ? "grid-2" : ""}" style="margin-top:16px">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">每月總運動時數（近 12 個月）</div>
              <span class="section-sub">單位：小時</span>
            </div>
            ${renderBarChart("chart-monthly", s.monthly_12, {
              valueKey: "hours", labelKey: "label", color: "#ea580c", unit: "小時",
              tipFormatter: d => `${d.month}：${d.hours} 小時｜${d.km} km（${d.count} 次）`,
            })}
          </div>
          ${(DATA.garmin && DATA.garmin.epoc_summary) ? `
            <div class="card">
              <div class="chart-head-row">
                <div class="kpi-label">Garmin 每週總 EPOC 運動負荷（近 12 週）</div>
                <span class="section-sub">高負荷 ≥600</span>
              </div>
              ${renderBarChart("chart-epoc-12w", DATA.garmin.epoc_weekly_12 || [], {
                valueKey: "epoc", labelKey: "label",
                color: d => (d.epoc || 0) >= 600 ? "#e11d48" : (d.epoc || 0) >= 300 ? "#d97706" : "#0284c7",
                unit: "EPOC",
                tipFormatter: d => `${d.week_start} 週：EPOC ${d.epoc}（${d.count} 筆 Garmin 活動）`,
              })}
            </div>` : ""}
        </div>
      </div>

      <div id="sub-sp-history" class="subpanel">
        <div class="card">
          <div class="section-title" style="margin-top:0;margin-bottom:14px">歷史活動清單<span class="section-sub" id="hist-summary"></span></div>
          <div class="ctl-row" style="margin-top:0;margin-bottom:14px">
            <select class="input-ctl" id="hist-year">${yearOpts}</select>
            <select class="input-ctl" id="hist-month">${monthOpts}</select>
            <input class="input-ctl" type="search" id="hist-q" value="${esc(HIST_QUERY)}" placeholder="搜尋活動名稱或種類（如 烏來、Ride）..." style="flex:1;min-width:180px;border-radius:999px;padding-left:14px" />
            <button class="btn btn-sm" id="hist-cur-month">本月</button>
            <button class="btn btn-sm" id="hist-reset">全部</button>
          </div>
          <div id="hist-list"></div>
        </div>
      </div>

      <div id="sub-sp-records" class="subpanel">
        <div class="grid-2">
          <div class="card table-wrap">
            <div class="section-title" style="margin-top:0">各運動項目累計<span class="section-sub">Strava 全部歷史</span></div>
            <table>
              <thead><tr><th>種類</th><th class="num">次數</th><th class="num">總時數</th><th class="num">總距離</th><th class="num">總爬升</th><th class="num">單次最長</th></tr></thead>
              <tbody>${sportRecRows}</tbody>
            </table>
          </div>
          <div>
            <div class="grid-kpi">${pbHtml}</div>
          </div>
        </div>
      </div>

      <div id="sub-sp-starred" class="subpanel">
        ${rawStarredSegs.length ? `
          <div class="grid-3" id="starred-kpis"></div>
          <div class="grp-pills-bar" id="starred-group-pills"></div>

          <div class="card" style="margin-top:14px">
            <div class="ctl-row" style="margin-top:0;margin-bottom:14px;justify-content:space-between">
              <select class="input-ctl" id="starred-select" style="flex:1;min-width:200px"></select>
              <div class="seg-metric-tabs" id="starred-metric-tabs">
                <button type="button" class="btn btn-sm seg-metric-btn" data-metric="vam">VAM (m/h)</button>
                <button type="button" class="btn btn-sm seg-metric-btn" data-metric="speed">均速 (km/h)</button>
                <button type="button" class="btn btn-sm seg-metric-btn" data-metric="min">耗時 (分)</button>
              </div>
            </div>
            <div id="starred-quick-edit" style="display:none"></div>
            <div id="starred-detail-box"></div>
          </div>

          <div class="section-title">全部星號路段總覽<span class="section-sub">桌面點擊列查看上方趨勢；手機點擊卡片展開細項</span></div>
          <div class="card" id="starred-overview"></div>
          <div id="starred-mgr-panel" class="mgr-modal-backdrop" style="display:none" role="dialog" aria-modal="true" aria-label="星號路段管理系統"></div>
        ` : `<div class="card empty-note">尚未同步 Strava 星號路段資料；請在「資料完整度」分頁點擊「同步」抓取 /segments/starred。</div>`}
      </div>
    `;
    bindChartTips(el);
    bindSubtabs(el, [
      { id: "sp-overview", label: "總覽里程碑" },
      { id: "sp-trends", label: "趨勢圖表" },
      { id: "sp-history", label: "歷史活動清單" },
      { id: "sp-records", label: "運動統計與最佳" },
      { id: "sp-starred", label: "星號路段" },
    ]);
    renderHistoryList();

    if (rawStarredSegs.length) {
      let curPrefs = getStarredPrefs();
      let curGroupFilter = ssGet("gs_starred_group") || "__all__";
      let showHidden = ssGet("gs_starred_show_hidden") === "1";
      let curStarredId = ssGet("gs_starred_id");
      let curMetric = ssGet("gs_starred_metric") || "";
      let mgrOpen = false;
      let mgrTab = "segments";
      let mgrGroupFilter = "__all__";
      let mgrSearch = "";
      let mgrNewColor = STARRED_GROUP_COLORS[0];
      let mgrSelectedIds = new Set();
      let mgrExpandedTargets = new Set();
      let quickEditOpen = false;
      let activeSegMap = null;
      let activeMapCleanup = null;
      let activeDetailSeq = 0;
      let mgrStatusText = "";
      let resetAllConfirm = false;

      const ATT_SORT_COLS = [
        { key: "date", label: "日期", num: false, def: "desc", get: a => a.start_date_local || a.date || "" },
        { key: "elapsed", label: "完賽時間", num: true, def: "asc", get: a => a.elapsed_seconds },
        { key: "vam", label: "VAM", num: true, def: "desc", get: a => a.vam },
        { key: "speed", label: "均速", num: true, def: "desc", get: a => a.avg_speed_kmh },
        { key: "hr", label: "均心", num: true, def: "desc", get: a => a.avg_hr },
        { key: "watts", label: "均功", num: true, def: "desc", get: a => a.avg_watts },
      ];
      let curAttSortKey = ssGet("gs_starred_sort_key");
      if (!ATT_SORT_COLS.some(c => c.key === curAttSortKey)) curAttSortKey = "date";
      let curAttSortDir = ssGet("gs_starred_sort_dir");
      if (curAttSortDir !== "asc" && curAttSortDir !== "desc") {
        curAttSortDir = ATT_SORT_COLS.find(c => c.key === curAttSortKey).def;
      }
      const sortAttempts = (list, key, dir) => {
        const spec = ATT_SORT_COLS.find(c => c.key === key) || ATT_SORT_COLS[0];
        const sign = dir === "asc" ? 1 : -1;
        return [...list].sort((a, b) => {
          const va = spec.get(a);
          const vb = spec.get(b);
          const na = va === null || va === undefined || va === "";
          const nb = vb === null || vb === undefined || vb === "";
          if (na && nb) return 0;
          if (na) return 1;
          if (nb) return -1;
          const cmp = (typeof va === "number" && typeof vb === "number")
            ? (va - vb)
            : String(va).localeCompare(String(vb), "zh-Hant", { numeric: true });
          if (cmp !== 0) return cmp * sign;
          return String(b.start_date_local || b.date || "").localeCompare(String(a.start_date_local || a.date || ""));
        });
      };

      const kpiBox = el.querySelector("#starred-kpis");
      const pillsBox = el.querySelector("#starred-group-pills");
      const selEl = el.querySelector("#starred-select");
      const quickEditBox = el.querySelector("#starred-quick-edit");
      const mgrPanel = el.querySelector("#starred-mgr-panel");
      if (mgrPanel && document.body && document.body.appendChild && mgrPanel.parentElement !== document.body) {
        document.body.appendChild(mgrPanel);
      }
      const detailBox = el.querySelector("#starred-detail-box");
      const overviewBox = el.querySelector("#starred-overview");
      const metricBtns = [...el.querySelectorAll(".seg-metric-btn")];

      const hasSegTotalGain = seg =>
        seg.total_elevation_gain !== null && seg.total_elevation_gain !== undefined && Number(seg.total_elevation_gain) > 0;
      const fmtSegGain = seg =>
        hasSegTotalGain(seg) ? `${seg.total_elevation_gain} m` : (seg.elev_diff > 0 ? `+${seg.elev_diff} m` : "—");
      const fmtSegRankBadge = a => {
        if (a.kom_rank && a.kom_rank <= 10) {
          return `<span class="badge badge-amber" style="cursor:help" title="Strava 路段總排名 Top ${a.kom_rank}">TOP ${a.kom_rank}</span>`;
        }
        if (a.pr_rank) {
          return `<span class="badge badge-green" style="cursor:help" title="騎乘當下達成的個人 PR ${a.pr_rank} 成就（Strava 歷史快照，之後破紀錄不會回頭改寫舊紀錄）">PR ${a.pr_rank}</span>`;
        }
        return "";
      };
      const fmtGroupBadge = seg => seg.group
        ? `<span class="badge" style="border:1px solid ${esc(seg.group.color)};color:${esc(seg.group.color)}"><span class="grp-dot" style="background:${esc(seg.group.color)};margin-right:4px"></span>${esc(seg.group.name)}</span>`
        : "";

      const getSegState = () => {
        const allSegs = resolveStarredSegments(rawStarredSegs, curPrefs);
        const hiddenCount = allSegs.filter(x => x.hidden).length;
        const basePool = showHidden ? allSegs : allSegs.filter(x => !x.hidden);
        if (curGroupFilter !== "__all__" && curGroupFilter !== "__ungrouped__" && !curPrefs.groups.some(g => g.id === curGroupFilter)) {
          curGroupFilter = "__all__";
          ssSet("gs_starred_group", curGroupFilter);
        }
        const filtered = basePool.filter(x => {
          if (curGroupFilter === "__all__") return true;
          if (curGroupFilter === "__ungrouped__") return !x.group_id;
          return x.group_id === curGroupFilter;
        });
        const visibleSegs = filtered.length ? filtered : basePool;
        if (!curStarredId || !visibleSegs.some(x => x.id === curStarredId)) {
          curStarredId = (visibleSegs[0] || allSegs[0])?.id || "";
          if (curStarredId) ssSet("gs_starred_id", curStarredId);
        }
        return { allSegs, basePool, visibleSegs, hiddenCount };
      };

      let openAttKey = null;
      let openOverviewSid = null;
      const bindMobileAccordion = (container, getOpenKey, setOpenKey) => {
        if (!container) return;
        const syncAcc = () => {
          const cur = getOpenKey();
          container.querySelectorAll(".compact-acc-card").forEach(card => {
            const open = Boolean(cur) && card.dataset.accKey === cur;
            card.classList.toggle("open", open);
            const trig = card.querySelector(".compact-acc-line");
            if (trig) trig.setAttribute("aria-expanded", open ? "true" : "false");
          });
        };
        const toggleCard = card => {
          const key = card.dataset.accKey;
          setOpenKey(getOpenKey() === key ? null : key);
          syncAcc();
        };
        container.querySelectorAll(".compact-acc-card").forEach(card => {
          const trig = card.querySelector(".compact-acc-line");
          if (!trig) return;
          trig.addEventListener("click", e => {
            if (e.target && e.target.closest && e.target.closest("a, button")) return;
            toggleCard(card);
          });
          trig.addEventListener("keydown", e => {
            if (e.target && e.target.closest && e.target.closest("a, button")) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggleCard(card);
            }
          });
        });
      };

      const renderStarredKpis = ({ allSegs, visibleSegs, hiddenCount }) => {
        if (!kpiBox) return;
        const isGroup = curGroupFilter !== "__all__";
        const curGrp = isGroup ? curPrefs.groups.find(g => g.id === curGroupFilter) : null;
        const scopeLabel = curGrp ? curGrp.name : (curGroupFilter === "__ungrouped__" ? "未分組路段" : "已標記星號路段");
        const scopeAtts = visibleSegs.reduce((acc, x) => acc + (x.attempt_count || 0), 0);
        const scopeActive = visibleSegs.filter(x => (x.attempt_count || 0) > 0).length;
        const scopeDist = Math.round(visibleSegs.reduce((acc, x) => acc + (x.distance_km || 0), 0) * 10) / 10;
        const scopeGain = Math.round(visibleSegs.reduce((acc, x) => acc + (hasSegTotalGain(x) ? Number(x.total_elevation_gain) : (x.elev_diff || 0)), 0));
        const uphill = visibleSegs.filter(x => x.is_uphill && ((x.official_pr && x.official_pr.vam) || x.vam_best));
        const topSeg = uphill.length
          ? uphill.reduce((best, cur) => {
              const bv = (best.official_pr && best.official_pr.vam) || best.vam_best || 0;
              const cv = (cur.official_pr && cur.official_pr.vam) || cur.vam_best || 0;
              return cv > bv ? cur : best;
            })
          : null;
        const topVal = topSeg ? ((topSeg.official_pr && topSeg.official_pr.vam) || topSeg.vam_best) : null;
        kpiBox.innerHTML = `
          <div class="card card-accent">
            <div class="kpi-head">
              <span class="kpi-ico-chip">★</span>
              <div class="kpi-label">${curGrp ? `<span class="grp-dot" style="background:${esc(curGrp.color)};margin-right:5px"></span>` : ""}${esc(scopeLabel)}</div>
            </div>
            <div class="kpi-val">${visibleSegs.length}<span class="kpi-unit">條</span></div>
            <div class="kpi-foot">${scopeActive} 條有挑戰紀錄${hiddenCount && !showHidden ? ` · 已隱藏 ${hiddenCount} 條` : ` · 合計 ${allSegs.length} 條`}</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-strava">${ico("bike")}</span>
              <div class="kpi-label">${isGroup ? "群組累計挑戰" : "累計挑戰次數"}</div>
            </div>
            <div class="kpi-val">${scopeAtts}<span class="kpi-unit">次</span></div>
            <div class="kpi-foot">合計距離 ${scopeDist} km · 總爬升 ${scopeGain.toLocaleString()} m</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-amber">▲</span>
              <div class="kpi-label">最高爬坡 VAM（星號 PR）</div>
            </div>
            <div class="kpi-val" style="color:var(--amber)">${topVal || '<span style="color:var(--muted)">—</span>'}<span class="kpi-unit">${topVal ? "m/h" : ""}</span></div>
            <div class="kpi-foot">${topSeg ? esc(topSeg.display_name) : "尚無爬坡星號路段"}</div>
          </div>`;
      };

      const renderGroupPills = ({ basePool, hiddenCount }) => {
        if (!pillsBox) return;
        const ungroupedCnt = basePool.filter(x => !x.group_id).length;
        const pills = [
          `<button type="button" class="grp-pill grp-pill-icon${mgrOpen ? " active" : ""}" id="starred-mgr-btn" title="管理路段／群組（自訂名稱、群組與目標時間）" aria-label="管理路段／群組">${ico("sliders", "ico ico-sm")}</button>`,
          `<button type="button" class="grp-pill${curGroupFilter === "__all__" ? " active" : ""}" data-grp="__all__">全部 (${basePool.length})</button>`,
          ...curPrefs.groups.map(g => {
            const cnt = basePool.filter(x => x.group_id === g.id).length;
            return `<button type="button" class="grp-pill${curGroupFilter === g.id ? " active" : ""}" data-grp="${esc(g.id)}"><span class="grp-dot" style="background:${esc(g.color)}"></span>${esc(g.name)} (${cnt})</button>`;
          }),
        ];
        if (curPrefs.groups.length > 0 || curGroupFilter === "__ungrouped__") {
          pills.push(`<button type="button" class="grp-pill${curGroupFilter === "__ungrouped__" ? " active" : ""}" data-grp="__ungrouped__">未分組 (${ungroupedCnt})</button>`);
        }
        if (hiddenCount > 0) {
          pills.push(`<button type="button" class="grp-pill${showHidden ? " active" : ""}" id="starred-toggle-hidden">${showHidden ? `隱藏已封存 (${hiddenCount})` : `顯示已隱藏 (${hiddenCount})`}</button>`);
        }
        pillsBox.innerHTML = pills.join("");
        pillsBox.querySelector("#starred-mgr-btn")?.addEventListener("click", () => {
          mgrOpen = !mgrOpen;
          resetAllConfirm = false;
          renderManagerPanel();
        });
        pillsBox.querySelectorAll(".grp-pill[data-grp]").forEach(btn => {
          btn.addEventListener("click", () => {
            curGroupFilter = btn.dataset.grp;
            ssSet("gs_starred_group", curGroupFilter);
            openAttKey = null;
            refreshStarredWorkspace(false);
          });
        });
        pillsBox.querySelector("#starred-toggle-hidden")?.addEventListener("click", () => {
          showHidden = !showHidden;
          ssSet("gs_starred_show_hidden", showHidden ? "1" : "0");
          refreshStarredWorkspace(false);
        });
      };

      const renderStarredSelect = ({ visibleSegs }) => {
        if (!selEl) return;
        const optHtml = seg => {
          const pin = seg.pinned ? "★ " : "";
          const hid = seg.hidden ? " [隱藏]" : "";
          return `<option value="${esc(seg.id)}"${seg.id === curStarredId ? " selected" : ""}>${pin}${esc(seg.display_name)}${hid}（${seg.distance_km} km · ${seg.average_grade}% · ${seg.attempt_count} 次）</option>`;
        };
        if (curPrefs.groups.length && curGroupFilter === "__all__") {
          const parts = [];
          curPrefs.groups.forEach(g => {
            const items = visibleSegs.filter(x => x.group_id === g.id);
            if (items.length) parts.push(`<optgroup label="${esc(g.name)}">${items.map(optHtml).join("")}</optgroup>`);
          });
          const ungrouped = visibleSegs.filter(x => !x.group_id);
          if (ungrouped.length) {
            parts.push(`<optgroup label="未分組">${ungrouped.map(optHtml).join("")}</optgroup>`);
          }
          selEl.innerHTML = parts.join("");
        } else {
          selEl.innerHTML = visibleSegs.map(optHtml).join("");
        }
        selEl.value = curStarredId;
      };

      const renderStarredOverview = ({ visibleSegs }) => {
        if (!overviewBox) return;
        const rowsHtml = visibleSegs.map(seg => {
          const cat = fmtClimbCat(seg.climb_category);
          const pr = seg.official_pr || seg.best_local;
          const prVam = pr && pr.vam ? `${pr.vam} m/h` : (pr && pr.avg_speed_kmh ? `${pr.avg_speed_kmh} km/h` : "—");
          const lat = seg.latest;
          const latVam = lat && lat.vam ? `${lat.vam} m/h` : (lat && lat.avg_speed_kmh ? `${lat.avg_speed_kmh} km/h` : "—");
          const gainVal = fmtSegGain(seg);
          const origTip = seg.has_custom_name ? `原名：${seg.original_name}` : "";
          return `
            <tr class="starred-row${seg.id === curStarredId ? " active" : ""}" data-sid="${esc(seg.id)}"${seg.hidden ? ' style="opacity:0.62"' : ""}>
              <td>
                ${seg.pinned ? `<span class="pin-star" title="已釘選置頂">★</span>` : ""}
                ${seg.group ? `<span class="grp-dot" style="background:${esc(seg.group.color)};margin-right:5px" title="${esc(seg.group.name)}"></span>` : ""}
                <a class="act-link" href="${esc(seg.url)}" target="_blank" rel="noopener noreferrer" title="${esc(origTip)}">${esc(seg.display_name)}${ico("external-link", "ico-raw")}</a>
                ${cat ? `<span class="badge badge-strava" style="margin-left:4px">${esc(cat)}</span>` : ""}
                ${seg.target_time ? `<span class="badge badge-green" style="margin-left:4px" title="本地目標時間">目標 ${esc(seg.target_time)}</span>` : ""}
                ${seg.hidden ? `<span class="badge" style="margin-left:4px">隱藏</span>` : ""}
              </td>
              <td class="num">${seg.distance_km} km</td>
              <td class="num">${seg.average_grade}%</td>
              <td class="num" title="${seg.elev_diff > 0 ? `海拔差異 +${seg.elev_diff} m` : ""}">${gainVal}</td>
              <td class="num">${pr ? `<strong>${esc(pr.elapsed_time)}</strong> <span style="color:var(--muted);font-size:0.75rem">(${prVam})</span>` : "—"}</td>
              <td class="num">${lat ? `${esc(lat.elapsed_time)} <span style="color:var(--muted);font-size:0.75rem">(${lat.date} · ${latVam})</span>` : "—"}</td>
              <td class="num">${seg.attempt_count}</td>
            </tr>`;
        }).join("");

        const cardsHtml = visibleSegs.map(seg => {
          const cat = fmtClimbCat(seg.climb_category);
          const pr = seg.official_pr || seg.best_local;
          const lat = seg.latest;
          const gainVal = fmtSegGain(seg);
          const isOpen = openOverviewSid === seg.id;
          return `
            <div class="compact-acc-card starred-card${seg.id === curStarredId ? " active" : ""}${isOpen ? " open" : ""}" data-acc-key="${esc(seg.id)}"${seg.hidden ? ' style="opacity:0.65"' : ""}>
              <div class="compact-acc-line" role="button" tabindex="0" aria-expanded="${isOpen ? "true" : "false"}">
                ${seg.pinned ? `<span class="pin-star" aria-label="已釘選">★</span>` : ""}
                ${seg.group ? `<span class="grp-dot" style="background:${esc(seg.group.color)}"></span>` : ""}
                <span class="att-card-name">${esc(seg.display_name)}</span>
                ${cat ? `<span class="badge badge-strava">${esc(cat)}</span>` : ""}
                <span class="att-card-date">${seg.attempt_count}次</span>
                <strong class="att-card-time">${pr ? esc(pr.elapsed_time) : "—"}</strong>
                <span class="acc-chev" aria-hidden="true">▾</span>
              </div>
              <div class="compact-acc-body">
                ${seg.has_custom_name || seg.group || seg.target_time || seg.note ? `
                  <div class="kpi-foot" style="margin:0 0 8px">
                    ${seg.has_custom_name ? `原名：${esc(seg.original_name)}` : ""}
                    ${seg.group ? `${seg.has_custom_name ? " · " : ""}群組：${esc(seg.group.name)}` : ""}
                    ${seg.target_time ? ` · 目標 ${esc(seg.target_time)}` : ""}
                    ${seg.note ? ` · ${esc(seg.note)}` : ""}
                  </div>` : ""}
                <div class="act-card-metrics">
                  <div>距離<strong>${seg.distance_km} km</strong></div>
                  <div>均坡<strong>${seg.average_grade}%</strong></div>
                  <div>總爬升<strong>${gainVal}</strong></div>
                  <div>官方 PR<strong>${pr ? esc(pr.elapsed_time) : "—"}</strong></div>
                  <div>PR VAM<strong>${pr && pr.vam ? `${pr.vam} m/h` : (pr && pr.avg_speed_kmh ? `${pr.avg_speed_kmh} km/h` : "—")}</strong></div>
                  <div>最近<strong>${lat ? `${esc(lat.elapsed_time)} (${lat.date})` : "—"}</strong></div>
                </div>
                <div class="compact-acc-links" style="margin-top:8px">
                  <span>${actLink({ url: seg.url, name: `Strava：${seg.display_name}` })}</span>
                  <button type="button" class="btn btn-sm starred-jump-btn" data-jump-sid="${esc(seg.id)}" style="margin-left:auto">查看歷次趨勢 ↑</button>
                </div>
              </div>
            </div>`;
        }).join("");

        overviewBox.innerHTML = `
          <div class="desktop-table table-wrap">
            <table>
              <thead><tr><th>路段名稱</th><th class="num">距離</th><th class="num">均坡</th><th class="num">總爬升</th><th class="num">官方 PR（VAM/均速）</th><th class="num">最近表現</th><th class="num">次數</th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
          <div class="mobile-list">${cardsHtml}</div>
        `;
        const selectStarredSeg = sid => {
          if (!sid) return;
          curStarredId = sid;
          openAttKey = null;
          ssSet("gs_starred_id", curStarredId);
          if (selEl) selEl.value = curStarredId;
          renderStarredDetail(getSegState());
          renderStarredOverview(getSegState());
          setDocScrollY(0, true);
        };
        overviewBox.querySelectorAll(".starred-row[data-sid]").forEach(node => {
          node.addEventListener("click", e => {
            if (e.target && e.target.closest && e.target.closest("a")) return;
            selectStarredSeg(node.dataset.sid);
          });
        });
        overviewBox.querySelectorAll(".starred-jump-btn").forEach(btn => {
          btn.addEventListener("click", () => selectStarredSeg(btn.dataset.jumpSid));
        });
        bindMobileAccordion(overviewBox, () => openOverviewSid, v => { openOverviewSid = v; });
      };

      const renderStarredDetail = ({ allSegs, visibleSegs }, { metricOnly = false } = {}) => {
        if (!detailBox) return;
        const seg = visibleSegs.find(x => x.id === curStarredId) || allSegs.find(x => x.id === curStarredId) || visibleSegs[0] || allSegs[0];
        if (!seg) return;
        if (!seg.is_uphill && curMetric === "vam") curMetric = "speed";
        const activeMetric = curMetric || (seg.is_uphill ? "vam" : "speed");
        ssSet("gs_starred_metric", activeMetric);

        metricBtns.forEach(b => {
          const m = b.dataset.metric;
          b.style.display = (m === "vam" && !seg.is_uphill) ? "none" : "";
          b.classList.toggle("active", m === activeMetric);
        });

        const cat = fmtClimbCat(seg.climb_category);
        const pr = seg.official_pr || seg.best_local;
        const atts = seg.attempts || [];

        let targetLineSpec = null;
        if (seg.target_seconds > 0) {
          if (activeMetric === "min") {
            const tMin = Math.round((seg.target_seconds / 60) * 100) / 100;
            targetLineSpec = { value: tMin, label: `目標 ${seg.target_time}`, color: "#10b981" };
          } else if (activeMetric === "vam" && seg.is_uphill && seg.elev_diff > 0) {
            const tVam = Math.round(seg.elev_diff / (seg.target_seconds / 3600));
            targetLineSpec = { value: tVam, label: `目標 ${tVam} m/h (${seg.target_time})`, color: "#10b981" };
          } else if (activeMetric === "speed" && seg.distance_m > 0) {
            const tSpd = Math.round(((seg.distance_m / 1000) / (seg.target_seconds / 3600)) * 10) / 10;
            targetLineSpec = { value: tSpd, label: `目標 ${tSpd} km/h (${seg.target_time})`, color: "#10b981" };
          }
        }

        let chartHtml = `<div class="empty-note">本機已有 ${atts.length} 次挑戰紀錄（累積 2 次以上即可繪製歷次趨勢折線圖）。</div>`;
        if (atts.length >= 2) {
          const metricSpec = activeMetric === "vam"
            ? { key: "vam", label: "VAM", color: "#f59e0b", unit: "m/h" }
            : activeMetric === "min"
              ? { key: "elapsed_min", label: "耗時", color: "#38bdf8", unit: "分" }
              : { key: "avg_speed_kmh", label: "均速", color: "#fc5200", unit: "km/h" };
          const chartItems = atts.map(a => ({
            date: a.date,
            label: a.date.slice(2, 7),
            vam: a.vam,
            elapsed_min: a.elapsed_min,
            avg_speed_kmh: a.avg_speed_kmh,
            elapsed_time: a.elapsed_time,
            avg_hr: a.avg_hr,
            activity_name: a.activity_name,
          }));
          chartHtml = renderLineChart("chart-starred", chartItems, [
            { key: metricSpec.key, label: metricSpec.label, color: metricSpec.color },
          ], metricSpec.unit, {
            targetLine: targetLineSpec,
            tipFormatter: d => `${d.date} ${d.activity_name}：${d.elapsed_time}${d.vam ? ` ｜ VAM ${d.vam} m/h` : ""} ｜ ${d.avg_speed_kmh ?? "—"} km/h${d.avg_hr ? ` ｜ ${Math.round(d.avg_hr)} bpm` : ""}`,
          });
        }

        if (metricOnly) {
          const chartBox = detailBox.querySelector("#starred-chart-box");
          if (chartBox) {
            chartBox.innerHTML = chartHtml;
            bindChartTips(chartBox);
            return;
          }
        }

        if (typeof activeMapCleanup === "function") {
          activeMapCleanup();
          activeMapCleanup = null;
        }
        if (activeSegMap) {
          try { if (typeof activeSegMap.remove === "function") activeSegMap.remove(); } catch (_) {}
          activeSegMap = null;
        }
        const detailSeq = ++activeDetailSeq;

        let targetFoot = "";
        if (seg.target_time) {
          if (pr && pr.elapsed_seconds) {
            const diff = pr.elapsed_seconds - seg.target_seconds;
            targetFoot = diff <= 0
              ? ` ｜ 目標 ${seg.target_time}（已達標 ✓）`
              : ` ｜ 目標 ${seg.target_time}（距 PR 差 ${fmtDurSec(diff)}）`;
          } else {
            targetFoot = ` ｜ 目標 ${seg.target_time}`;
          }
        }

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

        detailBox.innerHTML = `
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              ${seg.pinned ? `<span class="pin-star" title="已釘選">★</span>` : ""}
              <a class="act-link" href="${esc(seg.url)}" target="_blank" rel="noopener noreferrer" style="font-weight:700;font-size:0.96rem">${esc(seg.display_name)}${ico("external-link", "ico-raw")}</a>
              <button type="button" class="btn btn-sm${quickEditOpen ? " active" : ""}" id="starred-quick-edit-btn" style="padding:3px 8px;min-height:26px;font-size:0.74rem">${quickEditOpen ? "收合編輯" : "✎ 快速編輯"}</button>
              ${fmtGroupBadge(seg)}
              ${cat ? `<span class="badge badge-strava">${esc(cat)}</span>` : ""}
              <span class="kpi-foot" style="margin:0">${seg.distance_km} km · 均坡 ${seg.average_grade}%${seg.max_grade !== null && seg.max_grade !== undefined ? ` · 最大 ${seg.max_grade}%` : ""}${hasSegTotalGain(seg) ? ` · 總爬升 ${seg.total_elevation_gain} m` : ""} · 海拔差異 ${seg.elev_diff > 0 ? `+${seg.elev_diff}` : seg.elev_diff} m${seg.kom ? ` · KOM ${esc(seg.kom)}` : ""}</span>
            </div>
            <div class="kpi-foot" style="margin:0">
              官方 PR：${pr ? `${pr.url ? `<a class="act-link" href="${esc(pr.url)}" target="_blank" rel="noopener noreferrer"><strong>${esc(pr.elapsed_time)}</strong></a>` : `<strong>${esc(pr.elapsed_time)}</strong>`}（${esc(pr.date || "—")}${pr.vam ? ` · VAM ${pr.vam} m/h` : ""}）` : "尚無 PR"}${esc(targetFoot)}
            </div>
          </div>
          ${seg.has_custom_name || seg.note ? `
            <div class="kpi-foot" style="margin:-4px 0 8px">
              ${seg.has_custom_name ? `Strava 原名：${esc(seg.original_name)}` : ""}
              ${seg.note ? `${seg.has_custom_name ? " ｜ " : ""}備註：${esc(seg.note)}` : ""}
            </div>` : ""}
          <div class="seg-detail-grid${hasMapPts ? "" : " no-map"}">
            ${mapSectionHtml}
            <div id="starred-chart-box">${chartHtml}</div>
          </div>
          ${atts.length ? `
            <details style="margin-top:12px" open>
              <summary style="cursor:pointer;font-weight:600;font-size:0.82rem;color:var(--muted)">歷次挑戰明細（共 ${atts.length} 次 · 點擊標題欄可排序）</summary>
              ${atts.some(a => a.pr_rank) ? `<div class="kpi-foot" style="margin:6px 0 4px">註：PR 徽章為該次騎乘當下獲得的 Strava 成就快照，之後破紀錄不會回頭改寫舊紀錄，因此同路段可能出現多個同級 PR。</div>` : ""}
              <div id="att-list-wrap" style="margin-top:8px"></div>
            </details>` : ""}
        `;

        const renderAttList = () => {
          const wrap = detailBox.querySelector("#att-list-wrap");
          if (!wrap) return;
          const sortedAtts = sortAttempts(atts, curAttSortKey, curAttSortDir);
          const attTheadHtml = ATT_SORT_COLS.map(col => {
            const isAct = col.key === curAttSortKey;
            const ariaSort = isAct ? (curAttSortDir === "asc" ? "ascending" : "descending") : "none";
            const arrow = isAct ? (curAttSortDir === "asc" ? "▲" : "▼") : "⇅";
            return `<th${col.num ? ' class="num"' : ""} aria-sort="${ariaSort}"><button type="button" class="th-sort-btn${isAct ? " active" : ""}" data-sort="${col.key}" title="點擊依${col.label}排序"><span>${col.label}</span><span class="sort-ind" aria-hidden="true">${arrow}</span></button></th>`;
          }).join("");

          const hasAnyRank = sortedAtts.some(a => Boolean(fmtSegRankBadge(a)));
          const attRows = sortedAtts.map(a => {
            const rankBadge = fmtSegRankBadge(a);
            const timeHtml = hasAnyRank
              ? `<span class="att-time-cell"><strong>${esc(a.elapsed_time)}</strong><span class="att-pr-slot">${rankBadge}</span></span>`
              : `<strong>${esc(a.elapsed_time)}</strong>`;
            return `
            <tr>
              <td><a href="index.html" class="act-link att-cal-link" data-cal-date="${esc(a.date)}" title="點擊跳轉至訓練日曆檢視 ${esc(a.date)}">${esc(a.date)}</a></td>
              <td class="num">${timeHtml}</td>
              <td class="num">${a.vam ? `${a.vam} m/h` : "—"}</td>
              <td class="num">${a.avg_speed_kmh ? `${a.avg_speed_kmh} km/h` : "—"}</td>
              <td class="num">${a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : "—"}</td>
              <td class="num">${a.avg_watts ? `${Math.round(a.avg_watts)} W` : "—"}</td>
            </tr>`;
          }).join("");

          const attCards = sortedAtts.map(a => {
            const accKey = `${a.activity_id}_${a.start_date_local || a.date}_${a.elapsed_seconds}`;
            const isOpen = openAttKey === accKey;
            const rankBadge = fmtSegRankBadge(a);
            return `
          <div class="compact-acc-card${isOpen ? " open" : ""}" data-acc-key="${esc(accKey)}">
            <div class="compact-acc-line" role="button" tabindex="0" aria-expanded="${isOpen ? "true" : "false"}">
              <span class="att-card-date">${esc(a.date)}</span>
              <span class="att-card-name">${esc(a.activity_name)}</span>
              <strong class="att-card-time">${esc(a.elapsed_time)}</strong>
              ${hasAnyRank ? `<span class="att-pr-slot">${rankBadge}</span>` : ""}
              <span class="acc-chev" aria-hidden="true">▾</span>
            </div>
            <div class="compact-acc-body">
              <div class="compact-acc-links" style="margin-bottom:8px">
                <button type="button" class="btn btn-sm att-cal-link" data-cal-date="${esc(a.date)}">${ico("calendar", "ico ico-sm")}日曆</button>
                <span>${actLink({ url: a.url, name: a.activity_name })}</span>
                ${fitLink(a)}
              </div>
              <div class="act-card-metrics">
                <div>VAM<strong>${a.vam ? `${a.vam} m/h` : "—"}</strong></div>
                <div>均速<strong>${a.avg_speed_kmh ? `${a.avg_speed_kmh} km/h` : "—"}</strong></div>
                <div>均心<strong>${a.avg_hr ? `${Math.round(a.avg_hr)} bpm` : "—"}</strong></div>
                <div>均功<strong>${a.avg_watts ? `${Math.round(a.avg_watts)} W` : "—"}</strong></div>
              </div>
            </div>
          </div>`;
          }).join("");

          wrap.innerHTML = `
            <div class="desktop-table table-wrap">
              <table>
                <thead><tr>${attTheadHtml}</tr></thead>
                <tbody>${attRows}</tbody>
              </table>
            </div>
            <div class="mobile-list">
              <div class="att-mobile-sort">
                <select class="input-ctl" id="att-sort-key" style="flex:1" aria-label="排序欄位">
                  ${ATT_SORT_COLS.map(c => `<option value="${c.key}"${c.key === curAttSortKey ? " selected" : ""}>排序：${c.label}</option>`).join("")}
                </select>
                <button type="button" class="btn btn-sm" id="att-sort-dir">${curAttSortDir === "asc" ? "▲ 升冪" : "▼ 降冪"}</button>
              </div>
              ${attCards}
            </div>
          `;

          const applyAttSort = (key, toggleIfSame = false) => {
            const col = ATT_SORT_COLS.find(c => c.key === key);
            if (!col) return;
            if (curAttSortKey === key) {
              if (!toggleIfSame) return;
              curAttSortDir = curAttSortDir === "asc" ? "desc" : "asc";
            } else {
              curAttSortKey = key;
              curAttSortDir = col.def;
            }
            ssSet("gs_starred_sort_key", curAttSortKey);
            ssSet("gs_starred_sort_dir", curAttSortDir);
            renderAttList();
          };

          wrap.querySelectorAll(".th-sort-btn").forEach(btn => {
            btn.addEventListener("click", () => applyAttSort(btn.dataset.sort, true));
          });
          wrap.querySelector("#att-sort-key")?.addEventListener("change", e => applyAttSort(e.target.value, false));
          wrap.querySelector("#att-sort-dir")?.addEventListener("click", () => applyAttSort(curAttSortKey, true));
          wrap.querySelectorAll(".att-cal-link").forEach(link => {
            link.addEventListener("click", e => {
              e.preventDefault();
              jumpToCalendarDate(link.dataset.calDate, "sport");
            });
          });
          bindMobileAccordion(wrap, () => openAttKey, v => { openAttKey = v; });
        };

        renderAttList();
        bindChartTips(detailBox);

        if (hasMapPts) {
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

          const bindFallbackSvgHover = () => {
            const fbSvg = detailBox.querySelector("#seg-fallback-svg");
            if (!fbSvg || !svgFallback.toPx || !epPts.length) return;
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
              syncElevAtIdx(best, true);
            });
            fbSvg.addEventListener("mouseleave", () => clearElevSync(true));
          };
          bindFallbackSvgHover();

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
            activeSegMap = map;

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
              activeSegMap = map;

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

          if (useGoogle) {
            ensureGoogleMaps(googleKey).then(ok => {
              if (detailSeq !== activeDetailSeq) return;
              if (ok && initGoogleStreetMap()) return;
              const lbl = detailBox.querySelector("#seg-map-provider-lbl");
              if (lbl) lbl.textContent = "街道地圖";
              initLeafletStreetMap();
            });
          } else if (typeof window.L !== "undefined") {
            initLeafletStreetMap();
          } else {
            const onToggle = () => {
              ssSet("gs_seg_map_open", mapDet.open ? "1" : "0");
              syncMapGridState();
            };
            mapDet?.addEventListener("toggle", onToggle);
            cleanups.push(() => mapDet?.removeEventListener("toggle", onToggle));
          }

          activeMapCleanup = () => cleanups.forEach(fn => fn());
        }

        detailBox.querySelector("#starred-quick-edit-btn")?.addEventListener("click", () => {
          quickEditOpen = !quickEditOpen;
          renderQuickEditPanel(getSegState());
          detailBox.querySelector("#starred-quick-edit-btn")?.classList.toggle("active", quickEditOpen);
          const qBtn = detailBox.querySelector("#starred-quick-edit-btn");
          if (qBtn) qBtn.textContent = quickEditOpen ? "收合編輯" : "✎ 快速編輯";
        });
      };

      const setMgrStatus = msg => {
        mgrStatusText = msg;
        el.querySelectorAll(".starred-sync-status").forEach(st => { st.textContent = msg; });
      };

      const commitPrefs = (nextPrefs, { rebuildMgr = false, rebuildQuick = false } = {}) => {
        curPrefs = normalizeStarredPrefs(nextPrefs);
        persistStarredPrefs(curPrefs, setMgrStatus);
        refreshStarredWorkspace({ rebuildMgr, rebuildQuick });
      };

      const mutateSegPref = (sid, patch, opts = {}) => {
        const next = {
          version: 1,
          groups: curPrefs.groups.map(g => ({ ...g })),
          segments: { ...curPrefs.segments },
        };
        const prev = { ...(next.segments[sid] || {}) };
        next.segments[sid] = { ...prev, ...patch };
        commitPrefs(next, opts);
      };

      const bindSegPrefControls = (rootEl, { fromQuick = false } = {}) => {
        if (!rootEl) return;
        const optsForAction = (structural) => ({
          rebuildMgr: fromQuick ? true : structural,
          rebuildQuick: fromQuick ? structural : true,
        });

        rootEl.querySelectorAll(".mgr-alias-in").forEach(inp => {
          inp.addEventListener("input", () => {
            const sid = inp.dataset.msid;
            const customName = inp.value.trim();
            mutateSegPref(sid, { custom_name: customName }, optsForAction(false));
            const rBtn = rootEl.querySelector(`.mgr-reset-btn[data-msid="${sid}"]`);
            if (rBtn) rBtn.disabled = !customName;
          });
        });

        rootEl.querySelectorAll(".mgr-reset-btn").forEach(btn => {
          btn.addEventListener("click", () => {
            mutateSegPref(btn.dataset.msid, { custom_name: "" }, { rebuildMgr: true, rebuildQuick: true });
          });
        });

        rootEl.querySelectorAll(".mgr-grp-sel").forEach(sel => {
          sel.addEventListener("change", () => {
            mutateSegPref(sel.dataset.msid, { group_id: sel.value }, {
              rebuildMgr: fromQuick || mgrGroupFilter !== "__all__",
              rebuildQuick: !fromQuick,
            });
          });
        });

        rootEl.querySelectorAll(".mgr-pin-btn").forEach(btn => {
          btn.addEventListener("click", () => {
            const sid = btn.dataset.msid;
            const cur = Boolean((curPrefs.segments[sid] || {}).pinned);
            mutateSegPref(sid, { pinned: !cur }, { rebuildMgr: true, rebuildQuick: true });
          });
        });

        rootEl.querySelectorAll(".mgr-hide-btn").forEach(btn => {
          btn.addEventListener("click", () => {
            const sid = btn.dataset.msid;
            const cur = Boolean((curPrefs.segments[sid] || {}).hidden);
            mutateSegPref(sid, { hidden: !cur }, { rebuildMgr: true, rebuildQuick: true });
          });
        });

        rootEl.querySelectorAll(".mgr-target-in").forEach(inp => {
          inp.addEventListener("change", () => {
            const sid = inp.dataset.msid;
            const raw = inp.value.trim();
            const parsed = parseTargetSeconds(raw);
            if (raw && !parsed) {
              inp.value = fmtDurSec((curPrefs.segments[sid] || {}).target_seconds);
              setMgrStatus("目標時間請輸入「分:秒」（如 32:00）或「時:分:秒」");
              return;
            }
            inp.value = parsed ? fmtDurSec(parsed) : "";
            mutateSegPref(sid, { target_seconds: parsed }, optsForAction(false));
          });
        });

        rootEl.querySelectorAll(".mgr-note-in").forEach(inp => {
          inp.addEventListener("change", () => {
            mutateSegPref(inp.dataset.msid, { note: inp.value.trim() }, optsForAction(false));
          });
        });
      };

      const renderQuickEditPanel = ({ allSegs, visibleSegs }) => {
        if (!quickEditBox) return;
        quickEditBox.style.display = quickEditOpen ? "block" : "none";
        if (!quickEditOpen) {
          quickEditBox.innerHTML = "";
          return;
        }
        const seg = visibleSegs.find(x => x.id === curStarredId) || allSegs.find(x => x.id === curStarredId) || visibleSegs[0] || allSegs[0];
        if (!seg) return;
        const pref = curPrefs.segments[seg.id] || {};
        quickEditBox.innerHTML = `
          <div class="quick-edit-bar" data-msid="${esc(seg.id)}">
            <div class="mgr-seg-top" style="margin-bottom:2px">
              <span class="mgr-seg-orig">快速編輯：${esc(seg.original_name)}</span>
              <span class="kpi-foot starred-sync-status" style="margin:0">${esc(mgrStatusText)}</span>
              <button type="button" class="btn btn-sm mgr-pin-btn${seg.pinned ? " active" : ""}" data-msid="${esc(seg.id)}" style="margin-left:auto">${seg.pinned ? "★ 已釘選" : "☆ 釘選"}</button>
              <button type="button" class="btn btn-sm mgr-hide-btn${seg.hidden ? " active" : ""}" data-msid="${esc(seg.id)}">${seg.hidden ? "顯示" : "隱藏"}</button>
              <button type="button" class="btn btn-sm" id="quick-edit-close-btn">完成</button>
            </div>
            <div class="mgr-seg-grid">
              <input type="text" class="input-ctl mgr-alias-in" data-msid="${esc(seg.id)}" value="${esc(pref.custom_name || "")}" placeholder="自訂顯示名稱（留空用原名）" maxlength="80" aria-label="自訂路段名稱" />
              <button type="button" class="btn btn-sm mgr-reset-btn" data-msid="${esc(seg.id)}" ${pref.custom_name ? "" : "disabled"} title="一鍵復原 Strava 原始名稱">${ico("rotate-ccw", "ico ico-sm")}復原</button>
              <select class="input-ctl mgr-grp-sel" data-msid="${esc(seg.id)}" aria-label="所屬群組">
                <option value="">未分組</option>
                ${curPrefs.groups.map(g => `<option value="${esc(g.id)}"${seg.group_id === g.id ? " selected" : ""}>${esc(g.name)}</option>`).join("")}
              </select>
              <input type="text" class="input-ctl mgr-target-in" data-msid="${esc(seg.id)}" value="${esc(fmtDurSec(pref.target_seconds))}" placeholder="目標 例 32:00" aria-label="目標時間" />
            </div>
            <input type="text" class="input-ctl mgr-note-in" data-msid="${esc(seg.id)}" value="${esc(pref.note || "")}" placeholder="訓練備註（選填，例：注意前半功率）" maxlength="160" aria-label="訓練備註" />
          </div>
        `;
        quickEditBox.querySelector("#quick-edit-close-btn")?.addEventListener("click", () => {
          quickEditOpen = false;
          renderQuickEditPanel(getSegState());
          renderStarredDetail(getSegState());
        });
        bindSegPrefControls(quickEditBox, { fromQuick: true });
      };

      const renderManagerPanel = () => {
        if (!mgrPanel) return;
        document.body?.classList?.toggle("mgr-open", mgrOpen);
        pillsBox?.querySelector("#starred-mgr-btn")?.classList.toggle("active", mgrOpen);
        mgrPanel.style.display = mgrOpen ? "flex" : "none";
        if (!mgrOpen) return;

        const prevBodyScroll = mgrPanel.querySelector(".mgr-modal-body")?.scrollTop || 0;
        const allSegs = resolveStarredSegments(rawStarredSegs, curPrefs);
        if (mgrGroupFilter !== "__all__" && mgrGroupFilter !== "__ungrouped__" && !curPrefs.groups.some(g => g.id === mgrGroupFilter)) {
          mgrGroupFilter = "__all__";
        }
        const q = mgrSearch.trim().toLowerCase();
        const filteredMgr = allSegs.filter(seg => {
          if (mgrGroupFilter === "__ungrouped__" && seg.group_id) return false;
          if (mgrGroupFilter !== "__all__" && mgrGroupFilter !== "__ungrouped__" && seg.group_id !== mgrGroupFilter) return false;
          if (!q) return true;
          return seg.display_name.toLowerCase().includes(q)
            || seg.original_name.toLowerCase().includes(q)
            || (seg.group && seg.group.name.toLowerCase().includes(q));
        });

        const groupRowsHtml = curPrefs.groups.length
          ? curPrefs.groups.map((g, idx) => {
              const gCount = allSegs.filter(x => x.group_id === g.id).length;
              return `
              <div class="mgr-group-item" data-gid="${esc(g.id)}">
                <button type="button" class="mgr-color-btn active grp-cycle-color" data-gid="${esc(g.id)}" style="background:${esc(g.color)}" title="點擊切換群組顏色"></button>
                <input type="text" class="input-ctl grp-name-in" data-gid="${esc(g.id)}" value="${esc(g.name)}" maxlength="40" style="flex:1;min-width:120px;min-height:32px;padding:4px 8px" aria-label="群組名稱" />
                <span class="mgr-seg-meta">${gCount} 條</span>
                <button type="button" class="btn btn-sm grp-move-btn" data-gid="${esc(g.id)}" data-dir="-1" ${idx === 0 ? "disabled" : ""} title="上移">↑</button>
                <button type="button" class="btn btn-sm grp-move-btn" data-gid="${esc(g.id)}" data-dir="1" ${idx === curPrefs.groups.length - 1 ? "disabled" : ""} title="下移">↓</button>
                <button type="button" class="btn btn-sm grp-del-btn" data-gid="${esc(g.id)}">刪除</button>
              </div>`;
            }).join("")
          : `<div class="empty-note" style="padding:14px">尚未建立群組；上方輸入名稱即可新增（例：華城練習、系列賽、大爬坡）。</div>`;

        const groupOptsHtml = curPrefs.groups.map(g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join("");
        const segRowsHtml = filteredMgr.map(seg => {
          const pref = curPrefs.segments[seg.id] || {};
          const checked = mgrSelectedIds.has(seg.id) ? "checked" : "";
          const hasExtra = Boolean(pref.target_seconds || pref.note);
          const extraOpen = mgrExpandedTargets.has(seg.id);
          const extraBtnLabel = pref.target_seconds ? `目標 ${fmtDurSec(pref.target_seconds)}` : (pref.note ? "備註" : "目標/備註");
          return `
            <div class="mgr-seg-item${seg.hidden ? " is-hidden" : ""}" data-msid="${esc(seg.id)}">
              <div class="mgr-seg-top">
                <input type="checkbox" class="mgr-chk" data-msid="${esc(seg.id)}" ${checked} aria-label="選取 ${esc(seg.original_name)}" />
                <span class="mgr-seg-orig">${esc(seg.original_name)}</span>
                <span class="mgr-seg-meta">${seg.distance_km}km · ${seg.average_grade}% · ${seg.attempt_count}次</span>
                <button type="button" class="btn btn-sm mgr-pin-btn${seg.pinned ? " active" : ""}" data-msid="${esc(seg.id)}" style="margin-left:auto">${seg.pinned ? "★" : "☆"}</button>
                <button type="button" class="btn btn-sm mgr-hide-btn${seg.hidden ? " active" : ""}" data-msid="${esc(seg.id)}">${seg.hidden ? "已隱藏" : "顯示中"}</button>
              </div>
              <div class="mgr-seg-grid">
                <input type="text" class="input-ctl mgr-alias-in" data-msid="${esc(seg.id)}" value="${esc(pref.custom_name || "")}" placeholder="自訂顯示名稱（留空用原名）" maxlength="80" aria-label="自訂路段名稱" />
                <button type="button" class="btn btn-sm mgr-reset-btn" data-msid="${esc(seg.id)}" ${pref.custom_name ? "" : "disabled"} title="一鍵復原 Strava 原始名稱">${ico("rotate-ccw", "ico ico-sm")}復原</button>
                <select class="input-ctl mgr-grp-sel" data-msid="${esc(seg.id)}" aria-label="所屬群組">
                  <option value="">未分組</option>
                  ${curPrefs.groups.map(g => `<option value="${esc(g.id)}"${seg.group_id === g.id ? " selected" : ""}>${esc(g.name)}</option>`).join("")}
                </select>
                <button type="button" class="btn btn-sm mgr-extra-btn${hasExtra || extraOpen ? " active" : ""}" data-msid="${esc(seg.id)}" title="展開設定目標時間與訓練備註">${esc(extraBtnLabel)} ${extraOpen ? "▴" : "▾"}</button>
              </div>
              ${extraOpen ? `
                <div class="mgr-seg-extra">
                  <input type="text" class="input-ctl mgr-target-in" data-msid="${esc(seg.id)}" value="${esc(fmtDurSec(pref.target_seconds))}" placeholder="目標時間 例 32:00" aria-label="目標時間" />
                  <input type="text" class="input-ctl mgr-note-in" data-msid="${esc(seg.id)}" value="${esc(pref.note || "")}" placeholder="訓練備註（選填）" maxlength="160" aria-label="訓練備註" />
                </div>` : ""}
            </div>`;
        }).join("");

        const anyCustomName = Object.values(curPrefs.segments || {}).some(x => x && x.custom_name);

        const stickyBarHtml = mgrTab === "segments" ? `
          <div class="mgr-sticky-bar">
            <div class="ctl-row" style="margin-top:0">
              <input type="search" class="input-ctl" id="mgr-seg-search" value="${esc(mgrSearch)}" placeholder="搜尋原名、別名或群組..." style="flex:1;min-width:140px;min-height:34px" />
              <select class="input-ctl" id="mgr-seg-grp-filter" style="min-height:34px;min-width:110px" aria-label="篩選群組">
                <option value="__all__"${mgrGroupFilter === "__all__" ? " selected" : ""}>全部 (${allSegs.length})</option>
                ${curPrefs.groups.map(g => `<option value="${esc(g.id)}"${mgrGroupFilter === g.id ? " selected" : ""}>${esc(g.name)}</option>`).join("")}
                <option value="__ungrouped__"${mgrGroupFilter === "__ungrouped__" ? " selected" : ""}>未分組</option>
              </select>
            </div>
            <div class="ctl-row" style="margin-top:0">
              <button type="button" class="btn btn-sm" id="mgr-sel-all-btn">${mgrSelectedIds.size && filteredMgr.length && filteredMgr.every(x => mgrSelectedIds.has(x.id)) ? "取消全選" : "全選"} (${filteredMgr.length})</button>
              <select class="input-ctl" id="mgr-batch-grp" style="flex:1;min-width:110px;min-height:32px;padding:4px 8px" aria-label="批次指定群組">
                <option value="">移至：未分組</option>
                ${groupOptsHtml}
              </select>
              <button type="button" class="btn btn-sm btn-indigo" id="mgr-batch-apply-btn" ${mgrSelectedIds.size ? "" : "disabled"}>套用 (${mgrSelectedIds.size})</button>
            </div>
          </div>` : "";

        const bodyHtml = mgrTab === "segments"
          ? `<div class="mgr-seg-list">${segRowsHtml || '<div class="empty-note">查無符合條件的路段</div>'}</div>`
          : `
            <div class="mgr-section-title">新增群組</div>
            <div class="ctl-row" style="margin-top:0;margin-bottom:14px">
              <input type="text" class="input-ctl" id="mgr-new-grp-name" placeholder="輸入新群組名稱（如：華城練習、系列賽）..." maxlength="40" style="flex:1;min-width:160px" />
              <div class="mgr-color-dots">
                ${STARRED_GROUP_COLORS.map(c => `<button type="button" class="mgr-color-btn${mgrNewColor === c ? " active" : ""}" data-new-color="${c}" style="background:${c}" aria-label="群組色標 ${c}"></button>`).join("")}
              </div>
              <button type="button" class="btn btn-sm btn-indigo" id="mgr-add-grp-btn">＋ 新增群組</button>
            </div>
            <div class="mgr-section-title">現有群組（可改名、換色、調整顯示順序或刪除）</div>
            <div class="mgr-group-list">${groupRowsHtml}</div>
          `;

        mgrPanel.innerHTML = `
          <div class="mgr-modal-dialog">
            <div class="mgr-modal-head">
              <div class="mgr-head">
                <div>
                  <strong>星號路段管理系統</strong>
                  <span class="kpi-foot starred-sync-status" id="starred-mgr-status" style="margin:0 0 0 8px">${esc(mgrStatusText)}</span>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <button type="button" class="btn btn-sm" id="mgr-reset-all-btn" ${anyCustomName ? "" : "disabled"}>${resetAllConfirm ? "確定全部恢復原名？" : "全部恢復原名"}</button>
                  <button type="button" class="btn btn-sm btn-indigo" id="mgr-close-btn">完成 ✕</button>
                </div>
              </div>
              <div class="mgr-tabs">
                <button type="button" class="mgr-tab-btn${mgrTab === "segments" ? " active" : ""}" data-mgr-tab="segments">編輯路段 (${allSegs.length})</button>
                <button type="button" class="mgr-tab-btn${mgrTab === "groups" ? " active" : ""}" data-mgr-tab="groups">群組管理 (${curPrefs.groups.length})</button>
              </div>
            </div>
            ${stickyBarHtml}
            <div class="mgr-modal-body">${bodyHtml}</div>
          </div>
        `;

        const modalBody = mgrPanel.querySelector(".mgr-modal-body");
        if (modalBody && prevBodyScroll > 0) modalBody.scrollTop = prevBodyScroll;

        const closeMgrModal = () => {
          mgrOpen = false;
          resetAllConfirm = false;
          renderManagerPanel();
        };

        mgrPanel.querySelector("#mgr-close-btn")?.addEventListener("click", closeMgrModal);
        mgrPanel.querySelectorAll(".mgr-tab-btn[data-mgr-tab]").forEach(btn => {
          btn.addEventListener("click", () => {
            mgrTab = btn.dataset.mgrTab;
            renderManagerPanel();
          });
        });

        mgrPanel.querySelector("#mgr-reset-all-btn")?.addEventListener("click", () => {
          if (!resetAllConfirm) {
            resetAllConfirm = true;
            renderManagerPanel();
            return;
          }
          resetAllConfirm = false;
          const nextSegs = {};
          Object.entries(curPrefs.segments || {}).forEach(([sid, val]) => {
            const copy = { ...val };
            delete copy.custom_name;
            nextSegs[sid] = copy;
          });
          commitPrefs({ ...curPrefs, segments: nextSegs }, { rebuildMgr: true, rebuildQuick: true });
        });

        mgrPanel.querySelectorAll(".mgr-color-btn[data-new-color]").forEach(btn => {
          btn.addEventListener("click", () => {
            mgrNewColor = btn.dataset.newColor;
            renderManagerPanel();
          });
        });

        const addGroup = () => {
          const inp = mgrPanel.querySelector("#mgr-new-grp-name");
          const name = (inp?.value || "").trim().slice(0, 40);
          if (!name) return;
          const next = {
            ...curPrefs,
            groups: [
              ...curPrefs.groups,
              { id: `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`, name, color: mgrNewColor, order: curPrefs.groups.length },
            ],
          };
          commitPrefs(next, { rebuildMgr: true, rebuildQuick: true });
        };
        mgrPanel.querySelector("#mgr-add-grp-btn")?.addEventListener("click", addGroup);
        mgrPanel.querySelector("#mgr-new-grp-name")?.addEventListener("keydown", e => {
          if (e.key === "Enter") { e.preventDefault(); addGroup(); }
        });

        mgrPanel.querySelectorAll(".grp-cycle-color").forEach(btn => {
          btn.addEventListener("click", () => {
            const gid = btn.dataset.gid;
            const groups = curPrefs.groups.map(g => {
              if (g.id !== gid) return g;
              const idx = STARRED_GROUP_COLORS.indexOf(g.color);
              return { ...g, color: STARRED_GROUP_COLORS[(idx + 1) % STARRED_GROUP_COLORS.length] };
            });
            commitPrefs({ ...curPrefs, groups }, { rebuildMgr: true, rebuildQuick: true });
          });
        });

        mgrPanel.querySelectorAll(".grp-name-in").forEach(inp => {
          inp.addEventListener("change", () => {
            const gid = inp.dataset.gid;
            const name = inp.value.trim().slice(0, 40);
            if (!name) { inp.value = (curPrefs.groups.find(g => g.id === gid) || {}).name || ""; return; }
            const groups = curPrefs.groups.map(g => (g.id === gid ? { ...g, name } : g));
            commitPrefs({ ...curPrefs, groups }, { rebuildMgr: false, rebuildQuick: true });
          });
        });

        mgrPanel.querySelectorAll(".grp-move-btn").forEach(btn => {
          btn.addEventListener("click", () => {
            const gid = btn.dataset.gid;
            const dir = Number(btn.dataset.dir);
            const list = [...curPrefs.groups];
            const idx = list.findIndex(g => g.id === gid);
            const swp = idx + dir;
            if (idx < 0 || swp < 0 || swp >= list.length) return;
            [list[idx], list[swp]] = [list[swp], list[idx]];
            const groups = list.map((g, i) => ({ ...g, order: i }));
            commitPrefs({ ...curPrefs, groups }, { rebuildMgr: true, rebuildQuick: true });
          });
        });

        mgrPanel.querySelectorAll(".grp-del-btn").forEach(btn => {
          btn.addEventListener("click", () => {
            const gid = btn.dataset.gid;
            const groups = curPrefs.groups.filter(g => g.id !== gid).map((g, i) => ({ ...g, order: i }));
            if (curGroupFilter === gid) {
              curGroupFilter = "__all__";
              ssSet("gs_starred_group", curGroupFilter);
            }
            if (mgrGroupFilter === gid) mgrGroupFilter = "__all__";
            commitPrefs({ ...curPrefs, groups }, { rebuildMgr: true, rebuildQuick: true });
          });
        });

        mgrPanel.querySelector("#mgr-seg-search")?.addEventListener("input", e => {
          mgrSearch = e.target.value;
          const pos = e.target.selectionStart || mgrSearch.length;
          renderManagerPanel();
          const nextIn = mgrPanel.querySelector("#mgr-seg-search");
          if (nextIn) { nextIn.focus(); nextIn.setSelectionRange?.(pos, pos); }
        });

        mgrPanel.querySelector("#mgr-seg-grp-filter")?.addEventListener("change", e => {
          mgrGroupFilter = e.target.value;
          renderManagerPanel();
        });

        const syncBatchBtn = () => {
          const b = mgrPanel.querySelector("#mgr-batch-apply-btn");
          if (b) {
            b.disabled = mgrSelectedIds.size === 0;
            b.textContent = `套用 (${mgrSelectedIds.size})`;
          }
        };

        mgrPanel.querySelectorAll(".mgr-chk").forEach(chk => {
          chk.addEventListener("change", () => {
            if (chk.checked) mgrSelectedIds.add(chk.dataset.msid);
            else mgrSelectedIds.delete(chk.dataset.msid);
            syncBatchBtn();
          });
        });

        mgrPanel.querySelector("#mgr-sel-all-btn")?.addEventListener("click", () => {
          const allChecked = filteredMgr.length > 0 && filteredMgr.every(x => mgrSelectedIds.has(x.id));
          if (allChecked) filteredMgr.forEach(x => mgrSelectedIds.delete(x.id));
          else filteredMgr.forEach(x => mgrSelectedIds.add(x.id));
          renderManagerPanel();
        });

        mgrPanel.querySelector("#mgr-batch-apply-btn")?.addEventListener("click", () => {
          const gid = mgrPanel.querySelector("#mgr-batch-grp")?.value || "";
          const nextSegs = { ...curPrefs.segments };
          mgrSelectedIds.forEach(sid => {
            nextSegs[sid] = { ...(nextSegs[sid] || {}), group_id: gid };
          });
          mgrSelectedIds.clear();
          commitPrefs({ ...curPrefs, segments: nextSegs }, { rebuildMgr: true, rebuildQuick: true });
        });

        mgrPanel.querySelectorAll(".mgr-extra-btn").forEach(btn => {
          btn.addEventListener("click", () => {
            const sid = btn.dataset.msid;
            if (mgrExpandedTargets.has(sid)) mgrExpandedTargets.delete(sid);
            else mgrExpandedTargets.add(sid);
            renderManagerPanel();
          });
        });

        bindSegPrefControls(mgrPanel, { fromQuick: false });
      };

      const refreshStarredWorkspace = ({ rebuildMgr = true, rebuildQuick = true } = {}) => {
        const st = getSegState();
        renderStarredKpis(st);
        renderGroupPills(st);
        renderStarredSelect(st);
        if (rebuildQuick) renderQuickEditPanel(st);
        renderStarredDetail(st);
        renderStarredOverview(st);
        if (rebuildMgr) renderManagerPanel();
      };

      if (selEl) {
        selEl.addEventListener("change", () => {
          curStarredId = selEl.value;
          openAttKey = null;
          ssSet("gs_starred_id", curStarredId);
          const st = getSegState();
          renderQuickEditPanel(st);
          renderStarredDetail(st);
          renderStarredOverview(st);
        });
      }
      mgrPanel?.addEventListener("click", e => {
        if (e.target === mgrPanel) {
          mgrOpen = false;
          resetAllConfirm = false;
          renderManagerPanel();
        }
      });
      document.addEventListener("keydown", e => {
        if (e.key === "Escape" && mgrOpen) {
          mgrOpen = false;
          resetAllConfirm = false;
          renderManagerPanel();
        }
      });
      metricBtns.forEach(btn => {
        btn.addEventListener("click", () => {
          curMetric = btn.dataset.metric;
          ssSet("gs_starred_metric", curMetric);
          renderStarredDetail(getSegState(), { metricOnly: true });
        });
      });
      refreshStarredWorkspace({ rebuildMgr: true, rebuildQuick: true });
    }

    el.querySelector("#hist-year")?.addEventListener("change", e => { HIST_YEAR = e.target.value; HIST_PAGE = 1; saveHistoryState(); renderHistoryList(); });
    el.querySelector("#hist-month")?.addEventListener("change", e => { HIST_MONTH = e.target.value; HIST_PAGE = 1; saveHistoryState(); renderHistoryList(); });
    el.querySelector("#hist-q")?.addEventListener("input", e => { HIST_QUERY = e.target.value; HIST_PAGE = 1; saveHistoryState(); renderHistoryList(); });
    el.querySelector("#hist-cur-month")?.addEventListener("click", () => {
      HIST_YEAR = CUR_YEAR; HIST_MONTH = CUR_MONTH; HIST_QUERY = ""; HIST_PAGE = 1;
      saveHistoryState();
      el.querySelector("#hist-year").value = CUR_YEAR;
      el.querySelector("#hist-month").value = CUR_MONTH;
      el.querySelector("#hist-q").value = "";
      renderHistoryList();
    });
    el.querySelector("#hist-reset")?.addEventListener("click", () => {
      HIST_YEAR = ""; HIST_MONTH = ""; HIST_QUERY = ""; HIST_PAGE = 1;
      saveHistoryState();
      el.querySelector("#hist-year").value = "";
      el.querySelector("#hist-month").value = "";
      el.querySelector("#hist-q").value = "";
      renderHistoryList();
    });
  }

  /* ---------------- Page 3: Health (with Level-2 Sub-Tabs) ---------------- */
  function renderHealthPage() {
    const el = document.getElementById("page-health");
    if (!el) return;
    const g = DATA.garmin;
    const sl30 = g.sleep.summary_30d;
    const thisM = g.sleep.this_month;
    const prevM = g.sleep.prev_month;
    const rec = g.recovery_30d_summary;
    const sleepDiff = (thisM.stats && prevM.stats) ? (thisM.stats.avg_hours - prevM.stats.avg_hours).toFixed(2) : null;
    const stageTotal = sl30 ? (sl30.deep_h + sl30.rem_h + sl30.light_h) : 0;
    const pct = x => stageTotal > 0 ? (x / stageTotal * 100).toFixed(1) : "0";
    const weightLatest = g.weight.length ? g.weight[g.weight.length - 1] : null;
    const vo2List = Array.isArray(g.vo2_max) ? g.vo2_max : [];
    const vo2Latest = vo2List.length ? vo2List[vo2List.length - 1] : null;
    const fa = g.fitness_age;

    const vo2Sports = [...new Set(vo2List.map(v => v.sport).filter(Boolean))];
    const vo2Palette = ["#00b4d8", "#10b981", "#f59e0b", "#818cf8"];
    let vo2ChartHtml = `<div class="empty-note">尚無資料</div>`;
    let vo2SubMeta = "";
    if (vo2List.length) {
      const vo2Vals = vo2List.map(v => Number(v.value));
      const vo2Min = Math.min(...vo2Vals), vo2Max = Math.max(...vo2Vals);
      vo2SubMeta = `（共 ${vo2List.length} 筆 ｜ 區間 ${vo2Min}–${vo2Max}）`;
      if (vo2Sports.length <= 1) {
        const vo2Items = vo2List.map(v => ({
          date: v.date,
          label: v.date.slice(2, 7),
          sport: v.sport || "VO2",
          value: v.value,
        }));
        vo2ChartHtml = renderLineChart("chart-vo2", vo2Items, [
          { key: "value", label: vo2Sports[0] || "VO2 Max", color: "#00b4d8" },
        ], "", {
          tipFormatter: d => `${d.date}（${d.sport}）：VO2 Max ${d.value}`,
        });
      } else {
        const dateMap = new Map();
        vo2List.forEach(v => {
          if (!dateMap.has(v.date)) dateMap.set(v.date, { date: v.date, label: v.date.slice(2, 7) });
          dateMap.get(v.date)[v.sport] = v.value;
        });
        const vo2Items = [...dateMap.values()].sort((a, b) => a.date.localeCompare(b.date));
        const vo2Series = vo2Sports.map((sp, i) => ({
          key: sp,
          label: sp,
          color: vo2Palette[i % vo2Palette.length],
        }));
        vo2ChartHtml = renderLineChart("chart-vo2", vo2Items, vo2Series, "");
      }
    }

    const sleepDonutItems = sl30 ? [
      { label: "深睡 Deep", pct: Number(pct(sl30.deep_h)), color: "#4f46e5", tip: `深睡：平均 ${sl30.deep_h} hr（${pct(sl30.deep_h)}%）` },
      { label: "快速動眼 REM", pct: Number(pct(sl30.rem_h)), color: "#ea580c", tip: `REM：平均 ${sl30.rem_h} hr（${pct(sl30.rem_h)}%）` },
      { label: "淺睡 Light", pct: Number(pct(sl30.light_h)), color: "#0284c7", tip: `淺睡：平均 ${sl30.light_h} hr（${pct(sl30.light_h)}%）` },
    ] : [];
    const sleepDeltaBadge = sleepDiff !== null
      ? `<span class="badge ${Number(sleepDiff) >= 0 ? "badge-green" : "badge-rose"}">${Number(sleepDiff) >= 0 ? "↑ +" : "↓ "}${sleepDiff} hr</span>`
      : "";

    el.innerHTML = `
      <div id="sub-hl-sleep" class="subpanel active">
        <div class="grid-4">
          <div class="card card-accent">
            <div class="kpi-head">
              <span class="kpi-ico-chip">${ico("moon")}</span>
              <div class="kpi-label">近 30 天平均睡眠</div>
            </div>
            <div class="kpi-val">${sl30 ? fmtVal(sl30.avg_hours, "hr") : fmtVal(null)}</div>
            <div class="kpi-foot">${sl30 ? `共 ${sl30.nights} 晚 · 平均分數 ${sl30.avg_score ?? "尚無"}` : "尚無資料"}</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-indigo">${ico("calendar")}</span>
              <div class="kpi-label">本月 vs 上月睡眠</div>
            </div>
            <div class="kpi-val">${thisM.stats ? fmtVal(thisM.stats.avg_hours, "hr") : fmtVal(null)}</div>
            <div class="kpi-foot">${sleepDeltaBadge} ${prevM.stats ? `上月 ${prevM.stats.avg_hours} hr` : "上月尚無資料"}</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-green">${ico("heart-pulse")}</span>
              <div class="kpi-label">近 30 天 HRV</div>
            </div>
            <div class="kpi-val" style="color:var(--green)">${fmtVal(rec.avg_hrv, "ms")}</div>
            <div class="kpi-foot">最新 ${rec.latest_hrv ?? "—"} ms${rec.latest_hrv_status ? ` (${esc(rec.latest_hrv_status)})` : ""} · 靜心 ${rec.avg_resting_hr ?? "—"} bpm</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-garmin">✦</span>
              <div class="kpi-label">日均步數與壓力</div>
            </div>
            <div class="kpi-val">${rec.avg_steps !== null ? rec.avg_steps.toLocaleString() : '<span style="color:var(--muted)">尚無資料</span>'}<span class="kpi-unit">${rec.avg_steps !== null ? "步" : ""}</span></div>
            <div class="kpi-foot">近 30 天平均壓力：${rec.avg_stress ?? "尚無資料"}</div>
          </div>
        </div>

        <div class="grid-2-asym" style="margin-top:16px">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">每晚睡眠時數（近 30 天）</div>
              <span class="section-sub">${esc(g.range_30d)}</span>
            </div>
            ${renderBarChart("chart-sleep-h", g.days_30, {
              valueKey: "sleep_h", labelKey: "label",
              color: d => (d.sleep_h || 0) >= 7 ? "#0d9488" : (d.sleep_h || 0) >= 6 ? "#4f46e5" : "#d97706",
              unit: "小時",
              tipFormatter: d => `${d.date}：${d.sleep_h ?? "無"} 小時（分數 ${d.sleep_score ?? "無"}）`,
            })}
          </div>
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">睡眠階段平均組成</div>
              <span class="section-sub">近 30 天</span>
            </div>
            ${sl30 ? renderDonutBreakdown("donut-sleep-stages", sleepDonutItems, "平均睡眠", `${sl30.avg_hours}h`, `分數 ${sl30.avg_score ?? "—"}`) : `<div class="empty-note">尚無資料</div>`}
          </div>
        </div>

        <div class="card" style="margin-top:16px">
          <div class="chart-head-row">
            <div class="kpi-label">睡眠分數趨勢（近 30 天）</div>
            <div class="chart-series-legend"><span><span class="cat-bar-dot" style="background:#0284c7"></span>睡眠分數</span></div>
          </div>
          ${renderLineChart("chart-sleep-score", g.days_30, [{ key: "sleep_score", label: "分數", color: "#0284c7" }], "分")}
        </div>
      </div>

      <div id="sub-hl-recovery" class="subpanel">
        ${g.epoc_summary ? `
          <div class="grid-3">
            <div class="card card-accent">
              <div class="kpi-head">
                <span class="kpi-ico-chip">${ico("heart-pulse")}</span>
                <div class="kpi-label">近 7 天 EPOC 總負荷</div>
              </div>
              <div class="kpi-val">${g.epoc_summary.load_7d}</div>
              <div class="kpi-foot">28 天總計 ${g.epoc_summary.load_28d} · 週均 ${g.epoc_summary.weekly_avg_28d}</div>
            </div>
            <div class="card">
              <div class="kpi-head">
                <span class="kpi-ico-chip tint-green">⚖</span>
                <div class="kpi-label">急慢性負荷比（ACWR）</div>
              </div>
              <div class="kpi-val" style="color:${g.epoc_summary.acwr !== null ? (g.epoc_summary.acwr > 1.5 ? "var(--rose)" : g.epoc_summary.acwr >= 0.8 ? "var(--green)" : "var(--amber)") : "var(--muted)"}">${g.epoc_summary.acwr ?? "—"}</div>
              <div class="kpi-foot">建議甜區 0.80–1.30（7日負荷 ÷ 28日週均）</div>
            </div>
            <div class="card">
              <div class="kpi-head">
                <span class="kpi-ico-chip tint-amber">⚡</span>
                <div class="kpi-label">最新單日 EPOC 負荷</div>
              </div>
              <div class="kpi-val" style="color:var(--amber)">${g.epoc_summary.latest_epoc ?? "—"}</div>
              <div class="kpi-foot">${esc(g.epoc_summary.latest_date || "—")}${g.epoc_summary.latest_te_lbl ? ` · ${esc(fmtTeLabel(g.epoc_summary.latest_te_lbl))}` : ""}</div>
            </div>
          </div>
          <div class="grid-2" style="margin-top:16px">
            <div class="card">
              <div class="chart-head-row">
                <div class="kpi-label">每日運動負荷 EPOC（近 30 天）</div>
              </div>
              ${renderBarChart("chart-epoc-30d", g.days_30, {
                valueKey: "epoc", labelKey: "label",
                color: d => (d.epoc || 0) >= 200 ? "#e11d48" : (d.epoc || 0) >= 100 ? "#d97706" : "#0284c7",
                unit: "EPOC",
                tipFormatter: d => `${d.date}：EPOC ${d.epoc ?? 0}（近7日累積 ${d.epoc_7d ?? 0}）`,
              })}
            </div>
            <div class="card">
              <div class="chart-head-row">
                <div class="kpi-label">7 日滾動累積負荷 EPOC</div>
                <div class="chart-series-legend"><span><span class="cat-bar-dot" style="background:#7c3aed"></span>7日負荷</span></div>
              </div>
              ${renderLineChart("chart-epoc-7d", g.days_30, [{ key: "epoc_7d", label: "7日負荷", color: "#7c3aed" }], "EPOC")}
            </div>
          </div>
        ` : ""}
        <div class="grid-2" style="margin-top:16px">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">夜間平均 HRV 與靜止心率</div>
              <div class="chart-series-legend">
                <span><span class="cat-bar-dot" style="background:#059669"></span>HRV (ms)</span>
                <span><span class="cat-bar-dot" style="background:#e11d48"></span>靜止心率</span>
              </div>
            </div>
            ${renderLineChart("chart-hrv", g.days_30, [
              { key: "hrv", label: "HRV", color: "#059669" },
              { key: "resting_hr", label: "靜止心率", color: "#e11d48" },
            ], "")}
          </div>
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">Body Battery 每日最高／最低</div>
              <div class="chart-series-legend">
                <span><span class="cat-bar-dot" style="background:#0284c7"></span>最高</span>
                <span><span class="cat-bar-dot" style="background:#d97706"></span>最低</span>
              </div>
            </div>
            ${renderLineChart("chart-bb", g.days_30, [
              { key: "bb_high", label: "最高", color: "#0284c7" },
              { key: "bb_low", label: "最低", color: "#d97706" },
            ], "")}
          </div>
        </div>
        <div class="card" style="margin-top:16px">
          <div class="chart-head-row">
            <div class="kpi-label">每日壓力分數趨勢（近 30 天）</div>
            <div class="chart-series-legend"><span><span class="cat-bar-dot" style="background:#ea580c"></span>平均壓力</span></div>
          </div>
          ${renderLineChart("chart-stress", g.days_30, [{ key: "stress", label: "壓力", color: "#ea580c" }], "分")}
        </div>
      </div>

      <div id="sub-hl-body" class="subpanel">
        <div class="grid-3">
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-indigo">⚖</span>
              <div class="kpi-label">體重與體脂（最新）</div>
            </div>
            <div class="kpi-val">${weightLatest ? fmtVal(weightLatest.kg, "kg") : fmtVal(null)}</div>
            <div class="kpi-foot">${weightLatest ? `${esc(weightLatest.date)} · BMI ${weightLatest.bmi ?? "—"} · 體脂 ${weightLatest.body_fat_pct ?? "—"}%` : "尚無資料"}</div>
          </div>
          <div class="card card-accent">
            <div class="kpi-head">
              <span class="kpi-ico-chip">${ico("heart-pulse")}</span>
              <div class="kpi-label">VO2 Max 最大攝氧量</div>
            </div>
            <div class="kpi-val">${vo2Latest ? fmtVal(vo2Latest.value, "") : fmtVal(null)}</div>
            <div class="kpi-foot">${vo2Latest ? `${esc(vo2Latest.date)} · ${esc(vo2Latest.sport)}（共 ${g.vo2_max.length} 筆）` : "尚無資料"}</div>
          </div>
          <div class="card">
            <div class="kpi-head">
              <span class="kpi-ico-chip tint-green">✦</span>
              <div class="kpi-label">Garmin 體能年齡</div>
            </div>
            <div class="kpi-val" style="color:var(--green)">${fa && fa.fitness_age !== null ? fmtVal(fa.fitness_age, "歲") : fmtVal(null)}</div>
            <div class="kpi-foot">${fa ? `實際年齡 ${fa.chronological_age ?? "—"} 歲 · 目標 ${fa.achievable_age ?? "—"} 歲` : "尚無資料"}</div>
          </div>
        </div>
        <div class="grid-2" style="margin-top:16px">
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">VO2 Max 歷史趨勢</div>
              <span class="section-sub">${esc(vo2SubMeta)}</span>
            </div>
            ${vo2ChartHtml}
            ${vo2List.length ? `<div class="vo2-match" id="vo2-strava-match"></div>` : ""}
          </div>
          <div class="card">
            <div class="chart-head-row">
              <div class="kpi-label">每日步數趨勢（近 30 天）</div>
              <span class="section-sub">達標綠 · 一般藍</span>
            </div>
            ${renderBarChart("chart-steps", g.days_30, {
              valueKey: "steps", labelKey: "label",
              color: d => (d.steps || 0) >= (d.step_goal || 8000) ? "#0d9488" : "#0284c7",
              unit: "步",
              tipFormatter: d => `${d.date}：${(d.steps ?? 0).toLocaleString()} 步（目標 ${(d.step_goal ?? 0).toLocaleString()}）`,
            })}
          </div>
        </div>
      </div>
    `;
    bindChartTips(el);
    if (vo2List.length) {
      const vo2Wrap = el.querySelector("#chart-vo2");
      const matchEl = el.querySelector("#vo2-strava-match");
      let lastMatchedDate = "";
      const renderVo2Match = dIso => {
        if (!matchEl || !dIso || dIso === lastMatchedDate) return;
        lastMatchedDate = dIso;
        ssSet("gs_vo2_date", dIso);
        const acts = (DATA.strava && DATA.strava.calendar_by_date && DATA.strava.calendar_by_date[dIso]) || [];
        const itemsHtml = acts.length
          ? acts.map(a => `
              <div class="vo2-match-item">
                <div class="vo2-match-row">
                  <span class="badge badge-strava">${esc(a.type)}</span>
                  <span>${actLink(a)}${fitLink(a)}</span>
                </div>
                <div class="vo2-match-meta">${a.distance_km} km · ${esc(a.moving_time)} · 爬升 ${a.elevation_gain_m} m${a.avg_hr ? ` · ${Math.round(a.avg_hr)} bpm` : ""}${a.avg_watts ? ` · ${Math.round(a.avg_watts)} W` : ""}</div>
              </div>`).join("")
          : `<div class="vo2-match-meta">${esc(dIso)}：當日無對應 Strava 運動紀錄</div>`;

        matchEl.innerHTML = `
          ${itemsHtml}
          <div class="vo2-match-actions">
            <button type="button" class="btn btn-sm" id="vo2-jump-cal">${ico("calendar", "ico ico-sm")} 在日曆中檢視</button>
            ${acts.length ? `<button type="button" class="btn btn-sm" id="vo2-jump-hist">${ico("bike", "ico ico-sm")} 在活動清單中檢視</button>` : ""}
          </div>
        `;
        matchEl.querySelector("#vo2-jump-cal")?.addEventListener("click", () => jumpToCalendarDate(dIso, "health"));
        matchEl.querySelector("#vo2-jump-hist")?.addEventListener("click", () => {
          saveScrollNow("health");
          ssSet("gs_subtab_sport", "sp-history");
          ssSet("gs_hist_year", dIso.slice(0, 4));
          ssSet("gs_hist_month", dIso.slice(5, 7));
          ssSet("gs_hist_q", dIso);
          ssSet("gs_hist_page", "1");
          ssSet("gs_scroll_sport_sp-history", 0);
          location.href = "sport.html";
        });
      };

      if (vo2Wrap) {
        vo2Wrap._onSelect = (_idx, dIso) => {
          if (dIso) renderVo2Match(dIso);
        };
      }
      const savedVo2Date = ssGet("gs_vo2_date");
      const ptsEls = vo2Wrap ? [...vo2Wrap.querySelectorAll(".svg-pt")] : [];
      const matchPtIdx = savedVo2Date ? ptsEls.findIndex(p => p.dataset.date === savedVo2Date) : -1;
      const initPtIdx = matchPtIdx >= 0 ? matchPtIdx : Math.max(0, ptsEls.length - 1);
      if (vo2Wrap && typeof vo2Wrap._activateIdx === "function" && ptsEls.length) {
        vo2Wrap._activateIdx(initPtIdx);
      } else {
        const fallbackDate = (savedVo2Date && vo2List.some(v => v.date === savedVo2Date))
          ? savedVo2Date
          : vo2List[vo2List.length - 1].date;
        renderVo2Match(fallbackDate);
      }
    }
    bindSubtabs(el, [
      { id: "hl-sleep", label: "睡眠分析" },
      { id: "hl-recovery", label: "恢復與壓力" },
      { id: "hl-body", label: "步數與身體組成" },
    ]);
  }

  /* ---------------- Page 4: Sync & Completeness ---------------- */
  let SERVER_LIVE = false;
  let SYNC_BUSY = false;
  let SYNC_LOG = "";
  let AUTO_SYNC = null;
  let _POLL_TIMER = null;

  function fmtSec(sec) {
    const s = Math.max(0, Number(sec || 0));
    const m = Math.floor(s / 60), r = s % 60;
    return `${m} 分 ${String(r).padStart(2, "0")} 秒`;
  }

  function updateHeaderSyncBtn() {
    const hb = document.getElementById("hdr-sync-btn");
    if (!hb) return;
    let label = "同步";
    let icon = "refresh-cw";
    if (SYNC_BUSY || (AUTO_SYNC && AUTO_SYNC.state === "running")) {
      label = "同步中…";
    } else if (AUTO_SYNC && AUTO_SYNC.state === "waiting_window") {
      label = "排程中";
    }
    hb.innerHTML = `${ico(icon)}<span>${label}</span>`;
  }

  function scheduleAutoPoll() {
    if (_POLL_TIMER) { clearTimeout(_POLL_TIMER); _POLL_TIMER = null; }
    if (!SERVER_LIVE || !AUTO_SYNC || !AUTO_SYNC.active) return;
    _POLL_TIMER = setTimeout(async () => {
      try {
        const r = await fetch("/api/status", { cache: "no-store" });
        if (r.ok) {
          const j = await r.json();
          if (j.completeness) DATA.completeness = j.completeness;
          if (j.auto_sync) {
            const prevBatches = AUTO_SYNC.batches_completed || 0;
            const prevState = AUTO_SYNC.state;
            AUTO_SYNC = j.auto_sync;
            if ((AUTO_SYNC.batches_completed || 0) > prevBatches || (prevState === "running" && AUTO_SYNC.state === "completed")) {
              const pr = await fetch("/api/payload", { cache: "no-store" });
              if (pr.ok) {
                const pj = await pr.json();
                if (pj.payload) {
                  Object.assign(DATA, pj.payload);
                  renderMeta();
                  renderSyncPage();
                  scheduleAutoPoll();
                  return;
                }
              }
            }
          }
          renderSyncPage();
        }
      } catch (_) {}
      scheduleAutoPoll();
    }, 3000);
  }

  function setSyncBusy(busy, msg) {
    SYNC_BUSY = busy;
    if (msg !== undefined) SYNC_LOG = msg;
    renderSyncPage();
    updateHeaderSyncBtn();
  }

  async function detectServerMode(autoStartIfRequested = false) {
    if (location.protocol === "file:") {
      renderSyncPage();
      updateHeaderSyncBtn();
      return false;
    }
    try {
      const r = await fetch("/api/status", { cache: "no-store" });
      if (!r.ok) return false;
      const j = await r.json();
      SERVER_LIVE = Boolean(j && j.server_mode);
      if (j && j.completeness) DATA.completeness = j.completeness;
      if (j && j.auto_sync) AUTO_SYNC = j.auto_sync;
    } catch (_) {
      SERVER_LIVE = false;
    }
    renderSyncPage();
    updateHeaderSyncBtn();
    scheduleAutoPoll();
    if (autoStartIfRequested && SERVER_LIVE && !SYNC_BUSY && !(AUTO_SYNC && AUTO_SYNC.active)) {
      runSyncApi("/api/sync/smart", {}, "同步");
    }
    return SERVER_LIVE;
  }

  async function runSyncApi(endpoint, body, label) {
    if (!SERVER_LIVE) {
      SYNC_LOG = "目前為靜態檢視模式；請雙擊 dashboard/啟動儀錶板.bat 或執行 python dashboard/serve.py 後開啟網頁即可一鍵同步。";
      renderSyncPage();
      return;
    }
    setSyncBusy(true, `正在執行「${label}」...`);
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
      const res = await resp.json();
      if (!resp.ok || res.ok === false) {
        setSyncBusy(false, `失敗：${res.error || resp.statusText}`);
        return;
      }
      if (res.auto_sync) AUTO_SYNC = res.auto_sync;
      if (res.payload) {
        Object.assign(DATA, res.payload);
        renderMeta();
      } else if (res.completeness) {
        DATA.completeness = res.completeness;
      }
      setSyncBusy(false, res.message || `「${label}」完成！`);
      scheduleAutoPoll();
    } catch (err) {
      setSyncBusy(false, `連線錯誤：${err.message}`);
    }
  }

  function renderSyncPage() {
    const el = document.getElementById("page-sync");
    if (!el) return;
    const prevTop = getDocScrollY();
    const comp = DATA.completeness || {};
    const sc = comp.strava || {};
    const gc = comp.garmin || {};
    const rl = sc.rate_limit || {};
    const as = AUTO_SYNC || { state: "idle", phase: "待命中", logs: [] };
    const isBusy = Boolean(SYNC_BUSY || as.state === "running");
    const disabledAttr = isBusy ? "disabled" : "";
    const allComplete = (sc.details_missing === 0) && sc.full_history_synced && ((gc.total_error_chunks || 0) === 0) && ((gc.daily_details_missing || 0) === 0);

    let statusBadge = allComplete
      ? `<span class="badge badge-green">本機資料完整</span>`
      : (sc.details_missing > 0
        ? `<span class="badge badge-amber">尚缺 ${sc.details_missing} 筆 Strava 詳情</span>`
        : ((gc.daily_details_missing || 0) > 0
          ? `<span class="badge badge-amber">尚缺 ${gc.daily_details_missing} 筆 Garmin 逐日明細</span>`
          : ((gc.total_error_chunks || 0) > 0
            ? `<span class="badge badge-rose">Garmin 錯誤區塊 ${gc.total_error_chunks} 個</span>`
            : `<span class="badge badge-green">Strava 詳情已齊全</span>`)));
    if (as.state === "running") {
      statusBadge = `<span class="badge badge-strava">同步中</span>`;
    } else if (as.state === "waiting_window") {
      statusBadge = `<span class="badge badge-amber">排程倒數（${fmtSec(as.wait_seconds_remaining)}）</span>`;
    } else if (as.state === "completed") {
      statusBadge = `<span class="badge badge-green">全部同步完成</span>`;
    } else if (as.state === "error") {
      statusBadge = `<span class="badge" style="background:rgba(244,63,94,0.2);color:#fb7185">錯誤</span>`;
    }

    const gCats = gc.categories || [];
    const garminRows = gCats.map(c => `
      <tr>
        <td>${esc(c.label)}</td>
        <td class="num">${c.valid_days}${c.span_days ? ` / ${c.span_days}` : ""}</td>
        <td class="num">${c.recent_30_valid !== null ? `${c.recent_30_valid}/30` : "—"}</td>
        <td>${esc(c.latest || "—")}</td>
        <td class="num">${c.error_chunks > 0 ? `<span style="color:var(--rose)">${c.error_chunks}</span>` : "0"}</td>
      </tr>`).join("");

    const missingPreview = (sc.missing_details_preview || []).slice(0, 10);
    const missingListHtml = missingPreview.length
      ? missingPreview.map(a =>
          `<div style="display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--border);font-size:0.82rem">
             <span>${esc(a.date)} <span class="badge badge-strava">${esc(a.type)}</span> ${actLink(a)}${fitLink(a)}</span>
             <span style="color:var(--muted);white-space:nowrap">${a.distance_km} km</span>
           </div>`).join("")
      : `<div class="kpi-foot" style="color:var(--green)">所有已同步活動皆已有 detail.json</div>`;

    const logLines = (as.active || (as.logs && as.logs.length)) ? as.logs.slice(-4).join("\n") : "";
    const combinedLog = [SYNC_LOG, logLines].filter(Boolean).join("\n");

    el.innerHTML = `
      <div class="grid-4" style="margin-bottom:16px">
        <div class="card card-accent">
          <div class="kpi-head">
            <span class="kpi-ico-chip">${ico("database")}</span>
            <div class="kpi-label">Strava 詳情覆蓋</div>
          </div>
          <div class="kpi-val">${sc.details_pct ?? 0}<span class="kpi-unit">%</span></div>
          <div class="kpi-foot">${sc.details_cached ?? 0} / ${sc.cached_activities ?? 0} 筆已快取</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-strava">⚡</span>
            <div class="kpi-label">Strava 15分額度</div>
          </div>
          <div class="kpi-val">${rl.read_15m_remaining ?? "—"}<span class="kpi-unit">/ ${rl.read_15m_limit ?? 100}</span></div>
          <div class="kpi-foot">今日剩餘 ${rl.read_day_remaining ?? "—"} / ${rl.read_day_limit ?? 1000}</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-garmin">${ico("heart-pulse")}</span>
            <div class="kpi-label">Garmin 快取檔案</div>
          </div>
          <div class="kpi-val">${gc.total_chunk_files ?? 0}<span class="kpi-unit">檔</span></div>
          <div class="kpi-foot">${gc.earliest_date || "—"} ~ ${gc.latest_date || "—"}</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip ${(gc.total_error_chunks || 0) > 0 ? "tint-amber" : "tint-green"}">✓</span>
            <div class="kpi-label">錯誤與狀態</div>
          </div>
          <div class="kpi-val" style="color:${(gc.total_error_chunks || 0) > 0 ? "var(--rose)" : "var(--green)"}">${gc.total_error_chunks ?? 0}<span class="kpi-unit">錯誤</span></div>
          <div class="kpi-foot">${SERVER_LIVE ? "本機互動模式連線中" : "靜態檢視模式"}</div>
        </div>
      </div>

      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <span class="badge ${SERVER_LIVE ? "badge-green" : "badge-amber"}">${SERVER_LIVE ? "互動模式" : "靜態檢視"}</span>
              ${statusBadge}
              <span class="section-sub">檢查於 ${esc(comp.checked_at || DATA.generated_at)}</span>
            </div>
            <div class="kpi-foot" style="margin-top:4px">
              Strava 詳情快取 <strong>${sc.details_cached ?? 0}/${sc.cached_activities ?? 0}</strong>（尚缺 ${sc.details_missing ?? 0} 筆）
            </div>
          </div>
          <div style="min-width:96px;min-height:38px;display:flex;justify-content:flex-end;align-items:center">
            ${SERVER_LIVE ? (as.active
              ? `<button class="btn" id="btn-auto-stop" style="border-color:rgba(225,29,72,0.45);color:var(--rose)">${ico("pause")} 暫停</button>`
              : `<button class="btn btn-indigo" id="btn-smart-sync" ${disabledAttr}>${ico("refresh-cw")} 同步</button>`) : ""}
          </div>
        </div>
        <div class="prog-track"><div class="prog-fill" style="width:${sc.details_pct ?? 0}%;background:${sc.details_pct === 100 ? "var(--teal)" : "var(--strava)"}"></div></div>
        ${combinedLog ? `<div class="sync-log">${esc(combinedLog)}</div>` : ""}

        <details style="margin-top:14px">
          <summary style="cursor:pointer;font-weight:600;font-size:0.84rem;color:var(--text)"><span>展開完整度明細（Garmin ${gCats.length} 類 / Strava 尚缺清單）</span><span style="color:var(--muted);font-size:0.76rem">點擊展開 ▾</span></summary>
          <div style="margin-top:12px">
            <div class="table-wrap">
              <table>
                <thead><tr><th>類別</th><th class="num">有紀錄天數</th><th class="num">近30天</th><th>最新日期</th><th class="num">錯誤</th></tr></thead>
                <tbody>${garminRows}</tbody>
              </table>
            </div>
            <div class="kpi-label" style="margin-top:14px">尚缺 Strava detail.json 預覽（前 ${missingPreview.length} 筆，共缺 ${sc.details_missing ?? 0} 筆）</div>
            ${missingListHtml}
          </div>
        </details>
      </div>
    `;

    el.querySelector("#btn-smart-sync")?.addEventListener("click", () => runSyncApi("/api/sync/smart", {}, "同步"));
    el.querySelector("#btn-auto-stop")?.addEventListener("click", () => runSyncApi("/api/auto_sync/stop", {}, "暫停"));
    updateHeaderSyncBtn();
    if (prevTop > 0) setDocScrollY(prevTop, false);
  }

  /* ---------------- Shared Init ---------------- */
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

  function init() {
    const pageKey = document.body.dataset.page || "calendar";
    initTheme();
    initBottomDockGuard();
    renderMeta();

    document.querySelectorAll("[data-nav]").forEach(link => {
      link.classList.toggle("active", link.dataset.nav === pageKey);
      link.addEventListener("click", () => saveScrollNow(pageKey));
    });

    document.getElementById("hdr-sync-btn")?.addEventListener("click", () => {
      saveScrollNow(pageKey);
      if (pageKey === "sync") {
        if (!SYNC_BUSY && !(AUTO_SYNC && AUTO_SYNC.active)) {
          runSyncApi("/api/sync/smart", {}, "同步");
        }
      } else {
        location.href = "sync.html?start_sync=1";
      }
    });

    if (pageKey === "calendar") renderCalendarPage();
    if (pageKey === "sport") renderSportPage();
    if (pageKey === "health") renderHealthPage();
    if (pageKey === "sync") renderSyncPage();

    restoreScrollNow(pageKey, ACTIVE_SUBTAB);
    let scrollTimer = null;
    let userScrolled = false;
    const onScroll = () => {
      userScrolled = true;
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        saveScrollNow(pageKey);
      }, 80);
    };
    window.addEventListener?.("scroll", onScroll, { passive: true });
    document.getElementById("app-shell")?.addEventListener("scroll", onScroll, { passive: true });
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!userScrolled) restoreScrollNow(pageKey, ACTIVE_SUBTAB);
      });
    }
    window.addEventListener?.("pagehide", () => saveScrollNow(pageKey));
    window.addEventListener?.("beforeunload", () => saveScrollNow(pageKey));

    const params = new URLSearchParams(location.search || "");
    const shouldStart = pageKey === "sync" && params.get("start_sync") === "1";
    detectServerMode(shouldStart);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
