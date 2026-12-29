/* 全站右上角個人設定彈窗（目標體重與週／月／年多運動目標管理） */
(() => {
  const GS = (window.GS = window.GS || {});
  const { DATA, esc, ico } = GS.core;

  const LS_TARGET_WT_KEY = "gs_target_weight_kg";
  const LS_SPORT_GOALS_KEY = "gs_sport_goals";

  const PERIOD_LABELS = { week: "每週", month: "每月", year: "每年" };
  const METRIC_META = {
    distance_km: { label: "距離", unit: "km", step: "1", placeholder: "例：500" },
    elevation_m: { label: "爬升", unit: "m", step: "10", placeholder: "例：8000" },
    hours: { label: "時數", unit: "小時", step: "0.5", placeholder: "例：40" },
    count: { label: "次數", unit: "次", step: "1", placeholder: "例：12" },
  };
  const SPORT_GROUPS = {
    CYCLING: { label: "騎乘（含室內）", types: new Set(["Ride", "VirtualRide", "GravelRide", "EBikeRide", "MountainBikeRide"]) },
    RUN: { label: "跑步（含室內/越野）", types: new Set(["Run", "TrailRun", "VirtualRun"]) },
    SWIM: { label: "游泳", types: new Set(["Swim"]) },
    Ride: { label: "戶外騎乘 (Ride)", types: new Set(["Ride"]) },
    VirtualRide: { label: "室內訓練台 (VirtualRide)", types: new Set(["VirtualRide"]) },
    Run: { label: "跑步 (Run)", types: new Set(["Run"]) },
    WeightTraining: { label: "重量訓練", types: new Set(["WeightTraining"]) },
    Walk: { label: "健走 (Walk)", types: new Set(["Walk"]) },
    Hike: { label: "登山健行 (Hike)", types: new Set(["Hike"]) },
  };

  function getSportOptions() {
    const seen = new Set(Object.keys(SPORT_GROUPS));
    const opts = Object.entries(SPORT_GROUPS).map(([k, v]) => ({ value: k, label: v.label }));
    const recs = Array.isArray(DATA.strava?.sport_records) ? DATA.strava.sport_records : [];
    for (const r of recs) {
      const t = String(r?.type || "").trim();
      if (t && !seen.has(t)) {
        seen.add(t);
        opts.push({ value: t, label: t });
      }
    }
    return opts;
  }

  function matchesGoalSport(act, sportKey) {
    if (!sportKey) return false;
    const t = String(act?.type || act?.sport_type || "");
    const grp = SPORT_GROUPS[sportKey];
    if (grp && grp.types) return grp.types.has(t);
    return t === sportKey;
  }

  function formatGoalSpec(goal) {
    const periodLabel = PERIOD_LABELS[goal?.period] || "每月";
    const sportLabel = SPORT_GROUPS[goal?.sport]?.label || String(goal?.sport || "騎乘（含室內）");
    const m = METRIC_META[goal?.metric] || METRIC_META.distance_km;
    const tgt = Number(goal?.target || 0);
    const tgtText = (goal?.metric === "elevation_m" || goal?.metric === "count")
      ? Math.round(tgt).toLocaleString()
      : String(Math.round(tgt * 10) / 10);
    return { periodLabel, sportLabel, metricLabel: m.label, unit: m.unit, tgtText };
  }

  function getTargetWeightKg() {
    const bc = DATA.garmin && DATA.garmin.body_comp;
    if (bc && bc.target_weight_kg !== undefined && bc.target_weight_kg !== null) {
      const n = Number(bc.target_weight_kg);
      if (Number.isFinite(n) && n >= 20 && n <= 250) return Math.round(n * 10) / 10;
    }
    if ((location && location.protocol === "file:") || !bc || bc.target_weight_kg === undefined) {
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

  function getSportGoals() {
    const filterValid = arr => (Array.isArray(arr) ? arr.filter(g => g && g.sport && String(g.sport).toUpperCase() !== "ALL") : []);
    const remote = DATA.strava && DATA.strava.sport_goals;
    if (location && location.protocol === "file:") {
      try {
        const raw = localStorage.getItem(LS_SPORT_GOALS_KEY);
        if (raw !== null) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return filterValid(parsed);
        }
      } catch (_) {}
    }
    if (Array.isArray(remote)) return filterValid(remote);
    try {
      const raw = localStorage.getItem(LS_SPORT_GOALS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return filterValid(parsed);
      }
    } catch (_) {}
    return [];
  }

  function writeLocalSportGoals(goals) {
    const list = Array.isArray(goals) ? goals : [];
    try { localStorage.setItem(LS_SPORT_GOALS_KEY, JSON.stringify(list)); } catch (_) {}
    if (!DATA.strava) DATA.strava = {};
    DATA.strava.sport_goals = list;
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
      window.dispatchEvent(new CustomEvent("gs:bodysettings", {
        detail: { target_weight_kg: getTargetWeightKg(), sport_goals: getSportGoals() },
      }));
    }
  }

  function openSettingsModal(focusSection) {
    closeSettingsModal();
    const curTarget = getTargetWeightKg();
    let draftGoals = getSportGoals().map(g => ({ ...g }));
    const initialGoalsJson = JSON.stringify(draftGoals);
    const latestWt = DATA.garmin?.body_comp?.latest?.weight_kg
      ?? (DATA.garmin?.weight?.length ? DATA.garmin.weight[DATA.garmin.weight.length - 1].kg : null);
    const sportOptsHtml = getSportOptions()
      .map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`)
      .join("");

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

            <div class="settings-sep"></div>
            <div class="settings-label">運動目標設定（週／月／年 · 不限運動類型）</div>
            <div class="settings-goals-list" id="gs-goal-list"></div>
            <div class="settings-goal-adder">
              <select class="input-ctl" id="gs-goal-period" aria-label="目標週期">
                <option value="month">每月</option>
                <option value="week">每週</option>
                <option value="year">每年</option>
              </select>
              <select class="input-ctl" id="gs-goal-sport" aria-label="運動類型">${sportOptsHtml}</select>
              <select class="input-ctl" id="gs-goal-metric" aria-label="目標指標">
                <option value="distance_km">距離 (km)</option>
                <option value="elevation_m">爬升 (m)</option>
                <option value="hours">時數 (小時)</option>
                <option value="count">次數 (次)</option>
              </select>
              <input class="input-ctl" id="gs-goal-val" type="number" step="1" min="0.1" inputmode="decimal" placeholder="目標值，例：500" aria-label="目標數值" />
              <button type="button" class="btn btn-sm settings-goal-addbtn" id="gs-goal-add">＋ 新增目標</button>
            </div>
            <div class="kpi-foot settings-hint">儲存後將於「運動統計 → 總覽與趨勢」依週期即時計算達成進度。</div>

            <div class="body-import-status" id="gs-settings-status" hidden></div>
            <div class="settings-actions">
              <button type="button" class="btn btn-sm" id="gs-settings-clear"${curTarget === null ? " disabled" : ""}>清除體重目標</button>
              <button type="submit" class="btn btn-sm btn-indigo" id="gs-settings-save">儲存並更新</button>
            </div>
          </form>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    const form = backdrop.querySelector("#gs-settings-form");
    const inp = backdrop.querySelector("#gs-set-target-wt");
    const goalListEl = backdrop.querySelector("#gs-goal-list");
    const gPeriodEl = backdrop.querySelector("#gs-goal-period");
    const gSportEl = backdrop.querySelector("#gs-goal-sport");
    const gMetricEl = backdrop.querySelector("#gs-goal-metric");
    const gValEl = backdrop.querySelector("#gs-goal-val");
    const gAddBtn = backdrop.querySelector("#gs-goal-add");
    const saveBtn = backdrop.querySelector("#gs-settings-save");
    const clearBtn = backdrop.querySelector("#gs-settings-clear");
    const statusEl = backdrop.querySelector("#gs-settings-status");

    const setStatus = (msg, isErr = false) => {
      if (!statusEl) return;
      statusEl.hidden = !msg;
      statusEl.textContent = msg;
      statusEl.classList.toggle("is-error", isErr);
    };

    const syncGoalPlaceholder = () => {
      const m = METRIC_META[gMetricEl?.value] || METRIC_META.distance_km;
      if (gValEl) {
        gValEl.step = m.step;
        gValEl.placeholder = m.placeholder;
      }
    };
    gMetricEl?.addEventListener("change", syncGoalPlaceholder);

    const renderDraftGoals = () => {
      if (!goalListEl) return;
      if (!draftGoals.length) {
        goalListEl.innerHTML = `<div class="kpi-foot" style="margin:0">尚未設定運動目標，可於下方新增（例如：每月騎乘 500 km、每週跑步 20 km）。</div>`;
        return;
      }
      goalListEl.innerHTML = draftGoals.map((g, idx) => {
        const f = formatGoalSpec(g);
        return `
          <div class="settings-goal-item">
            <span><strong>${esc(f.periodLabel)}</strong> · ${esc(f.sportLabel)} · ${esc(f.metricLabel)} <strong>${esc(f.tgtText)} ${esc(f.unit)}</strong></span>
            <button type="button" class="settings-goal-del" data-goal-del="${idx}" aria-label="刪除此目標">${ico("x", "ico ico-sm")}</button>
          </div>`;
      }).join("");
      goalListEl.querySelectorAll("[data-goal-del]").forEach(btn => {
        btn.addEventListener("click", () => {
          const i = Number(btn.dataset.goalDel);
          if (Number.isInteger(i) && i >= 0 && i < draftGoals.length) {
            draftGoals.splice(i, 1);
            renderDraftGoals();
          }
        });
      });
    };
    renderDraftGoals();

    const tryPushPendingGoal = (showErrOnInvalid = false) => {
      const raw = (gValEl?.value || "").trim();
      if (!raw) return true;
      const num = Number(raw);
      if (!Number.isFinite(num) || num <= 0 || num > 1000000) {
        if (showErrOnInvalid) {
          setStatus("請輸入大於 0 的有效目標數值", true);
          gValEl?.focus();
        }
        return false;
      }
      const period = gPeriodEl?.value || "month";
      const sport = gSportEl?.value || "CYCLING";
      const metric = gMetricEl?.value || "distance_km";
      const norm = (metric === "elevation_m" || metric === "count")
        ? Math.round(num)
        : Math.round(num * 10) / 10;
      if (norm <= 0) {
        if (showErrOnInvalid) {
          setStatus("請輸入大於 0 的目標數值", true);
          gValEl?.focus();
        }
        return false;
      }
      const dupIdx = draftGoals.findIndex(g => g.period === period && g.sport === sport && g.metric === metric);
      const nextItem = {
        id: (dupIdx >= 0 && draftGoals[dupIdx].id) ? draftGoals[dupIdx].id : `goal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        period,
        sport,
        metric,
        target: norm,
      };
      if (dupIdx >= 0) draftGoals[dupIdx] = nextItem;
      else draftGoals.push(nextItem);
      if (gValEl) gValEl.value = "";
      renderDraftGoals();
      setStatus("");
      return true;
    };

    gAddBtn?.addEventListener("click", () => tryPushPendingGoal(true));

    const submitAll = async nextWeight => {
      if (saveBtn) saveBtn.disabled = true;
      if (clearBtn) clearBtn.disabled = true;
      const weightChanged = nextWeight !== curTarget;
      const goalsChanged = JSON.stringify(draftGoals) !== initialGoalsJson;

      writeLocalTargetWeight(nextWeight);
      writeLocalSportGoals(draftGoals);

      if (typeof fetch !== "function" || (location && location.protocol === "file:") || (!weightChanged && !goalsChanged)) {
        refreshActivePageView();
        closeSettingsModal();
        return;
      }
      setStatus("儲存設定中...");
      try {
        if (weightChanged) {
          const rW = await fetch("/api/body/target-weight", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ target_weight_kg: nextWeight }),
          });
          const jW = await rW.json().catch(() => ({}));
          if (rW.ok && jW.ok) {
            if (jW.payload && typeof jW.payload === "object") Object.assign(DATA, jW.payload);
            writeLocalTargetWeight(jW.target_weight_kg ?? nextWeight);
          }
        }
        if (goalsChanged) {
          const rG = await fetch("/api/sport-goals", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ goals: draftGoals }),
          });
          const jG = await rG.json().catch(() => ({}));
          if (rG.ok && jG.ok) {
            if (jG.payload && typeof jG.payload === "object") Object.assign(DATA, jG.payload);
            writeLocalSportGoals(jG.goals ?? draftGoals);
          }
        }
      } catch (_) {}
      refreshActivePageView();
      closeSettingsModal();
    };

    form?.addEventListener("submit", e => {
      e.preventDefault();
      if ((gValEl?.value || "").trim() && !tryPushPendingGoal(true)) return;
      const raw = (inp?.value || "").trim();
      if (!raw) {
        submitAll(null);
        return;
      }
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 20 || num > 250) {
        setStatus("請輸入 20 ～ 250 之間的有效體重數值（kg）", true);
        inp?.focus();
        return;
      }
      submitAll(Math.round(num * 10) / 10);
    });

    clearBtn?.addEventListener("click", () => {
      if (inp) inp.value = "";
      submitAll(null);
    });

    backdrop.querySelector("#gs-settings-close")?.addEventListener("click", closeSettingsModal);
    backdrop.addEventListener("click", e => {
      if (e.target === backdrop) closeSettingsModal();
    });
    GS._settingsKeyHandler = e => {
      if (e.key === "Escape") closeSettingsModal();
    };
    document.addEventListener("keydown", GS._settingsKeyHandler);
    setTimeout(() => (focusSection === "goals" ? gValEl : inp)?.focus(), 40);
  }

  GS.settingsModal = {
    open: openSettingsModal,
    close: closeSettingsModal,
    getTargetWeightKg,
    getSportGoals,
    matchesGoalSport,
    formatGoalSpec,
  };
})();
