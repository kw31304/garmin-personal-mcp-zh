# Garmin + Strava 整合儀錶板指南

本專案已內建完整儀錶板產生器（`dashboard/generate_dashboard.py`）與本機互動伺服器（`dashboard/serve.py`），採**空間感玻璃磨砂（Spatial Frosted Glass）多頁分頁架構**並內建**淺／深色磨砂主題切換**，亦可作為 AI 助理擴充或客製儀錶板的規格依據。

## 設計目標

- **空間感玻璃磨砂介面（Spatial Frosted Glass）**：以溫潤柔和的光影漸層背景（`.ambient-bg`）襯托半透明高模糊磨砂主視窗（`.glass-stage`）、1px 高光描邊卡片（`.card`）與翡翠青重點主卡（`.card-accent`），強調留白、層次與簡單俐落的操作體驗。
- **多頁分離與離線可用**：產生 4 個主分頁 HTML（`dashboard/index.html`、`sport.html`、`health.html`、`sync.html`），搭配共用樣式/腳本（`dashboard/assets/styles.css`、`assets/app.js`）、專屬 SVG 圖示資料夾（`dashboard/icons/`）與預聚合資料檔（`dashboard/assets/data.js`，已列於 `.gitignore`），同時支援本機 `serve.py` 與直接雙擊 `file://` 開啟；核心圖表（平滑貝茲漸層折線圖、圓頂膠囊柱狀圖、互動甜甜圈占比圖）皆為零依賴內建 SVG 繪製，`sport.html` 星號路段地圖於有網路時載入 Google 街道地圖（需 `.env` 設定 `GOOGLE_MAPS_API_KEY`）或 Leaflet / OpenStreetMap 圖磚，離線時自動降級為 SVG 路線圖。
- **淺／深色磨砂主題切換**：預設採暖光日光磨砂淺色主題（`data-theme="light"`），右上角圓形 `#theme-toggle` 按鈕使用 `icons/moon.svg` / `icons/sun.svg` 切換淺色與深色曜石磨砂主題並持久化於 `localStorage`（`gs_theme`）。
- 嚴格遵守**「資料先聚合、只用真實數據、不補假數字」**原則；任何缺失的欄位一律顯示「尚無資料」或「—」。
- **全面兼容手機瀏覽（Mobile-First RWD）**：支援 `360px` 至桌面寬度、零水平捲動、觸控友善分頁切換與圖表拖曳刮擦提示，窄螢幕下表格自動轉換為卡片式排版。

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
  - `strava/geo_cache.json`：戶外活動起始座標 `lat,lng`（`0.001°` 網格）反向地理編碼「縣市．鄉鎮市區」快取
  - `strava/rate_limit.json`：Strava API 官方 Response Header 額度快照
- **Garmin 健康與負荷數據**（共 20 類）：
  - 區間健康資料：`sleep_summaries/`、`hrv_summaries/`、`body_battery/`、`daily_summaries/`（含靜態／動態／總卡路里）、`steps/`、`stress/`、`weight/`、`vo2_max/`、`hydration/`、`wellness_activity_summaries/`、`effective_weight_goals/`
  - 輕量活動負荷摘要：`activities/activities_index.json`（含每日與單次 `activityTrainingLoad` EPOC、有氧／無氧訓練效果與訓練標籤，不抓 `.fit` 檔）
  - 帳號與設定快照：`fitness_age/`、`heart_rate_zones/`、`user_profile_settings/`、`activity_types/`
  - 逐日高明細曲線（僅針對有紀錄日期抓取）：`daily_sleep/`、`daily_hrv/`、`daily_spo2/`、`daily_heart_rate/`

若本機尚無資料，先執行 `fitness_sync_all` 或從儀錶板的「資料完整度」分頁點擊「同步」。

---

## 空間感磨砂版面與多層導覽規格

