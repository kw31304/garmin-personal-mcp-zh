/* 星號路段主工作區控制器：精簡摘要、群組膠囊與無框總覽列表（點擊開啟詳情彈窗） */
(() => {
  const GS = (window.GS = window.GS || {});
  const { esc, ico, ssGet, ssSet } = GS.core;
  const {
    resolveStarredSegments,
    normalizeStarredPrefs,
    getStarredPrefs,
    persistStarredPrefs,
  } = GS.starredPrefs;
  const { createStarredEditor } = GS.starredModal;
  const { LIST_SORT_OPTIONS, sortSegments, renderOverviewList } = GS.starredTable;
  const { open: openSegModal, refreshMeta: refreshSegModalMeta, isOpen: isSegModalOpen, getQuickEditBox } = GS.starredDetailModal;

  function mountStarredWorkspace(el, rawStarredSegs) {
    if (!el || !Array.isArray(rawStarredSegs) || !rawStarredSegs.length) return;
    let curPrefs = getStarredPrefs();
    let curGroupFilter = ssGet("gs_starred_group") || "__all__";
    let curListSort = ssGet("gs_starred_list_sort") || "default";
    let curMetric = ssGet("gs_starred_metric") || "vam";
    let curStarredId = ssGet("gs_starred_id") || String(rawStarredSegs[0].id);
    let attSortKey = "date";
    let attSortDir = "desc";
    let showAllAtts = false;
    let editor = null;

    const getSegState = () => {
      const allSegs = resolveStarredSegments(rawStarredSegs, curPrefs);
      if (curGroupFilter !== "__all__" && curGroupFilter !== "__ungrouped__" && curGroupFilter !== "__hidden__"
        && !curPrefs.groups.some(g => g.id === curGroupFilter)) {
        curGroupFilter = "__all__";
      }
      const visibleSegs = allSegs.filter(s => {
        if (curGroupFilter === "__hidden__") return s.hidden;
        if (s.hidden) return false;
        if (curGroupFilter === "__ungrouped__") return !s.group_id;
        if (curGroupFilter === "__all__") return true;
        return s.group_id === curGroupFilter;
      });
      const ordered = sortSegments(visibleSegs, curListSort);
      return { allSegs, visibleSegs, ordered };
    };

    const renderGroupPills = (allSegs, visibleSegs) => {
      const pillBar = el.querySelector("#starred-group-pills");
      if (!pillBar) return;
      const hiddenCount = allSegs.filter(s => s.hidden).length;
      const ungroupedCount = allSegs.filter(s => !s.hidden && !s.group_id).length;
      const grpCounts = new Map();
      allSegs.filter(s => !s.hidden).forEach(s => {
        if (s.group_id) grpCounts.set(s.group_id, (grpCounts.get(s.group_id) || 0) + 1);
      });
      const allActiveCount = allSegs.length - hiddenCount;

      pillBar.innerHTML = `
        <button type="button" class="grp-pill grp-pill-mgr${editor?.isMgrOpen() ? " active" : ""}" id="starred-mgr-btn" title="群組與路段管理">
          ${ico("sliders", "ico ico-sm")}
        </button>
        <button type="button" class="grp-pill${curGroupFilter === "__all__" ? " active" : ""}" data-grp="__all__">
          全部 <span class="grp-cnt">${allActiveCount}</span>
        </button>
        ${curPrefs.groups.map(g => `
          <button type="button" class="grp-pill${curGroupFilter === g.id ? " active" : ""}" data-grp="${esc(g.id)}">
            <span class="grp-dot" style="background:${esc(g.color)}"></span>
            ${esc(g.name)} <span class="grp-cnt">${grpCounts.get(g.id) || 0}</span>
          </button>`).join("")}
        ${ungroupedCount > 0 && curPrefs.groups.length > 0 ? `
          <button type="button" class="grp-pill${curGroupFilter === "__ungrouped__" ? " active" : ""}" data-grp="__ungrouped__">
            未分組 <span class="grp-cnt">${ungroupedCount}</span>
          </button>` : ""}
        <button type="button" class="grp-pill grp-pill-add" id="starred-add-grp-pill" title="新增路段群組">＋ 群組</button>
        ${hiddenCount > 0 ? `
          <button type="button" class="grp-pill${curGroupFilter === "__hidden__" ? " active" : ""}" data-grp="__hidden__" style="margin-left:auto">
            已隱藏 <span class="grp-cnt">${hiddenCount}</span>
          </button>` : ""}`;

      pillBar.querySelectorAll(".grp-pill[data-grp]").forEach(btn => {
        btn.addEventListener("click", () => {
          curGroupFilter = btn.dataset.grp;
          ssSet("gs_starred_group", curGroupFilter);
          renderWorkspace();
        });
      });
      pillBar.querySelector("#starred-mgr-btn")?.addEventListener("click", () => {
        editor?.toggleMgr();
        pillBar.querySelector("#starred-mgr-btn")?.classList.toggle("active", editor?.isMgrOpen());
      });
      pillBar.querySelector("#starred-add-grp-pill")?.addEventListener("click", () => {
        if (!editor?.isMgrOpen()) editor?.toggleMgr();
        setTimeout(() => document.getElementById("mgr-new-grp-name")?.focus(), 40);
      });
    };

    const renderKpiStrip = allSegs => {
      const kpiBox = el.querySelector("#starred-kpis");
      if (!kpiBox) return;
      const totalAtt = allSegs.reduce((sum, s) => sum + (s.attempt_count || 0), 0);
      const withAtt = allSegs.filter(s => (s.attempt_count || 0) > 0);
      const latestSeg = withAtt
        .slice()
        .sort((a, b) => (b.latest?.date || "").localeCompare(a.latest?.date || ""))[0];
      kpiBox.innerHTML = `
        <div class="starred-kpi-item"><span class="starred-kpi-lbl">路段總數</span><strong class="starred-kpi-val">${allSegs.length}</strong></div>
        <div class="starred-kpi-item"><span class="starred-kpi-lbl">累積完成</span><strong class="starred-kpi-val" style="color:var(--orange)">${totalAtt} 次</strong></div>
        <div class="starred-kpi-item"><span class="starred-kpi-lbl">最近挑戰</span><strong class="starred-kpi-val">${esc(latestSeg?.latest?.date || "—")}</strong></div>
        <div class="starred-kpi-item"><span class="starred-kpi-lbl">已挑戰路段</span><strong class="starred-kpi-val">${withAtt.length} / ${allSegs.length}</strong></div>`;
    };

    const renderToolbarAndList = ordered => {
      const bar = el.querySelector("#starred-list-toolbar");
      if (bar) {
        bar.innerHTML = `
          <span class="seg-list-count">共 ${ordered.length} 條星號路段</span>
          <div class="seg-list-sortpills">
            ${LIST_SORT_OPTIONS.map(opt => `
              <button type="button" class="btn btn-sm seg-list-sortpill${curListSort === opt.key ? " active" : ""}" data-lsort="${opt.key}">${opt.label}</button>`).join("")}
          </div>`;
        bar.querySelectorAll(".seg-list-sortpill[data-lsort]").forEach(btn => {
          btn.addEventListener("click", () => {
            curListSort = btn.dataset.lsort;
            ssSet("gs_starred_list_sort", curListSort);
            renderWorkspace();
          });
        });
      }

      const ovBox = el.querySelector("#starred-overview");
      renderOverviewList(ovBox, ordered, {
        activeId: isSegModalOpen() ? curStarredId : null,
        onSelect: sid => openModalForSegment(sid),
      });
    };

    const openModalForSegment = sid => {
      curStarredId = sid;
      ssSet("gs_starred_id", curStarredId);
      showAllAtts = false;
      renderWorkspace();
      openSegModal({
        getOrderedSegs: getSegState,
        getCurId: () => curStarredId,
        onChangeId: (nextId, opts = {}) => {
          curStarredId = nextId;
          ssSet("gs_starred_id", curStarredId);
          showAllAtts = false;
          if (!opts.silent) renderWorkspace();
        },
        getMetric: () => curMetric,
        onChangeMetric: nextM => {
          curMetric = nextM;
          ssSet("gs_starred_metric", curMetric);
        },
        getAttState: () => ({ sortKey: attSortKey, sortDir: attSortDir, showAll: showAllAtts }),
        onChangeAttSort: nextKey => {
          if (attSortKey === nextKey) attSortDir = attSortDir === "asc" ? "desc" : "asc";
          else {
            attSortKey = nextKey;
            attSortDir = nextKey === "elapsed_seconds" ? "asc" : "desc";
          }
        },
        onToggleShowAllAtts: () => { showAllAtts = !showAllAtts; },
        isQuickEditOpen: () => Boolean(editor?.isQuickEditOpen()),
        toggleQuickEdit: () => Boolean(editor?.toggleQuickEdit()),
        renderQuickEdit: () => editor?.renderQuickEditPanel(getSegState()),
      });
    };

    const renderWorkspace = () => {
      const { allSegs, visibleSegs, ordered } = getSegState();
      renderKpiStrip(allSegs);
      renderGroupPills(allSegs, visibleSegs);
      renderToolbarAndList(ordered);
    };

    const commitPrefs = (nextPrefs, { rebuildMgr = true, rebuildQuick = false } = {}, setStatus) => {
      curPrefs = normalizeStarredPrefs(nextPrefs);
      renderWorkspace();
      if (rebuildMgr) editor?.renderManagerPanel();
      if (isSegModalOpen()) {
        refreshSegModalMeta();
        if (rebuildQuick && editor?.isQuickEditOpen()) editor?.renderQuickEditPanel(getSegState());
      } else if (rebuildQuick) {
        editor?.renderQuickEditPanel(getSegState());
      }
      persistStarredPrefs(curPrefs, setStatus);
    };

    editor = createStarredEditor({
      el,
      rawStarredSegs,
      getQuickEditBox,
      mgrPanel: el.querySelector("#starred-mgr-panel"),
      getPrefs: () => curPrefs,
      getCurStarredId: () => curStarredId,
      getGroupFilter: () => curGroupFilter,
      setGroupFilter: g => { curGroupFilter = g; ssSet("gs_starred_group", curGroupFilter); },
      getSegState,
      onCommitPrefs: commitPrefs,
      onCloseQuickEdit: () => {
        if (isSegModalOpen()) {
          document.querySelector("#starred-detail-modal #seg-modal-quick-btn")?.classList.remove("active");
        }
      },
    });

    renderWorkspace();
  }

  GS.starred = { mount: mountStarredWorkspace };
  GS.starredUi = { mountStarredWorkspace };
})();
