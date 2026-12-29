/* 運動統計「總覽與趨勢」期間邊界、多運動目標與動態趨勢區間資料聚合模組 */
(() => {
  const GS = (window.GS = window.GS || {});

  const KIND_META = {
    week: { label: "週", icon: "bike", spanHint: "週一～週日", ssKey: "gs_sp_ov_week_off" },
    month: { label: "月", icon: "calendar", spanHint: "1 號～月底", ssKey: "gs_sp_ov_month_off" },
    year: { label: "年", icon: "trophy", spanHint: "1/1～12/31", ssKey: "gs_sp_ov_year_off" },
  };
  const KIND_ORDER = ["week", "month", "year"];

  const TREND_METRIC_META = {
    hours: { label: "時數", noun: "時數", unit: "小時" },
    km: { label: "距離", noun: "距離", unit: "km" },
    elevation_m: { label: "爬升", noun: "爬升", unit: "m" },
    count: { label: "次數", noun: "次數", unit: "次" },
  };
  const TREND_METRIC_ORDER = ["hours", "km", "elevation_m", "count"];
  const TREND_BAR_COUNT = 12;

  function fmtLocalIso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function parseIsoDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function getWeekBounds(offset) {
    const now = new Date();
    const dow = (now.getDay() + 6) % 7;
    const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow + offset * 7);
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    const title = offset === 0
      ? "本週"
      : (offset === -1 ? "上週" : `前 ${Math.abs(offset)} 週`);
    return { startIso: fmtLocalIso(mon), endIso: fmtLocalIso(sun), title };
  }

  function getMonthBounds(offset) {
    const now = new Date();
    const mStart = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const mEnd = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0);
    const title = `${mStart.getFullYear()} 年 ${mStart.getMonth() + 1} 月`;
    return { startIso: fmtLocalIso(mStart), endIso: fmtLocalIso(mEnd), title };
  }

  function getYearBounds(offset) {
    const yr = new Date().getFullYear() + offset;
    return { startIso: `${yr}-01-01`, endIso: `${yr}-12-31`, title: `${yr} 年` };
  }

  function boundsFor(kind, offset) {
    if (kind === "month") return getMonthBounds(offset);
    if (kind === "year") return getYearBounds(offset);
    return getWeekBounds(offset);
  }

  function computeWindowStats(acts, startIso, endIso) {
    let sec = 0, km = 0, elev = 0, count = 0;
    for (const a of acts) {
      const d = a.date || (a.start_date_local || "").slice(0, 10);
      if (d >= startIso && d <= endIso) {
        count += 1;
        sec += Number(a.moving_seconds || 0);
        km += Number(a.distance_km || 0);
        elev += Number(a.elevation_gain_m || 0);
      }
    }
    return {
      range: `${startIso} ~ ${endIso}`,
      hours: (sec / 3600).toFixed(1),
      km: km.toFixed(1),
      elevation_m: Math.round(elev),
      count,
    };
  }

  function computeGoalActual(acts, startIso, endIso, goal) {
    const matchFn = GS.settingsModal?.matchesGoalSport || ((a, sp) => !sp || sp === "ALL" || (a.type || "") === sp);
    let sec = 0, km = 0, elev = 0, count = 0;
    for (const a of acts) {
      const d = a.date || (a.start_date_local || "").slice(0, 10);
      if (d < startIso || d > endIso) continue;
      if (!matchFn(a, goal.sport)) continue;
      count += 1;
      sec += Number(a.moving_seconds || 0);
      km += Number(a.distance_km || 0);
      elev += Number(a.elevation_gain_m || 0);
    }
    if (goal.metric === "elevation_m") return Math.round(elev);
    if (goal.metric === "hours") return Math.round((sec / 3600) * 10) / 10;
    if (goal.metric === "count") return count;
    return Math.round(km * 10) / 10;
  }

  function offsetFromTrendItem(kind, item) {
    if (!item) return null;
    if (Number.isFinite(item.offset)) return item.offset;
    const now = new Date();
    if (kind === "week") {
      const targetMon = parseIsoDate(item.week_start);
      if (!targetMon) return null;
      const dow = (now.getDay() + 6) % 7;
      const curMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
      const tUtc = Date.UTC(targetMon.getFullYear(), targetMon.getMonth(), targetMon.getDate());
      const cUtc = Date.UTC(curMon.getFullYear(), curMon.getMonth(), curMon.getDate());
      return Math.round((tUtc - cUtc) / (7 * 86400000));
    }
    if (kind === "month") {
      const m = /^(\d{4})-(\d{2})$/.exec(String(item.month || ""));
      if (!m) return null;
      return (Number(m[1]) - now.getFullYear()) * 12 + (Number(m[2]) - 1 - now.getMonth());
    }
    const yr = Number(item.year);
    return Number.isFinite(yr) ? (yr - now.getFullYear()) : null;
  }

  function summarizeActsMap(acts, keyFn) {
    const map = new Map();
    for (const a of Array.isArray(acts) ? acts : []) {
      const k = keyFn(a);
      if (!k) continue;
      if (!map.has(k)) map.set(k, { sec: 0, km: 0, elev: 0, count: 0 });
      const cur = map.get(k);
      cur.sec += Number(a.moving_seconds || 0);
      cur.km += Number(a.distance_km || 0);
      cur.elev += Number(a.elevation_gain_m || 0);
      cur.count += 1;
    }
    return map;
  }

  function bucketStats(v) {
    return {
      hours: Math.round(((v?.sec || 0) / 3600) * 10) / 10,
      km: Math.round((v?.km || 0) * 10) / 10,
      elevation_m: Math.round(v?.elev || 0),
      count: Number(v?.count || 0),
    };
  }

  function buildWeeklyTrend(acts, endOff, fallback12) {
    if ((!acts || !acts.length) && endOff === 0 && Array.isArray(fallback12) && fallback12.length) {
      return fallback12.map(d => ({ ...d, elevation_m: Math.round(d.elevation_m || 0), offset: offsetFromTrendItem("week", d) }));
    }
    const byWeek = summarizeActsMap(acts, a => {
      const d = parseIsoDate(a.date || a.start_date_local);
      if (!d) return "";
      const dow = (d.getDay() + 6) % 7;
      return fmtLocalIso(new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow));
    });
    const out = [];
    for (let off = endOff - TREND_BAR_COUNT + 1; off <= endOff; off++) {
      const { startIso } = getWeekBounds(off);
      out.push({
        offset: off,
        week_start: startIso,
        label: `${startIso.slice(5, 7)}/${startIso.slice(8, 10)}`,
        ...bucketStats(byWeek.get(startIso)),
      });
    }
    return out;
  }

  function buildMonthlyTrend(acts, endOff, fallback12) {
    if ((!acts || !acts.length) && endOff === 0 && Array.isArray(fallback12) && fallback12.length) {
      return fallback12.map(d => ({ ...d, elevation_m: Math.round(d.elevation_m || 0), offset: offsetFromTrendItem("month", d) }));
    }
    const byMonth = summarizeActsMap(acts, a => {
      const ym = String(a.date || a.start_date_local || "").slice(0, 7);
      return /^\d{4}-\d{2}$/.test(ym) ? ym : "";
    });
    const slots = [];
    for (let off = endOff - TREND_BAR_COUNT + 1; off <= endOff; off++) {
      const { startIso } = getMonthBounds(off);
      slots.push({ off, ym: startIso.slice(0, 7), yr: Number(startIso.slice(0, 4)), mo: Number(startIso.slice(5, 7)) });
    }
    const spanYears = slots.length > 1 && slots[0].yr !== slots[slots.length - 1].yr;
    return slots.map((sl, i) => ({
      offset: sl.off,
      month: sl.ym,
      label: spanYears && (i === 0 || sl.mo === 1) ? `${String(sl.yr).slice(2)}/${sl.mo}月` : `${sl.mo}月`,
      ...bucketStats(byMonth.get(sl.ym)),
    }));
  }

  function buildYearlyTrend(acts, endOff) {
    const curYear = new Date().getFullYear();
    const byYear = summarizeActsMap(acts, a => {
      const yr = String(a.date || a.start_date_local || "").slice(0, 4);
      return /^\d{4}$/.test(yr) ? yr : "";
    });
    const all = [...byYear.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([yr, v]) => ({
        offset: Number(yr) - curYear,
        year: yr,
        label: `${yr}年`,
        ...bucketStats(v),
      }));
    if (all.length <= TREND_BAR_COUNT) return all;
    const minOff = all[0].offset;
    const maxEnd = Math.min(0, Math.max(minOff + TREND_BAR_COUNT - 1, endOff));
    const startOff = Math.max(minOff, maxEnd - TREND_BAR_COUNT + 1);
    const sliced = all.filter(it => it.offset >= startOff && it.offset <= maxEnd);
    return sliced.length ? sliced : all.slice(-TREND_BAR_COUNT);
  }

  function buildTrendItems(kind, acts, endOff, stravaData) {
    const s = stravaData || {};
    if (kind === "week") return buildWeeklyTrend(acts, endOff, s.weekly_12);
    if (kind === "month") return buildMonthlyTrend(acts, endOff, s.monthly_12);
    return buildYearlyTrend(acts, endOff);
  }

  function formatTrendRangeLabel(kind, items) {
    if (!items || !items.length) return "";
    const first = items[0];
    const last = items[items.length - 1];
    if (kind === "week" && first.week_start && last.week_start) {
      const s = first.week_start.replace(/-/g, "/");
      const e = first.week_start.slice(0, 4) === last.week_start.slice(0, 4)
        ? last.week_start.slice(5).replace(/-/g, "/")
        : last.week_start.replace(/-/g, "/");
      return `${s} ~ ${e}`;
    }
    if (kind === "month" && first.month && last.month) {
      return `${first.month.replace("-", "/")} ~ ${last.month.replace("-", "/")}`;
    }
    if (kind === "year" && first.year && last.year) {
      return first.year === last.year ? `${first.year} 年` : `${first.year} ~ ${last.year} 年`;
    }
    return "";
  }

  GS.sportOverviewData = {
    KIND_META,
    KIND_ORDER,
    TREND_METRIC_META,
    TREND_METRIC_ORDER,
    TREND_BAR_COUNT,
    parseIsoDate,
    boundsFor,
    computeWindowStats,
    computeGoalActual,
    offsetFromTrendItem,
    buildTrendItems,
    formatTrendRangeLabel,
  };
})();