- **頂部懸浮膠囊狀態列（`.header`）**：左側顯示 `Garmin × Strava` 雙色識別徽章，中央為內凹磨砂最後更新時間膠囊（窄螢幕自動收合），右側為快捷 **「同步」** 膠囊鈕與圓形 **淺／深色主題切換鈕**。
- **左側懸浮圓柱主導覽（`.side-rail`，桌面寬度 `> 1080px`）**：垂直膠囊磨砂工具列，當前分頁以純白實心圓標示，滑鼠懸停展開浮動文字提示。
- **底部懸浮玻璃主導覽膠囊（`.bottom-nav`）**：居中懸浮於畫面底端，提供 4 個主分頁連結（`訓練日曆` / `運動統計` / `健康趨勢` / `資料完整度`），當前分頁以純白膠囊高亮顯示；手機版自動轉為四欄等寬觸控導覽列。
- **頁面去框與吸頂膠囊子分頁（`#bottom-subtabs`）**：`訓練日曆`、`運動統計`、`健康趨勢` 三個主要頁面已移除頂部主標題／說明文字與外層 `.glass-stage` 框線以擴大內容空間；「運動統計」（4 頁）與「健康趨勢」（3 頁）的子分頁導航列改為**純 SVG 圖示**並**吸頂固定**於頂部膠囊欄下方，且在主頁面**左右滑動即可切換子分頁**（自動避開地圖、圖表游標與多頁歷史清單）。
- **無刷新軟切換、PWA 下拉重整與狀態記憶**：分頁間採無刷新 Soft Navigation（預抓腳本與局部替換 DOM），搭配 `initPullToRefresh()` 支援 iPhone PWA 下拉重新整理與頂部狀態列回頁首；透過 `sessionStorage` 自動記憶各分頁／子分頁與捲動位置（以及日曆月份日期、歷史清單篩選頁碼）。

### 1. 訓練日曆 (`index.html`, `#page-calendar`)
- **iPhone 行事曆式置頂固定日曆＋可滑動底部清單**：整個日曆區移出外層容器並**吸頂固定於上方**，僅下方清單區（`.cal-bottom-scroll`）可獨立捲動；選取日期時（搭配雙色霓虹呼吸燈外框）於下方依序顯示置頂的 **「Garmin 健康數據（整日）」** 列與當日 Strava 活動名稱列表，並於月曆與清單最底部整合當月運動總計與 Garmin 月均健康／月總 EPOC 摘要。
- **活動起始鄉鎮與器材自動標示**：戶外有 GPS 活動於起始時間右方並列顯示由 [geocoder.py](../src/garmin_personal_mcp/geocoder.py) 解析並快取的 **「縣市．鄉鎮市區」**（例：`19:56 新北市．新店區`、`08:30 彰化縣．彰化市`）；室內訓練台、虛擬騎乘（`VirtualRide`）或無座標活動則依運動類型自動標示 **訓練台**、**跑步機**、**重訓器材** 或 **運動器材**。
- **手勢操作詳情彈窗／底部抽屜**：點擊清單中任一列（健康或活動）即開啟 `#cal-act-modal` 顯示完整指標、`在 Strava 開啟` 與 `.fit ↓` 下載連結；彈窗支援**下滑關閉回到日曆**，以及**左右滑動（或點分頁圓點／方向鍵）切換當日 Garmin 健康與各筆活動詳情**。
- **左右滑動切換月份**：支援滑鼠拖曳與手機觸控左右滑動切換歷史月份（附即時位移與預覽標籤）。

