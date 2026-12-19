# Garmin + Strava 整合儀錶板指南

本專案已內建完整儀錶板產生器（`dashboard/generate_dashboard.py`）與本機互動伺服器（`dashboard/serve.py`），採**多頁多層分頁架構**並內建**深／淺色主題切換**，亦可作為 AI 助理擴充或客製儀錶板的規格依據。

## 設計目標

- **多頁分離與離線可用**：產生 4 個主分頁 HTML（`dashboard/index.html`、`sport.html`、`health.html`、`sync.html`），搭配共用樣式/腳本（`dashboard/assets/styles.css`、`assets/app.js`）、專屬 SVG 圖示資料夾（`dashboard/icons/`）與預聚合資料檔（`dashboard/assets/data.js`，已列於 `.gitignore`），同時支援本機 `serve.py` 與直接雙擊 `file://` 開啟；核心圖表皆為內建 SVG 繪製，`sport.html` 星號路段地圖於有網路時載入 Google 街道地圖（需 `.env` 設定 `GOOGLE_MAPS_API_KEY`）或 Leaflet / OpenStreetMap 圖磚，離線時自動降級為 SVG 路線圖。
- **深／淺色主題切換**：右上角提供 `#theme-toggle` 按鈕，使用 `icons/sun.svg` / `icons/moon.svg` 切換深色與淺色主題並持久化於 `localStorage`（`gs_theme`）。
- 嚴格遵守**「資料先聚合、只用真實數據、不補假數字」**原則；任何缺失的欄位一律顯示「尚無資料」或「—」。
- **全面兼容手機瀏覽（Mobile-First RWD）**：支援 `360px` 至桌面寬度、零水平捲動、觸控友善分頁切換與圖表點擊提示，窄螢幕下表格自動轉換為卡片式排版。

---

## 資料來源與檔案位置

優先讀取本機同步資料夾（`fitness_sync_all` 輸出位置，預設 `~/garmin-strava-data`）：

- **Strava 運動紀錄**：
  - `strava/activities_index.json`：全部活動摘要索引（含活動 ID、名稱、種類、距離、移動時間、爬升、平均心率、功率、`url` 與 `export_original_url` 原始 `.fit` 下載連結）
  - `strava/athlete_profile.json`：選手檔案與官方 `stats` 統計
  - `strava/activities/<id>/detail.json`：單筆詳細紀錄（含 `segment_efforts` 路段明細）
  - `strava/starred_segments.json`：已標記星號的 Strava 路段清單與官方 PR
  - `strava/segments/<id>.json` / `strava/segments/streams/<id>.json`：單一路段總爬升詳情與距離／經緯度／高度串流（供地圖與高度坡面圖繪製）
  - `strava/starred_prefs.json`：星號路段管理系統本機設定（群組標籤顏色、自訂別名與一鍵復原、釘選狀態、目標完賽時間、備註與隱藏設定）
  - `strava/rate_limit.json`：Strava API 官方 Response Header 額度快照
- **Garmin 健康與負荷數據**（共 20 類）：
  - 區間健康資料：`sleep_summaries/`、`hrv_summaries/`、`body_battery/`、`daily_summaries/`（含靜態／動態／總卡路里）、`steps/`、`stress/`、`weight/`、`vo2_max/`、`hydration/`、`wellness_activity_summaries/`、`effective_weight_goals/`
  - 輕量活動負荷摘要：`activities/activities_index.json`（含每日與單次 `activityTrainingLoad` EPOC、有氧／無氧訓練效果與訓練標籤，不抓 `.fit` 檔）
  - 帳號與設定快照：`fitness_age/`、`heart_rate_zones/`、`user_profile_settings/`、`activity_types/`
  - 逐日高明細曲線（僅針對有紀錄日期抓取）：`daily_sleep/`、`daily_hrv/`、`daily_spo2/`、`daily_heart_rate/`

若本機尚無資料，先執行 `fitness_sync_all` 或從儀錶板的「資料完整度」分頁點擊「一鍵自動同步」。

---

## 多層分頁版面規格（訓練日曆為主軸）

頁面**底部懸浮膠囊毛玻璃導覽列**（`.bottom-nav`）提供第一層 4 個對稱寬度的主分頁連結（`訓練日曆` / `運動統計` / `健康趨勢` / `資料完整度`），具備第二層子分頁時會將膠囊子分頁列疊加於主導覽列正上方（`#bottom-subtabs`）；頁面採內部獨立捲動容器（`.app-shell`），在 iOS Safari 瀏覽時不受網址列縮放而上下位移，並支援點擊 iPhone 頂部狀態列／動態島旁快速返回頁面頂部；透過 `sessionStorage` 自動記憶各分頁／子分頁與捲動位置（以及日曆月份日期、歷史清單篩選頁碼）以便跨頁切換比較資料，搭配 `scrollbar-gutter: stable` 與 `tabular-nums` 避免換頁跳動。上方精簡頁首保留標題、最後更新時間、快捷 **「同步」** 按鈕與 **深／淺色主題切換鈕**：

