/* SVG 圖表模組：平滑面積折線圖、圓角長條圖、互動圓環圖與多圖同步游標 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc } = GS.core;

  function fmtAvgVal(avg, unit) {
    if (avg === null || avg === undefined || Number.isNaN(avg)) return "—";
    if (unit === "步" || unit === "kcal" || unit === "EPOC" || unit === "m/h") {
      return Math.round(avg).toLocaleString();
    }
    if (unit === "小時" || unit === "分") return avg.toFixed(2);
    return avg.toFixed(1);
  }

  function buildSeriesAvgText(items, seriesList, unit, opts) {
    if (opts && typeof opts.avgFormatter === "function") {
      return opts.avgFormatter(items, seriesList);
    }
    const parts = [];
    let maxN = 0;
    (seriesList || []).forEach(s => {
      const vals = (items || [])
        .map(d => d[s.key])
        .filter(v => v !== null && v !== undefined && v !== "" && !Number.isNaN(Number(v)))
        .map(Number);
      if (!vals.length) return;
      if (vals.length > maxN) maxN = vals.length;
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const uStr = unit ? ` ${unit}` : "";
      parts.push(`${seriesList.length > 1 ? `${s.label} ` : ""}${fmtAvgVal(avg, unit)}${uStr}`);
    });
    if (!parts.length) return "點選或左右拖曳圖表查看數值";
    const head = seriesList.length === 1 && seriesList[0].label
      ? `平均 ${seriesList[0].label}：`
      : "平均：";
    return `${head}${parts.join(" ｜ ")}`;
  }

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

  function collectRefLines(opts) {
    const out = [];
    (Array.isArray(opts?.refLines) ? opts.refLines : []).forEach(r => {
      if (r && r.value !== null && r.value !== undefined && !Number.isNaN(Number(r.value))) {
        out.push({ value: Number(r.value), label: r.label || "", color: r.color || "#10b981", dash: r.dash || "4 3", align: r.align === "start" ? "start" : "end" });
      }
    });
    const t = opts?.targetLine;
    if (t && t.value !== null && t.value !== undefined && !Number.isNaN(Number(t.value))) {
      out.push({ value: Number(t.value), label: t.label || "目標", color: t.color || "#10b981", dash: "4 3", align: "end" });
    }
    return out;
  }

  function buildRefLinesSvg(refLines, mapY, padL, W, padR, padT, ch) {
    if (!refLines.length) return "";
    const used = { start: [], end: [] };
    return refLines.map(r => {
      const ry = mapY(r.value);
      let ly = Math.max(padT + 9, Math.min(padT + ch - 3, ry - 4));
      for (const py of used[r.align]) {
        if (Math.abs(ly - py) < 11) {
          const alt = ry + 11 <= padT + ch - 3 ? ry + 11 : py - 11;
          ly = Math.max(padT + 9, Math.min(padT + ch - 3, alt));
        }
      }
      used[r.align].push(ly);
      const tx = r.align === "start" ? padL + 4 : W - padR - 2;
      const anchor = r.align === "start" ? "start" : "end";
      const line = `<line x1="${padL}" y1="${ry.toFixed(1)}" x2="${W - padR}" y2="${ry.toFixed(1)}" stroke="${r.color}" stroke-width="1.35" stroke-dasharray="${r.dash}" opacity="0.88" pointer-events="none" />`;
      const text = r.label ? `<text x="${tx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" fill="${r.color}" font-size="9.5" font-weight="700" paint-order="stroke" stroke="var(--bg)" stroke-width="3" stroke-opacity="0.85" stroke-linejoin="round" pointer-events="none">${esc(r.label)}</text>` : "";
      return line + text;
    }).join("");
  }

  function renderBarChart(containerId, items, opts) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return `<div class="empty-note">尚無資料</div>`;
    const { valueKey, labelKey, color, unit, tipFormatter } = opts;
    const W = 560;
    const H = Number(opts?.height || 200);
    const padL = Number(opts?.padL ?? 36);
    const padR = Number(opts?.padR ?? 10);
    const padT = 16, padB = 28;
    const cw = W - padL - padR, ch = H - padT - padB;
    const syncAttr = opts?.syncGroup ? ` data-sync-group="${esc(opts.syncGroup)}"` : "";
    const refLines = collectRefLines(opts);
    const vals = list.map(d => Number(d[valueKey] || 0));
    const maxVal = Math.max(...vals, ...refLines.map(r => r.value * 1.08), 1);
    const bw = cw / Math.max(list.length, 1);
    const barW = Math.max(5, Math.min(24, bw * 0.58));
    const barRx = Math.min(6, barW / 2);

    const gridLines = [0, 0.5, 1].map(f => {
      const y = padT + ch * (1 - f);
      const v = Math.round(maxVal * f * 10) / 10;
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--grid-line)" stroke-dasharray="${f === 0 ? "" : "3 4"}" />` +
             `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" fill="var(--muted)" font-size="10">${v}</text>`;
    }).join("");

    const bars = list.map((d, i) => {
      const v = Number(d[valueKey] || 0);
      const bh = (v / maxVal) * ch;
      const cx = padL + i * bw + bw / 2;
      const x = padL + i * bw + (bw - barW) / 2;
      const y = padT + ch - bh;
      const fill = typeof color === "function" ? color(d) : color;
      const showLbl = list.length <= 14 || i % Math.ceil(list.length / 7) === 0 || i === list.length - 1;
      const tip = esc(tipFormatter ? tipFormatter(d) : `${d[labelKey]}：${v} ${unit}`);
      return `<g class="svg-pt" data-idx="${i}" data-x="${cx.toFixed(1)}" data-date="${esc(d.date || "")}" data-tip="${tip}">` +
             `<rect x="${(padL + i * bw).toFixed(1)}" y="${padT}" width="${bw.toFixed(1)}" height="${ch}" fill="transparent" />` +
             `<rect class="bar-rect" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(bh, v > 0 ? 3 : 0).toFixed(1)}" rx="${barRx.toFixed(1)}" fill="${fill}" opacity="0.92" />` +
             (showLbl ? `<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--muted)" font-size="9.5">${esc(d[labelKey])}</text>` : "") +
             `</g>`;
    }).join("");

    const refSvg = buildRefLinesSvg(refLines, v => padT + ch - (v / maxVal) * ch, padL, W, padR, padT, ch);
    const defaultTip = buildSeriesAvgText(list, [{ key: valueKey, label: "" }], unit, opts);
    const fixedAttr = opts?.fixedTip ? ' data-fixed-tip="1"' : "";

    return `<div class="chart-wrap" id="${containerId}"${syncAttr}${fixedAttr} data-default-tip="${esc(defaultTip)}">
      <div class="chart-tip">${esc(defaultTip)}</div>
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" data-mode="bar" data-slot-center="1" data-w="${W}" data-pad-l="${padL}" data-pad-r="${padR}" data-count="${list.length}">
        ${gridLines}
        <line class="chart-guide" x1="0" y1="${padT}" x2="0" y2="${padT + ch}" visibility="hidden" />
        ${bars}
        ${refSvg}
      </svg>
    </div>`;
  }

  function renderLineChart(containerId, items, seriesList, unit, opts) {
    const list = Array.isArray(items) ? items : [];
    const sList = Array.isArray(seriesList) ? seriesList : [];
    if (!list.length || !sList.length) return `<div class="empty-note">尚無資料</div>`;
    const W = 560;
    const H = Number(opts?.height || 200);
    const padL = Number(opts?.padL ?? 36);
    const padR = Number(opts?.padR ?? 12);
    const padT = 16, padB = 28;
    const cw = W - padL - padR, ch = H - padT - padB;
    const baseY = padT + ch;
    const slotCenter = Boolean(opts?.slotCenter);
    const syncAttr = opts?.syncGroup ? ` data-sync-group="${esc(opts.syncGroup)}"` : "";
    const refLines = collectRefLines(opts);
    const allVals = [];
    list.forEach(d => sList.forEach(s => {
      if (d[s.key] !== null && d[s.key] !== undefined) allVals.push(Number(d[s.key]));
    }));
    refLines.forEach(r => allVals.push(r.value));
    if (!allVals.length) return `<div class="empty-note">尚無資料</div>`;

    let minV = Math.min(...allVals);
    let maxV = Math.max(...allVals);
    if (minV === maxV) { minV -= 5; maxV += 5; }
    const span = maxV - minV;
    const yMin = Math.max(0, Math.floor(minV - span * 0.14));
    const yMax = Math.ceil(maxV + span * 0.14);

    const mapX = slotCenter
      ? i => padL + ((i + 0.5) / Math.max(items.length, 1)) * cw
      : i => padL + (items.length <= 1 ? cw / 2 : (i / (items.length - 1)) * cw);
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

    const targetSvg = buildRefLinesSvg(refLines, mapY, padL, W, padR, padT, ch);

    const defaultTip = buildSeriesAvgText(items, seriesList, unit, opts);

    return `<div class="chart-wrap" id="${containerId}"${syncAttr} data-default-tip="${esc(defaultTip)}">
      <div class="chart-tip">${esc(defaultTip)}</div>
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" data-mode="line" data-slot-center="${slotCenter ? "1" : "0"}" data-w="${W}" data-pad-l="${padL}" data-pad-r="${padR}" data-count="${items.length}">
        <defs>${gradDefs}</defs>
        ${gridLines}
        ${targetSvg}
        <line class="chart-guide" x1="0" y1="${padT}" x2="0" y2="${baseY}" visibility="hidden" />
        ${paths}
        ${hitTargets}
      </svg>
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
      <div class="chart-tip">點選或滑過類別查看詳細比例</div>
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
    </div>`;
  }

  function bindChartTips(root) {
    const syncGroups = new Map();
    root.querySelectorAll(".chart-wrap[data-sync-group]").forEach(w => {
      const g = w.dataset.syncGroup;
      if (!g) return;
      if (!syncGroups.has(g)) syncGroups.set(g, []);
      syncGroups.get(g).push(w);
    });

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
        const useSlotCenter = mode === "bar" || svg.dataset.slotCenter === "1";
        const syncGroupName = wrap.dataset.syncGroup || "";
        const fixedTip = wrap.dataset.fixedTip === "1";

        const activateIdx = (idx, actOpts) => {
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
          if (!fixedTip) tipEl.textContent = pt.dataset.tip || "";
          if (!actOpts?.skipSelect && typeof wrap._onSelect === "function") {
            wrap._onSelect(clamped, pt.dataset.date || "", pt);
          }
          if (!actOpts?.fromSync && syncGroupName && syncGroups.has(syncGroupName)) {
            syncGroups.get(syncGroupName).forEach(peer => {
              if (peer !== wrap && typeof peer._activateIdx === "function") {
                peer._activateIdx(clamped, { fromSync: true });
              }
            });
          }
        };
        wrap._activateIdx = activateIdx;

        const resetTip = clearOpts => {
          svg.classList.remove("has-active");
          pts.forEach(p => p.classList.remove("active"));
          if (guide) guide.setAttribute("visibility", "hidden");
          if (!fixedTip) tipEl.textContent = wrap.dataset.defaultTip || "點選或左右拖曳圖表查看數值";
          if (typeof wrap._onClear === "function") wrap._onClear();
          if (!clearOpts?.fromSync && syncGroupName && syncGroups.has(syncGroupName)) {
            syncGroups.get(syncGroupName).forEach(peer => {
              if (peer !== wrap && typeof peer._resetTip === "function") {
                peer._resetTip({ fromSync: true });
              }
            });
          }
        };
        wrap._resetTip = resetTip;

        const idxFromClientX = clientX => {
          if (!svg.getBoundingClientRect || !count) return 0;
          const rect = svg.getBoundingClientRect();
          if (!rect.width) return 0;
          const ratio = (((clientX - rect.left) / rect.width) * W - padL) / cw;
          return useSlotCenter ? Math.floor(ratio * count) : (count <= 1 ? 0 : Math.round(ratio * (count - 1)));
        };

        pts.forEach((pt, idx) => pt.addEventListener("click", () => activateIdx(idx)));
        let mouseDown = false;
        const stopMouse = () => { mouseDown = false; };
        svg.addEventListener("pointerdown", e => { if (e.pointerType !== "touch") { mouseDown = true; activateIdx(idxFromClientX(e.clientX)); } });
        svg.addEventListener("pointermove", e => { if (e.pointerType !== "touch" && (mouseDown || e.pointerType === "mouse")) activateIdx(idxFromClientX(e.clientX)); });
        svg.addEventListener("pointerup", stopMouse);
        svg.addEventListener("pointercancel", stopMouse);
        svg.addEventListener("pointerleave", e => { stopMouse(); if (e.pointerType !== "touch") resetTip(); });
        tipEl.addEventListener("click", () => resetTip());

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

  GS.charts = {
    buildSmoothPath,
    renderBarChart,
    renderLineChart,
    renderDonutBreakdown,
    bindChartTips,
  };
})();