### 2. 運動統計 (`sport.html`, `#page-sport` — 吸頂純 SVG 圖示 4 子分頁，支援左右滑動切換)
- **總覽與趨勢**：整合為單一**「總覽與趨勢」旗艦主卡**（一組 `週／月／年` 切換鈕＋目標設定按鈕＋左右滑動／箭頭瀏覽歷史期別，上半部顯示當期運動量與圓環多運動目標進度／達標發光燈效，下半部依上方瀏覽區間動態對齊近 12 週／近 12 個月／歷年長條圖並支援 **時數／距離／爬升／次數** 切換與雙向點選連動），下方銜接**近 90 天運動種類占比甜甜圈環形圖＋橫向進度條**與 **Garmin 每週總 EPOC 運動負荷（近 12 週）**（所有互動圖表提示標籤皆置於圖表上方以免觸控滑動被拇指遮擋）。
- **歷史活動清單**：預設顯示當前月份，提供年度／月份下拉、膠囊關鍵字搜尋框與「本月／全部」快捷按鈕；每頁固定顯示 10 筆，超過 10 筆時以膠囊縮略頁碼分頁（例：`1 2 …… 10 11`）呈現，並**支援手機／滑鼠左右滑動拖曳切換分頁**（附預覽提示與滑動過場動畫），每筆皆附可點擊活動名稱與 `.fit ↓` 原始檔下載連結；手機寬度（`<= 640px`）自動轉為活動卡片。
- **運動統計與最佳**：列舉 **騎乘里程碑 4 卡**（生涯騎乘總計、單次最長距離、單次最大爬升、100 公里級 95–108 km 最快整場，均附 Strava 活動頁直達連結與 `.fit ↓` 下載連結）、各運動項目歷史累計與單次最長紀錄，以及 `1500 / 3000 / 5000 / 10000 公尺`、半馬、全馬跑步整場最佳成績（無紀錄顯示「尚無資料」）。
- **星號路段**：自動從 `strava/starred_segments.json` 比對全部已快取 `detail.json` 的 `segment_efforts`，統計各星號路段挑戰次數、官方 PR、最高爬坡 **VAM（m/h）**，主要功能包含：
  - **路段管理系統與群組篩選**：群組膠囊列最前方提供圖示按鈕（附 ToolTip）開啟毛玻璃管理彈窗（z-index 高於底部導覽列不遮蔽），支援新增／著色群組、批次移動路段、自訂路段別名（附一鍵復原原名與顯示 Strava 原名）、釘選、目標完賽時間（於圖表繪製參考線）、備註與快速編輯列；設定透過 `POST /api/starred-prefs` 同步寫回 `starred_prefs.json`。
  - **互動路線地圖與連動高度坡面圖**：路段摘要下方預設展開地圖卡片（`#seg-map-details`），設定 `GOOGLE_MAPS_API_KEY` 時使用純淨 Google 街道地圖（否則自動切換 Leaflet / OpenStreetMap 與離線 SVG 路線圖），並支援「Google 地圖」外開與「重設視野」。地圖下方附**高度坡面圖**（依坡度分色 `<3%` / `3–6%` / `6–9%` / `≥9%`），滑鼠懸停或觸控拖曳坡面圖時與地圖路線定位點即時雙向連動。
  - **互動趨勢圖與可排序明細／總覽表**：切換 **VAM／均速／耗時** 分段膠囊與平滑漸層折線圖（並註明 Strava 官方重複同級 PR 的保留機制）；歷次挑戰明細以**日期連結跳轉訓練日曆**，完賽時間與右對齊 `PR` 標籤並排顯示，表格標題欄皆支援自訂排序；手機版挑戰明細與全部星號路段總覽皆收斂為「單行卡片、一次僅展開一列細項」，且 Strava 外開連結僅於展開後啟用，避免滑動誤觸跳轉。

### 3. 健康趨勢 (`health.html`, `#page-health` — 吸頂純 SVG 圖示 3 子分頁，支援左右滑動切換)
- **睡眠分析**：頂部 4 欄 KPI 摘要（近 30 天平均睡眠翡翠青主卡、本月 vs 上月附漲跌膠囊標籤、近 30 天 HRV、日均步數與壓力）；下方非對稱雙欄呈現近 30 天每晚睡眠時數膠囊柱狀圖與 **深睡／REM／淺睡甜甜圈占比圖＋橫向進度條**，並於最下方呈現近 30 天睡眠分數平滑漸層面積圖。
- **恢復與壓力**：Garmin EPOC 負荷總覽（近 7 天總負荷主卡、急慢性負荷比 ACWR、最新單日 EPOC），搭配頂部吸頂同步提示條（`.hl-sync-bar`）與上下堆疊圖表（每日 EPOC 柱狀圖、7 日滾動累積負荷、夜間平均 HRV 與靜止心率、Body Battery、每日壓力分數），點選或左右拖曳任一張圖表即**上下對齊同一天**並同步顯示所有指標數值與垂直準線。
- **步數與身體組成**：體重／BMI／體脂、VO2 Max 主卡與 Garmin 體能年齡三欄 KPI，下方呈現全部歷史 VO2 Max 平滑面積圖（點選／拖曳任一點即顯示當日 Strava 活動捷徑與「在日曆中檢視」／「在活動清單中檢視」快速跳轉按鈕）與近 30 天每日步數達標著色柱狀圖。

