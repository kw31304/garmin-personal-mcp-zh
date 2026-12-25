/* 全站右上角個人設定彈窗（設定目標體重並即時重繪體組成圖表） */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, esc, ico } = GS.core;

  const LS_TARGET_WT_KEY = "gs_target_weight_kg";

  function getTargetWeightKg() {
    const bc = DATA.garmin && DATA.garmin.body_comp;
    if (bc && bc.target_weight_kg !== undefined && bc.target_weight_kg !== null) {
      const n = Number(bc.target_weight_kg);
      if (Number.isFinite(n) && n >= 20 && n <= 250) return Math.round(n * 10) / 10;
    }
    if (location && location.protocol === "file:" || !bc || bc.target_weight_kg === undefined) {
      try {
        const raw = localStorage.getItem(LS_TARGET_WT_KEY);
        if (raw) {
          const n = Number(raw);
          if (Number.isFinite(n) && n >= 20 && n <= 250) return Math.round(n * 10) / 10;
        }
      } catch (_) {}
    }
    return null;
  }

  function writeLocalTargetWeight(val) {
    try {
      if (val === null || val === undefined) localStorage.removeItem(LS_TARGET_WT_KEY);
      else localStorage.setItem(LS_TARGET_WT_KEY, String(val));
    } catch (_) {}
    if (!DATA.garmin) DATA.garmin = {};
    if (!DATA.garmin.body_comp) DATA.garmin.body_comp = {};
    DATA.garmin.body_comp.target_weight_kg = val;
  }

  function closeSettingsModal() {
    const el = document.getElementById("gs-settings-modal");
    if (el && el.parentNode) el.parentNode.removeChild(el);
    if (typeof GS._settingsKeyHandler === "function") {
      document.removeEventListener("keydown", GS._settingsKeyHandler);
      GS._settingsKeyHandler = null;
    }
  }

  function refreshActivePageView() {
    const pageKey = document.body.dataset.page || "calendar";
    const fn = GS.pages && GS.pages[pageKey];
    if (typeof fn === "function") fn();
    if (typeof CustomEvent === "function" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("gs:bodysettings", { detail: { target_weight_kg: getTargetWeightKg() } }));
    }
  }

  function openSettingsModal() {
    closeSettingsModal();
    const curTarget = getTargetWeightKg();
    const latestWt = DATA.garmin?.body_comp?.latest?.weight_kg
      ?? (DATA.garmin?.weight?.length ? DATA.garmin.weight[DATA.garmin.weight.length - 1].kg : null);

    const backdrop = document.createElement("div");
    backdrop.className = "mgr-modal-backdrop";
    backdrop.id = "gs-settings-modal";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "設定");
    backdrop.innerHTML = `
      <div class="mgr-modal-dialog cal-modal-dialog settings-modal-dialog">
        <div class="mgr-modal-head">
          <div class="mgr-head">
            <div class="cal-modal-badges"><span class="badge">個人設定</span></div>
            <button type="button" class="cal-modal-pill cal-modal-close" id="gs-settings-close" aria-label="關閉設定">${ico("x", "ico ico-sm")}</button>
          </div>
          <h3 class="cal-modal-title">儀表板設定</h3>
        </div>
        <div class="mgr-modal-body">
          <form id="gs-settings-form" class="settings-form">
            <label class="settings-label" for="gs-set-target-wt">目標體重（kg）</label>
            <input
              id="gs-set-target-wt"
              class="input-ctl settings-input"
              type="number"
              step="0.1"
              min="20"
              max="250"
              inputmode="decimal"
              placeholder="例：68.0（留空可清除目標）"
              value="${curTarget !== null ? esc(curTarget) : ""}"
            />
            <div class="kpi-foot settings-hint">
              ${latestWt !== null ? `目前最新體重 ${esc(latestWt)} kg · 設定後將於體重趨勢圖顯示綠色目標虛線。` : "設定後將於「健康趨勢 → 體重趨勢圖」顯示目標基準線。"}
            </div>
            <div class="body-import-status" id="gs-settings-status" hidden></div>
            <div class="settings-actions">
              <button type="button" class="btn btn-sm" id="gs-settings-clear"${curTarget === null ? " disabled" : ""}>清除目標</button>
              <button type="submit" class="btn btn-sm btn-indigo" id="gs-settings-save">儲存並更新圖表</button>
            </div>
          </form>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    const form = backdrop.querySelector("#gs-settings-form");
    const inp = backdrop.querySelector("#gs-set-target-wt");
    const saveBtn = backdrop.querySelector("#gs-settings-save");
    const clearBtn = backdrop.querySelector("#gs-settings-clear");
    const statusEl = backdrop.querySelector("#gs-settings-status");

    const setStatus = (msg, isErr = false) => {
      if (!statusEl) return;
      statusEl.hidden = !msg;
      statusEl.textContent = msg;
      statusEl.classList.toggle("is-error", isErr);
    };

    const submitTarget = async nextVal => {
      if (saveBtn) saveBtn.disabled = true;
      if (clearBtn) clearBtn.disabled = true;
      writeLocalTargetWeight(nextVal);
      if (typeof fetch !== "function" || (location && location.protocol === "file:")) {
        refreshActivePageView();
        closeSettingsModal();
        return;
      }
      setStatus("儲存設定中...");
      try {
        const resp = await fetch("/api/body/target-weight", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target_weight_kg: nextVal }),
        });
        const res = await resp.json().catch(() => ({}));
        if (resp.ok && res.ok) {
          if (res.payload && typeof res.payload === "object") Object.assign(DATA, res.payload);
          writeLocalTargetWeight(res.target_weight_kg ?? nextVal);
          refreshActivePageView();
          closeSettingsModal();
          return;
        }
        // Static server or offline fallback still keeps localStorage target live
        refreshActivePageView();
        closeSettingsModal();
      } catch (_) {
        refreshActivePageView();
        closeSettingsModal();
      }
    };

    form?.addEventListener("submit", e => {
      e.preventDefault();
      const raw = (inp?.value || "").trim();
      if (!raw) {
        submitTarget(null);
        return;
      }
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 20 || num > 250) {
        setStatus("請輸入 20 ～ 250 之間的有效體重數值（kg）", true);
        inp?.focus();
        return;
      }
      submitTarget(Math.round(num * 10) / 10);
    });

    clearBtn?.addEventListener("click", () => {
      if (inp) inp.value = "";
      submitTarget(null);
    });

    backdrop.querySelector("#gs-settings-close")?.addEventListener("click", closeSettingsModal);
    backdrop.addEventListener("click", e => {
      if (e.target === backdrop) closeSettingsModal();
    });
    GS._settingsKeyHandler = e => {
      if (e.key === "Escape") closeSettingsModal();
    };
    document.addEventListener("keydown", GS._settingsKeyHandler);
    setTimeout(() => inp?.focus(), 40);
  }

  GS.settingsModal = {
    open: openSettingsModal,
    close: closeSettingsModal,
    getTargetWeightKg,
  };
})();
