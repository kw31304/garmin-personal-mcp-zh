/* Starred Segment Preferences Model & Persistence */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA } = GS.core;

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

  GS.starredPrefs = {
    GROUP_COLORS: STARRED_GROUP_COLORS,
    fmtDurSec,
    parseTargetSeconds,
    normalizeStarredPrefs,
    getStarredPrefs,
    persistStarredPrefs,
    resolveStarredSegments,
  };
})();