### 4. 資料完整度 (`sync.html`, `#page-sync`)
- 上方以 **4 格狀態摘要卡**清楚呈現 Strava 詳情覆蓋率（主卡）、Strava 15 分鐘／每日剩餘 API 額度、Garmin 快取檔案與涵蓋區間、錯誤區塊與連線模式。
- 下方整合單張控制卡片，搭配斜紋磨砂進度條、精準狀態標籤（依缺漏項目顯示 Strava 詳情、Garmin 逐日明細或錯誤區塊數）與**唯一一顆「同步」按鈕**（排程進行時切換為「暫停」）；點擊「同步」（`POST /api/sync/smart`）會並行執行 Garmin 與 Strava 更新（Garmin 區間／快照／逐日明細具短期 TTL 快取，Strava 僅於發現新活動時強制刷新星號路段，無任何變動時自動略過 `data.js` 重建，單次請求透過 `generate_dashboard_bundle()` 直接產出完整 `payload` 避免重複聚合）；若資料量超過安全額度將自動啟動背景排程（`AutoBackfillManager`）並依剩餘額度動態節流分批補齊至 100%。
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
│   ├── styles.css        # 由 assets/css/*.css 自動合併產出的樣式束（請勿直接手動編輯）
│   ├── app.js            # 共用入口啟動腳本、PAGE_CONFIG 模組路由與 PWA 下拉重整
│   ├── css/              # 依層級拆分的 CSS 模組（單檔上限 400 行，依檔名排序合併）
│   │   ├── 00-tokens.css       # 主題色彩變數、玻璃擬態與字體設定
│   │   ├── 01-base-nav.css     # 基礎排版、頂部膠囊導航與側邊導覽列
│   │   ├── 02-subtabs-dock.css # 吸頂子分頁按鈕、手機底部 Dock 與工具按鈕
│   │   ├── 03-cards.css        # Bento Grid 版面與 KPI 指標卡片樣式
│   │   ├── 04-calendar.css     # 訓練日曆頁置頂結構、月曆切換與清單列
│   │   ├── 05-cal-modal.css    # 日曆活動／健康詳情滑動彈窗樣式
│   │   ├── 06-cal-grid.css     # 月曆網格日期格、活動徽章與雙色霓虹選取框
│   │   ├── 07-charts.css       # SVG 圖表容器、工具提示與圖例樣式
│   │   ├── 08-tables-controls.css # 表格排序表頭、年份與圖表控制膠囊
│   │   ├── 09-starred.css      # 星號路段工作區、地圖卡片、坡面圖與管理彈窗
│   │   └── 10-responsive-ptr.css # 窄螢幕 RWD 響應式調整與 PWA 下拉重整
│   ├── js/               # 依職責拆分的離線相容前端模組（window.GS）
│   │   ├── core.js           # 共用工具、格式化、主題切換、吸頂子分頁／滑動切換與捲動記憶
│   │   ├── charts.js         # SVG 柱狀圖、平滑面積折線圖、互動甜甜圈圖與多圖表同步游標
│   │   ├── swipe.js          # 共用水平滑動手勢與換頁過場動畫
│   │   ├── sync.js           # 本機互動伺服器偵測、輪詢與資料完整度頁
│   │   ├── cal-modal.js      # 日曆活動／健康詳情雙向滑動彈窗（GS.calModal）
│   │   ├── page-calendar.js  # 訓練日曆頁（置頂固定日曆與鄉鎮／器材清單）
│   │   ├── sport-overview-data.js # 總覽週／月／年區間、目標統計與動態趨勢資料聚合
│   │   ├── sport-overview.js # 運動統計「總覽與趨勢」單卡、圓環進度與多指標長條圖互動
│   │   ├── page-sport.js     # 運動統計頁（里程碑、趨勢、歷史清單與最佳）
│   │   ├── page-health.js    # 健康趨勢頁（睡眠、EPOC／恢復、身體組成）
│   │   ├── starred-prefs.js  # 星號路段群組／別名／目標時間資料模型
│   │   ├── starred-geo.js    # 星號路段 polyline 解碼、顏色與地理轉換（GS.starredGeo）
│   │   ├── starred-elev.js   # 星號路段交互式高度坡面圖（GS.starredElev）
│   │   ├── starred-map.js    # Google Maps（AdvancedMarkerElement）／Leaflet／SVG 地圖引擎
│   │   ├── starred-modal.js  # 星號路段快速編輯列與管理系統彈窗
│   │   ├── starred-table.js  # 星號路段歷次明細與總覽表（GS.starredTable）
│   │   └── starred-ui.js     # 星號路段工作區（KPI、篩選、圖表與事件協調）
│   └── data.js           # 預聚合個人數據（已列於 .gitignore）
├── icons/                # 專屬 SVG 圖示與 favicon.svg
├── agg_garmin.py         # Garmin 每日健康／睡眠／EPOC 與日曆快取資料聚合
├── agg_strava.py         # Strava 活動、鄉鎮定位、最佳紀錄與星號路段彙整
├── completeness.py       # Garmin / Strava 本機完整度稽核與遠端比對
├── auto_sync.py          # 跨 15 分鐘視窗自動排程與 smart_sync 並行引擎
├── blob_store.py         # Private Vercel Blob 壓縮快照／Payload 存取層
├── cloud_auth.py         # Vercel 雲端 JWT Session 與環境密碼認證工具
├── cloud_sync.py         # Vercel Cloud API 路由註冊與 OAuth／排程同步處理
├── generate_dashboard.py # 多頁 HTML、CSS 合併與 data.js 產生器（含 PAGE_SCRIPTS 與 generate_dashboard_bundle）
├── manifest.webmanifest  # iPhone / PWA 加入主畫面清單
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

