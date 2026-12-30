/* 同步狀態控制器、自動補檔背景輪詢與分頁 4（資料完整度頁） */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, esc, ico, actLink, fitLink, getDocScrollY, setDocScrollY, renderMeta } = GS.core;

  let SERVER_LIVE = false;
  let CLOUD_MODE = false;
  let SYNC_BUSY = false;
  let SYNC_LOG = "";
  let OMRON_STATUS = "";
  let OMRON_IS_ERR = false;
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
    const icon = "refresh-cw";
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
      CLOUD_MODE = Boolean(j && j.cloud_mode);
      if (j && j.completeness) DATA.completeness = j.completeness;
      if (j && j.auto_sync) AUTO_SYNC = j.auto_sync;
      if (j && j.cloud_error) {
        DATA.cloud_error = j.cloud_error;
        if (!SYNC_LOG) SYNC_LOG = j.cloud_error;
        renderMeta();
      } else if (j && "cloud_error" in j && !j.cloud_error && DATA.cloud_error) {
        delete DATA.cloud_error;
        renderMeta();
      }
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
      if (res.cloud_mode !== undefined) CLOUD_MODE = Boolean(res.cloud_mode);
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

  function triggerHeaderSync(pageKey) {
    if (pageKey === "sync") {
      if (!SYNC_BUSY && !(AUTO_SYNC && AUTO_SYNC.active)) {
        runSyncApi("/api/sync/smart", {}, "同步");
      }
    } else if (typeof GS.navigate === "function") {
      GS.navigate("sync.html?start_sync=1", "sync");
    } else {
      location.href = "sync.html?start_sync=1";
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
      statusBadge = CLOUD_MODE
        ? `<span class="badge badge-amber">雲端排程定時接力中</span>`
        : `<span class="badge badge-amber">排程倒數（${fmtSec(as.wait_seconds_remaining)}）</span>`;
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

    const bc = (DATA.garmin && DATA.garmin.body_comp) || {};
    const bcOmron = bc.source === "omron" && (bc.count || 0) > 0;
    const bcLatest = bc.latest || null;
    const bcMeta = bcOmron
      ? `區間 ${bc.range || "—"} · 型號 ${(bc.models || []).join(", ") || "HBF"} · 最新 ${bcLatest ? `${bcLatest.measured_at}（${bcLatest.weight_kg} kg${bcLatest.body_fat_pct != null ? ` / 體脂 ${bcLatest.body_fat_pct}%` : ""}）` : "—"}`
      : "支援歐姆龍 App 匯出之 CSV 報表，匯入後依測量時間自動去重合併並同步雲端。";

    const logLines = (as.active || (as.logs && as.logs.length)) ? as.logs.slice(-4).join("\n") : "";
    const combinedLog = [SYNC_LOG, logLines].filter(Boolean).join("\n");

    el.innerHTML = `
      <div class="grid-4" style="margin-bottom:16px">
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-garmin">${ico("database")}</span>
            <div class="kpi-label">Strava 詳情覆蓋</div>
          </div>
          <div class="kpi-val">${sc.details_pct ?? 0}<span class="kpi-unit">%</span></div>
          <div class="kpi-foot">${sc.details_cached ?? 0} / ${sc.cached_activities ?? 0} 筆已快取</div>
        </div>
        <div class="card">
          <div class="kpi-head">
            <span class="kpi-ico-chip tint-strava">${ico("zap")}</span>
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
            <span class="kpi-ico-chip ${(gc.total_error_chunks || 0) > 0 ? "tint-amber" : "tint-green"}">${ico("check")}</span>
            <div class="kpi-label">錯誤與狀態</div>
          </div>
          <div class="kpi-val" style="color:${(gc.total_error_chunks || 0) > 0 ? "var(--rose)" : "var(--green)"}">${gc.total_error_chunks ?? 0}<span class="kpi-unit">錯誤</span></div>
          <div class="kpi-foot">${SERVER_LIVE ? (CLOUD_MODE ? "Vercel 雲端模式連線中" : "本機互動模式連線中") : "靜態檢視模式"}</div>
        </div>
      </div>

      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <span class="badge ${SERVER_LIVE ? "badge-green" : "badge-amber"}">${SERVER_LIVE ? (CLOUD_MODE ? "雲端模式" : "互動模式") : "靜態檢視"}</span>
              ${statusBadge}
              <span class="section-sub">檢查於 ${esc(comp.checked_at || DATA.generated_at)}</span>
            </div>
            <div class="kpi-foot" style="margin-top:4px">
              Strava 詳情快取 <strong>${sc.details_cached ?? 0}/${sc.cached_activities ?? 0}</strong>（尚缺 ${sc.details_missing ?? 0} 筆）
            </div>
          </div>
          <div style="min-width:96px;min-height:38px;display:flex;justify-content:flex-end;align-items:center;gap:8px">
            ${CLOUD_MODE ? `<button class="btn btn-sm" id="btn-cloud-logout" type="button">登出</button>` : ""}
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

      <div class="card" id="sync-omron-card" style="margin-top:16px">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <strong style="font-size:0.94rem">歐姆龍體組成匯入</strong>
              <span class="badge ${bcOmron ? "badge-green" : "badge-amber"}">${bcOmron ? `已匯入 ${bc.count} 筆` : "尚未匯入"}</span>
            </div>
            <div class="kpi-foot">${esc(bcMeta)}</div>
          </div>
          <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
            ${bcOmron ? `<button type="button" class="btn btn-sm" id="btn-sync-view-body">檢視身體組成</button>` : ""}
            <input type="file" id="sync-omron-file" accept=".csv,text/csv" hidden />
            <button type="button" class="btn btn-sm btn-indigo" id="btn-sync-omron-import" ${disabledAttr}>匯入歐姆龍 CSV</button>
          </div>
        </div>
        ${OMRON_STATUS ? `<div class="body-import-status${OMRON_IS_ERR ? " is-error" : ""}" id="sync-omron-status">${esc(OMRON_STATUS)}</div>` : ""}
      </div>
    `;

    el.querySelector("#btn-smart-sync")?.addEventListener("click", () => runSyncApi("/api/sync/smart", {}, "同步"));
    el.querySelector("#btn-auto-stop")?.addEventListener("click", () => runSyncApi("/api/auto_sync/stop", {}, "暫停"));
    el.querySelector("#btn-sync-view-body")?.addEventListener("click", () => {
      try { sessionStorage.setItem("gs_subtab_health", "hl-body"); } catch (_) {}
      if (typeof GS.navigate === "function") GS.navigate("health.html", "health");
      else location.href = "health.html";
    });
    const omFile = el.querySelector("#sync-omron-file");
    el.querySelector("#btn-sync-omron-import")?.addEventListener("click", () => omFile?.click());
    omFile?.addEventListener("change", async () => {
      const f = omFile.files && omFile.files[0];
      omFile.value = "";
      if (!f) return;
      if (!SERVER_LIVE) {
        OMRON_IS_ERR = true;
        OMRON_STATUS = "目前為靜態檢視模式；請啟動本機伺服器或於 Vercel 網頁開啟後再匯入 CSV。";
        renderSyncPage();
        return;
      }
      OMRON_IS_ERR = false;
      OMRON_STATUS = "正在匯入並合併歐姆龍體組成紀錄...";
      setSyncBusy(true);
      try {
        const csvText = await f.text();
        const resp = await fetch("/api/body/import-omron", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ csv_text: csvText }),
        });
        const res = await resp.json().catch(() => ({}));
        if (!resp.ok || res.ok === false) {
          OMRON_IS_ERR = true;
          OMRON_STATUS = `匯入失敗：${res.error || resp.statusText}`;
          setSyncBusy(false);
          return;
        }
        if (res.payload && typeof res.payload === "object") {
          Object.assign(DATA, res.payload);
          renderMeta();
        }
        OMRON_IS_ERR = false;
        OMRON_STATUS = res.message || "歐姆龍體組成匯入完成！";
        setSyncBusy(false);
      } catch (err) {
        OMRON_IS_ERR = true;
        OMRON_STATUS = `匯入發生錯誤：${err && err.message ? err.message : "連線失敗"}`;
        setSyncBusy(false);
      }
    });
    el.querySelector("#btn-cloud-logout")?.addEventListener("click", async () => {
      try { await fetch("/api/logout", { method: "POST" }); } catch (_) {}
      location.href = "/login";
    });
    updateHeaderSyncBtn();
    if (prevTop > 0) setDocScrollY(prevTop, false);
  }

  GS.sync = {
    detectServerMode,
    runSyncApi,
    triggerHeaderSync,
    updateHeaderSyncBtn,
    renderSyncPage,
  };
  GS.pages.sync = renderSyncPage;
})();