### 1. 訓練日曆 (`index.html`, `#page-calendar`)
- 支援切換全部歷史月份（例如 `2023-05` 至最新月份）與當月摘要統計（Strava 月次數／時數／距離／爬升／活動消耗熱量 ＋ Garmin 月均睡眠／HRV／靜止心率／步數／總卡路里含靜態與動態拆分／月總 EPOC 運動負荷）；**日曆網格支援滑鼠拖曳與手機觸控左右滑動切換月份**（附即時水平跟手位移回饋）。
- 桌面版於日曆格內顯示運動標籤與睡眠／HRV／EPOC／總卡路里數據，手機窄螢幕自動收斂為精簡指示點。
- **點選任意日期**：就地更新日曆下方當日詳情面板（不重整日曆結構），展開 Strava 運動紀錄（含活動卡路里、連結與 `.fit ↓` 下載）＋ Garmin 當日健康數據（睡眠、HRV、Body Battery、靜止心率、壓力、步數、飲水、**靜態／動態／總卡路里**、**Garmin EPOC 負荷與有氧／無氧效益**、體重、VO2 Max）。

### 2. 運動統計 (`sport.html`, `#page-sport` — 含第二層 5 個子分頁)
- **總覽里程碑**：近 `7 / 30 / 90` 天的活動次數、總時數、總距離與總爬升；以及生涯騎乘總計、單次最長距離、單次最大爬升、100 公里級（95–108 km）最快整場，**均附 Strava 活動頁直達連結與 `.fit ↓` 原始檔下載連結**（`https://www.strava.com/activities/<id>/export_original`）。
- **趨勢圖表**：近 90 天運動種類（`Ride`、`VirtualRide`、`Run` 等）時間占比堆疊條、近 `12 週` 與近 `12 個月` 總運動時數長條圖，以及 **Garmin 每週總 EPOC 運動負荷（近 12 週）** 長條圖（所有 SVG 圖表與占比條皆支援**滑鼠點擊／滑過／拖曳**及**觸控點擊／左右拖曳刮擦**，即時顯示垂直準線、高亮節點與詳細數值）。
- **歷史活動清單**：預設顯示當前月份，提供年度／月份下拉與關鍵字搜尋框；每頁固定顯示 10 筆，超過 10 筆時以縮略頁碼分頁（例：`1 2 …… 10 11`）呈現，並**支援手機／滑鼠左右滑動拖曳切換分頁**（附預覽提示與滑動過場動畫），每筆皆附可點擊活動名稱與 `.fit ↓` 原始檔下載連結；手機寬度（`<= 640px`）自動轉為活動卡片。
- **運動統計與最佳**：列舉所有運動歷史累計與單次最長紀錄，以及 `1500 / 3000 / 5000 / 10000 公尺`、半馬、全馬跑步整場最佳成績（無紀錄顯示「尚無資料」）。
- **星號路段**：自動從 `strava/starred_segments.json` 比對全部已快取 `detail.json` 的 `segment_efforts`，統計各星號路段挑戰次數、官方 PR、最高爬坡 **VAM（m/h）**，主要功能包含：
  - **路段管理系統與群組篩選**：群組膠囊列最前方提供圖示按鈕（附 ToolTip）開啟管理彈窗（z-index 高於底部導覽列不遮蔽），支援新增／著色群組、批次移動路段、自訂路段別名（附一鍵復原原名與顯示 Strava 原名）、釘選、目標完賽時間（於圖表繪製參考線）、備註與快速編輯列；設定透過 `POST /api/starred-prefs` 同步寫回 `starred_prefs.json`。
  - **互動路線地圖與連動高度坡面圖**：路段摘要下方預設展開地圖卡片（`#seg-map-details`），設定 `GOOGLE_MAPS_API_KEY` 時使用純淨 Google 街道地圖（否則自動切換 Leaflet / OpenStreetMap 與離線 SVG 路線圖），並支援「Google 地圖」外開與「重設視野」。地圖下方附**高度坡面圖**（依坡度分色 `<3%` / `3–6%` / `6–9%` / `≥9%`），滑鼠懸停或觸控拖曳坡面圖時與地圖路線定位點即時雙向連動。
  - **互動趨勢圖與可排序明細／總覽表**：切換 **VAM／均速／耗時** 互動折線圖（並註明 Strava 官方重複同級 PR 的保留機制）；歷次挑戰明細移除所屬活動改以**日期連結跳轉訓練日曆**，完賽時間與右對齊 `PR` 標籤並排顯示，表格標題欄皆支援自訂排序；手機版挑戰明細與全部星號路段總覽皆收斂為「單行卡片、一次僅展開一列細項」，且 Strava 外開連結僅於展開後啟用，避免滑動誤觸跳轉。

