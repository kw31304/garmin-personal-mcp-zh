/* 星號路段快速編輯列與群組／別名管理系統彈窗 */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico } = GS.core;
  const { GROUP_COLORS, fmtDurSec, parseTargetSeconds, resolveStarredSegments } = GS.starredPrefs;

  function createStarredEditor(ctx) {
    const {
      el,
      rawStarredSegs,
      quickEditBox,
      mgrPanel,
      getPrefs,
      getCurStarredId,
      getGroupFilter,
      setGroupFilter,
      getSegState,
      onCommitPrefs,
      onCloseQuickEdit,
    } = ctx;

    let mgrOpen = false;
    let mgrTab = "segments";
    let mgrGroupFilter = "__all__";
    let mgrSearch = "";
    let mgrNewColor = GROUP_COLORS[0];
    const mgrSelectedIds = new Set();
    const mgrExpandedTargets = new Set();
    let quickEditOpen = false;
    let mgrStatusText = "";
    let resetAllConfirm = false;

    const resolveQuickBox = () => (typeof ctx.getQuickEditBox === "function" ? ctx.getQuickEditBox() : quickEditBox);

    const setMgrStatus = msg => {
      mgrStatusText = msg;
      el.querySelectorAll(".starred-sync-status").forEach(st => { st.textContent = msg; });
      resolveQuickBox()?.querySelectorAll(".starred-sync-status").forEach(st => { st.textContent = msg; });
      mgrPanel?.querySelectorAll(".starred-sync-status").forEach(st => { st.textContent = msg; });
    };

    const mutateSegPref = (sid, patch, opts = {}) => {
      const curPrefs = getPrefs();
      const next = {
        version: 1,
        groups: curPrefs.groups.map(g => ({ ...g })),
        segments: { ...curPrefs.segments },
      };
      const prev = { ...(next.segments[sid] || {}) };
      next.segments[sid] = { ...prev, ...patch };
      onCommitPrefs(next, opts, setMgrStatus);
    };

    const bindSegPrefControls = (rootEl, { fromQuick = false } = {}) => {
      if (!rootEl) return;
      const optsForAction = structural => ({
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
          const cur = Boolean((getPrefs().segments[sid] || {}).pinned);
          mutateSegPref(sid, { pinned: !cur }, { rebuildMgr: true, rebuildQuick: true });
        });
      });

      rootEl.querySelectorAll(".mgr-hide-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const sid = btn.dataset.msid;
          const cur = Boolean((getPrefs().segments[sid] || {}).hidden);
          mutateSegPref(sid, { hidden: !cur }, { rebuildMgr: true, rebuildQuick: true });
        });
      });

      rootEl.querySelectorAll(".mgr-target-in").forEach(inp => {
        inp.addEventListener("change", () => {
          const sid = inp.dataset.msid;
          const raw = inp.value.trim();
          const parsed = parseTargetSeconds(raw);
          if (raw && !parsed) {
            inp.value = fmtDurSec((getPrefs().segments[sid] || {}).target_seconds);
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
      const box = resolveQuickBox();
      if (!box) return;
      box.style.display = quickEditOpen ? "block" : "none";
      if (!quickEditOpen) {
        box.innerHTML = "";
        return;
      }
      const curStarredId = getCurStarredId();
      const curPrefs = getPrefs();
      const seg = visibleSegs.find(x => x.id === curStarredId) || allSegs.find(x => x.id === curStarredId) || visibleSegs[0] || allSegs[0];
      if (!seg) return;
      const pref = curPrefs.segments[seg.id] || {};
      box.innerHTML = `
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
      box.querySelector("#quick-edit-close-btn")?.addEventListener("click", () => {
        quickEditOpen = false;
        renderQuickEditPanel(getSegState());
        if (onCloseQuickEdit) onCloseQuickEdit();
      });
      bindSegPrefControls(box, { fromQuick: true });
    };

    const renderManagerPanel = () => {
      if (!mgrPanel) return;
      if (mgrOpen && mgrPanel.parentNode !== document.body) document.body.appendChild(mgrPanel);
      document.body?.classList?.toggle("mgr-open", mgrOpen);
      el.querySelector("#starred-mgr-btn")?.classList.toggle("active", mgrOpen);
      mgrPanel.style.display = mgrOpen ? "flex" : "none";
      if (!mgrOpen) return;

      const curPrefs = getPrefs();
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
              ${GROUP_COLORS.map(c => `<button type="button" class="mgr-color-btn${mgrNewColor === c ? " active" : ""}" data-new-color="${c}" style="background:${c}" aria-label="群組色標 ${c}"></button>`).join("")}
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
        onCommitPrefs({ ...curPrefs, segments: nextSegs }, { rebuildMgr: true, rebuildQuick: true }, setMgrStatus);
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
        onCommitPrefs(next, { rebuildMgr: true, rebuildQuick: true }, setMgrStatus);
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
            const idx = GROUP_COLORS.indexOf(g.color);
            return { ...g, color: GROUP_COLORS[(idx + 1) % GROUP_COLORS.length] };
          });
          onCommitPrefs({ ...curPrefs, groups }, { rebuildMgr: true, rebuildQuick: true }, setMgrStatus);
        });
      });

      mgrPanel.querySelectorAll(".grp-name-in").forEach(inp => {
        inp.addEventListener("change", () => {
          const gid = inp.dataset.gid;
          const name = inp.value.trim().slice(0, 40);
          if (!name) { inp.value = (curPrefs.groups.find(g => g.id === gid) || {}).name || ""; return; }
          const groups = curPrefs.groups.map(g => (g.id === gid ? { ...g, name } : g));
          onCommitPrefs({ ...curPrefs, groups }, { rebuildMgr: false, rebuildQuick: true }, setMgrStatus);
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
          onCommitPrefs({ ...curPrefs, groups }, { rebuildMgr: true, rebuildQuick: true }, setMgrStatus);
        });
      });

      mgrPanel.querySelectorAll(".grp-del-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const gid = btn.dataset.gid;
          const groups = curPrefs.groups.filter(g => g.id !== gid).map((g, i) => ({ ...g, order: i }));
          if (getGroupFilter() === gid) setGroupFilter("__all__");
          if (mgrGroupFilter === gid) mgrGroupFilter = "__all__";
          onCommitPrefs({ ...curPrefs, groups }, { rebuildMgr: true, rebuildQuick: true }, setMgrStatus);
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
        onCommitPrefs({ ...curPrefs, segments: nextSegs }, { rebuildMgr: true, rebuildQuick: true }, setMgrStatus);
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

    return {
      isMgrOpen: () => mgrOpen,
      isQuickEditOpen: () => quickEditOpen,
      toggleMgr: () => {
        mgrOpen = !mgrOpen;
        resetAllConfirm = false;
        renderManagerPanel();
      },
      toggleQuickEdit: () => {
        quickEditOpen = !quickEditOpen;
        renderQuickEditPanel(getSegState());
        return quickEditOpen;
      },
      setQuickEditOpen: nextOpen => {
        quickEditOpen = Boolean(nextOpen);
        renderQuickEditPanel(getSegState());
        return quickEditOpen;
      },
      renderQuickEditPanel,
      renderManagerPanel,
    };
  }

  GS.starredModal = { createStarredEditor };
})();