---

## 程式編寫與模組化規則（AI 開發規範）

為避免單一檔案無限膨脹並維持離線可用性，凡修改或擴充 `dashboard/` 內的程式碼，必須嚴格遵守以下規範：

### 1. 單檔行數紅線（File Size Budget）
- **JavaScript（`dashboard/assets/js/*.js`）**：單檔 **軟上限 350 行**、**硬上限 500 行**。
  - 若新增功能將導致檔案超過 500 行，**禁止直接疊加**，必須先拆分出獨立子模組再實作。
- **CSS（`dashboard/assets/css/*.css` 與產出檔 `styles.css`）**：
  - 所有 CSS 原始碼模組置於 `dashboard/assets/css/`（單檔上限 **400 行**）。
  - `dashboard/assets/styles.css` 為 `generate_dashboard.py`（`_build_styles_css()`）依檔名排序自動合併產出的束檔（Bundle）；修改樣式一律編輯 `assets/css/*.css` 後重新生成，**禁止直接手改 `styles.css`**。
- **Python（`dashboard/*.py`、`app.py`、`src/garmin_personal_mcp/*.py`）**：單檔上限 **500 行**；資料聚合、API 路由、認證機制、排程引擎與持久化邏輯須維持各自獨立模組。

### 2. 動工前強制檢查（Refactor-First）
- 修改任何檔案前，先檢查該檔案目前行數與職責範圍。
- 若任務涉及跨分頁功能或超過單檔行數上限，**必須先提出拆分方案（新檔名、職責、與 `window.GS` 的介面）並待確認後再改碼**，不可直接往既有檔案尾端塞入程式碼。

### 3. 架構與離線相容原則
- **零依賴與 `file://` 相容**：前端 JS 維持掛載於 `window.GS` 命名空間，不引入需編譯工具（Webpack/Vite）或會破壞 `file://` 直接開啟的原生 ES Module `import/export`。
- **職責分離**：
  - 共用工具與主題切換放 `core.js`、純圖表繪製放 `charts.js`、手勢互動放 `swipe.js`。
  - 各分頁渲染邏輯嚴格留在對應 `page-*.js`；星號路段相關功能維持 `starred-*.js` 分層，不混寫回 `page-sport.js`。
  - 若新增 JS 模組，必須同步更新 `dashboard/generate_dashboard.py` 的 `PAGE_SCRIPTS` 與 `dashboard/assets/app.js` 的 `PAGE_CONFIG`（並注意載入順序），確保靜態開啟與軟切換載入一致。
- **資料真實性**：嚴格維持「資料先聚合、只用真實數據、不補假數字」原則，缺漏欄位統一以「尚無資料」或「—」呈現。

### 4. 樣式與主題規範
- 所有顏色、陰影與毛玻璃透明度**禁止寫死色碼**，一律使用 `:root` 與 `[data-theme="dark"]` 定義的 CSS 變數，確保淺／深色主題同步生效。
- 優先撰寫 Mobile-First RWD（支援至 `360px` 寬度且零水平捲動），避免使用會被窄螢幕擠爆的多欄固定寬度表格。