### 3. 健康趨勢 (`health.html`, `#page-health` — 含第二層 3 個子分頁)
- **睡眠分析**：近 30 天平均睡眠時數與分數、本月 vs 上月平均對比、近 30 天逐晚時數柱狀圖、睡眠分數折線圖，以及深睡／REM／淺睡平均組成比例。
- **恢復與壓力**：Garmin EPOC 負荷總覽（近 7 天總負荷、急慢性負荷比 ACWR、最新單日 EPOC）、**近 30 天每日 EPOC 與 7 日滾動累積負荷圖表**，以及夜間平均 HRV（`ms`）與靜止心率（`bpm`）雙線圖、Body Battery 每日最高／最低折線圖與每日壓力折線圖。
- **步數與身體組成**：近 30 天每日步數達標著色柱狀圖、全部歷史 VO2 Max（最大攝氧量）變化折線圖（點選／拖曳任一點即顯示當日 Strava 活動捷徑與「在日曆中檢視」／「在活動清單中檢視」快速跳轉按鈕）、最新體重／BMI／體脂與 Garmin 體能年齡。

### 4. 資料完整度 (`sync.html`, `#page-sync`)
- 精簡為單一張完整度卡片與**唯一一顆「同步」按鈕**（排程進行時切換為「暫停」）。
- 顯示 Strava 詳情進度條、15 分鐘／每日剩餘 API 額度、Garmin 涵蓋期間／檔案與錯誤數；點擊「同步」（`POST /api/sync/smart`）會並行執行 Garmin 與 Strava 更新（Garmin 區間／快照／逐日明細具短期 TTL 快取，Strava 僅於發現新活動時強制刷新星號路段，無任何變動時自動略過 `data.js` 重建，單次請求透過 `generate_dashboard_bundle()` 直接產出完整 `payload` 避免重複聚合）；若資料量超過安全額度將自動啟動背景排程（`AutoBackfillManager`）並依剩餘額度動態節流分批補齊至 100%。
- Garmin 20 類健康／負荷與設定覆蓋天數表、尚缺 `detail.json` 活動清單（附 `.fit ↓` 連結）預設收合於 `<details>` 折疊區塊內。

---

## 目錄結構與常用指令

```text
dashboard/
├── index.html            # 訓練日曆主頁
├── sport.html            # 運動統計（含 5 個第二層子分頁）
├── health.html           # 健康趨勢（含 3 個第二層子分頁）
├── sync.html             # 資料完整度與同步頁面
├── assets/
│   ├── styles.css        # 共用 RWD 樣式與深／淺色 CSS 變數
│   ├── app.js            # 多頁共用渲染、分頁控制與主題切換邏輯
│   └── data.js           # 預聚合個人數據（已列於 .gitignore）
├── icons/                # 專屬 SVG 圖示與 favicon.svg
├── completeness.py       # Garmin / Strava 本機完整度稽核與遠端比對
├── auto_sync.py          # 跨 15 分鐘視窗自動排程與 smart_sync 並行引擎
├── generate_dashboard.py # 多頁 HTML 與 data.js 產生器（含 generate_dashboard_bundle）
├── qr_terminal.py        # 零依賴純 Python 終端機 QR Code 產生器
├── starred_prefs.py      # 星號路段管理系統設定（別名／群組／目標）持久化
└── serve.py              # 本機互動 HTTP 伺服器與同步／設定 API
```

```bash
# 重新生成多頁靜態 HTML 與 assets/data.js
python dashboard/generate_dashboard.py

# 啟動本機互動伺服器（預設 127.0.0.1:8765）
python dashboard/serve.py

# 開放區網手機連線（自動於終端機印出 QR Code）並自動排程補齊缺漏資料
python dashboard/serve.py --lan --auto-sync
```

Windows 環境可直接雙擊 `dashboard/啟動儀錶板.bat`，腳本會自動偵測已安裝相依套件的 Python 環境並以 `--lan --auto-sync` 模式啟動，於終端機印出區網網址與可直接掃描的 QR Code。
