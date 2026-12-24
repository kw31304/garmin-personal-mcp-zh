# Garmin 健康 ＋ Strava 運動整合 MCP（繁體中文）

讓你的 AI 助理透過單一 MCP Server 同時讀取雙平台資料，並附帶**支援手機瀏覽的離線／互動整合儀錶板**與**智慧自動排程補齊**：

- **Garmin Connect（健康與運動負荷）**：涵蓋 20 類健康、負荷與個人設定數據（睡眠、HRV、Body Battery、靜止心率、壓力、步數、靜態／動態／總卡路里、體重、VO2 Max、飲水、心率區間、體能年齡、輕量活動 EPOC 運動負荷摘要，以及針對有紀錄日期的逐日睡眠時間軸／5 分鐘 HRV／SpO2 血氧／全天心率時間軸）。
- **Strava（運動紀錄）**：活動清單（附活動直達連結 `url` 與原始 `.fit` 下載連結 `export_original_url`）、單筆活動詳情、跑步整場最佳成績、各運動項目歷史統計、**星號路段表現追蹤＋互動路線地圖／高度坡面圖＋自訂管理系統**與完整歷史同步。
- **整合儀錶板（`dashboard/`）**：採**空間感玻璃磨砂（Spatial Frosted Glass）**設計與**淺／深色主題切換**的響應式（RWD）多頁多層分頁版面（`訓練日曆` / `運動統計` / `健康趨勢` / `資料完整度`），具備 iOS 行事曆風格**吸頂置頂日曆**（底部列表獨立捲動、顯示活動起始「縣市．鄉鎮市區」或室內器材標籤、詳情彈窗支援下滑關閉與左右切換）、「運動統計／健康趨勢」**吸頂純 SVG 圖示子分頁＋左右滑動切換**、多圖表上下同步對齊游標、平滑貝茲漸層圖表與互動甜甜圈占比圖，結合專屬 SVG 圖示資料夾（`dashboard/icons/`）、無刷新軟切換（Soft Navigation）、iOS PWA 下拉重新整理與智慧並行同步（短期 TTL 快取略過未變動資料、超過 API 安全額度自動轉背景排程）。

所有金鑰與同步資料只存在你自己的電腦（預設 `~/garmin-strava-data`），不經過第三方伺服器。

---

## 第一步：準備 API 金鑰

### 1. Garmin Personal API Key（健康數據）
1. 用電腦瀏覽器登入 [Garmin Connect 網頁版](https://connect.garmin.com)。
2. 前往「設定 → 個人 API 金鑰」（Personal API Key）。
3. 接受條款並建立金鑰（建議選一年期），**立即複製保存**（金鑰只顯示一次）。

### 2. Strava API 憑證（運動紀錄）
1. 前往 [Strava API 設定頁](https://www.strava.com/settings/api) 建立應用程式，取得 `STRAVA_CLIENT_ID` 與 `STRAVA_CLIENT_SECRET`（Authorization Callback Domain 可填 `localhost`）。
2. 在瀏覽器開啟以下授權連結（將 `<CLIENT_ID>` 換成你的 ID），勾選權限並同意：
   ```text
   https://www.strava.com/oauth/authorize?client_id=<CLIENT_ID>&response_type=code&redirect_uri=http://localhost/exchange_token&approval_prompt=force&scope=read,activity:read_all
   ```
3. 跳轉至 `http://localhost/exchange_token?code=XXXX...` 後，複製網址列中的 `code` 參數，執行以下請求換取 `refresh_token`：
   ```powershell
   Invoke-RestMethod -Method Post -Uri "https://www.strava.com/oauth/token" -Body @{
     client_id     = "<CLIENT_ID>"
     client_secret = "<CLIENT_SECRET>"
     code          = "<CODE>"
     grant_type    = "authorization_code"
   } | Select-Object refresh_token, expires_at
   ```

### 3. Google Maps API Key（選填：星號路段顯示 Google 街道地圖）
> **此步驟可完全略過**。若未填寫 `GOOGLE_MAPS_API_KEY`，儀錶板的星號路段會自動改用免費的 **OpenStreetMap（Leaflet）** 街道地圖（無網路時自動降級為內建 SVG 路線圖）。

若偏好使用 **Google 街道地圖**，請依序申請並設定防護：
1. 前往 [Google Cloud Console 憑證頁](https://console.cloud.google.com/apis/credentials) 選擇或建立專案（Google 地圖平台須啟用專案的計費帳號；`Maps JavaScript API` 每月內含 **10,000 次免費 Map loads**）。
2. 前往「[API 和服務 → 程式庫](https://console.cloud.google.com/apis/library)」，搜尋並啟用 **`Maps JavaScript API`**（本儀錶板僅使用純街道地圖，無需額外啟用其他地圖或興趣點 API）。
3. 回到「憑證」頁面點選「**建立憑證 → API 金鑰**」，複製產生的金鑰備用（將於下一步寫入 `.env` 的 `GOOGLE_MAPS_API_KEY`）。
4. **安全與免費額度防護設定（強烈建議）**：
   - **API 限制**：編輯該金鑰 →「API 限制 → 限制金鑰」，僅勾選 **`Maps JavaScript API`**。
   - **每日配額上限**：前往「Google 地圖平台 → 配額（Quotas）→ `Maps JavaScript API`」，編輯 **`Map loads per day`**，取消勾選「Unlimited」並改為 **`250～300`**（`300 × 31 = 9,300` 次/月，避免異常重載或金鑰外流時超出每月 10,000 次免費額度而產生費用）。
   - **應用程式限制（選填）**：若固定以本機／區網伺服器開啟（如 `http://localhost:8765/*`、`http://127.0.0.1:8765/*`、`http://<區網IP>:8765/*`），可於「網站」白名單加入這些網址；若會直接雙擊 `file://` 開啟 HTML 檔案，請保留為「無」並靠上一步的每日配額與 `.gitignore` 防護（勿將 `.env` 上傳至公開空間）。
5. 建議另於「帳單 → 預算和快訊」設定低額通知（如每月 \$1～\$5 USD），作為額外帳單提醒。

---

## 第二步：安裝與環境設定

需要 Python 3.12 以上（會自動安裝 `garmin-connect-personal-api-python`、`requests`、`fastapi` 與 `vercel-blob`）：

```bash
git clone https://github.com/kw31304/garmin-personal-mcp-zh.git
cd garmin-personal-mcp-zh
pip install -e .
```

安裝完成後會註冊 `garmin-strava-mcp`（與相容指令 `garmin-personal-mcp`）。

若要在本地端直接執行儀錶板或測試，可複製 `.env.example` 為 `.env`（已列於 `.gitignore`，不會被提交至 Git）並填入你的金鑰：

```env
GARMIN_PERSONAL_API_KEY=你的Garmin金鑰
STRAVA_CLIENT_ID=你的Strava_Client_ID
STRAVA_CLIENT_SECRET=你的Strava_Client_Secret
STRAVA_REFRESH_TOKEN=你的Strava_Refresh_Token
# FITNESS_DATA_DIR=~/garmin-strava-data
# GOOGLE_MAPS_API_KEY=選填：Google Maps JavaScript API 金鑰（星號路段顯示 Google 街道地圖）
```

> `GOOGLE_MAPS_API_KEY` 取得與額度防護步驟見上方「第一步 → 3. Google Maps API Key」；留空或註解掉時將自動使用免費的 OpenStreetMap（Leaflet）或離線 SVG 路線圖。

---

## 第三步：接上你的 AI 工具（MCP）

將以下單一設定加入 AI 工具的 MCP 設定檔（如 Claude Desktop、Cursor、Antigravity 等）：

```json
{
  "mcpServers": {
    "garmin-strava": {
      "command": "garmin-strava-mcp",
      "env": {
        "GARMIN_PERSONAL_API_KEY": "貼上你的 Garmin 金鑰",
        "STRAVA_CLIENT_ID": "貼上你的 Strava Client ID",
        "STRAVA_CLIENT_SECRET": "貼上你的 Strava Client Secret",
        "STRAVA_REFRESH_TOKEN": "貼上你的 Strava Refresh Token"
      }
    }
  }
}
```

> 若 `.env` 已設定好金鑰，Server 啟動時也會自動載入作為預設值；MCP 設定檔內的 `env` 優先順序較高。

---

## MCP 工具清單

### Garmin（健康數據）
| 工具 | 用途 |
|---|---|
| `garmin_profile` | Garmin 帳號設定與當前體重目標 |
| `garmin_sleep` | 睡眠時長、分數與深睡／REM／淺睡組成 |
| `garmin_recovery` | 逐日 HRV、Body Battery、靜止心率與壓力 |
| `garmin_daily` | 每日步數、距離與步數目標 |
| `garmin_health_metrics` | 體重趨勢、VO2 Max、SpO2 血氧與體能年齡 |
| `garmin_sync_health` | 同步 Garmin 全部健康與設定資料到本機（含飲水、心率區間、個人設定及精準對應有紀錄日期的逐日睡眠／HRV／SpO2／全天心率明細，可中斷續跑） |

### Strava（運動紀錄，含免費 API 限流保護、活動與原始檔連結）
| 工具 | 用途 |
|---|---|
| `strava_profile` | 選手資訊、官方近期／今年／生涯統計與最新一筆活動 |
| `strava_activities` | 依日期區間與運動種類查活動清單（優先讀取本機增量快取，附 `url` 與 `export_original_url` `.fit` 下載連結） |
| `strava_activity_detail` | 單筆活動詳情（含分段 splits、best efforts、裝備），讀後快取於本機 |
| `strava_personal_bests` | 從 Strava 跑步歷史計算 1500／3000／5000／10000 公尺、半馬、全馬整場最佳成績 |
| `strava_sport_records` | 每種運動的歷史統計：次數、總時數、總距離、總爬升、最長距離與時長 |
| `strava_sync_all` | 增量同步活動至本機（每頁 200 筆節省額度，`detail` 採 `detail_budget` 限量） |
| `strava_rate_limit` | 查看目前 Strava 15 分鐘／每日讀取額度、重設時間與本機快取狀態 |

### 整合分析與雙平台同步
| 工具 | 用途 |
|---|---|
| `fitness_summary` | 結合指定天數的 Strava 運動量與 Garmin 睡眠／HRV／靜止心率／壓力／步數 |
| `fitness_sync_all` | 一鍵同步 Garmin 健康數據與 Strava 運動紀錄到本機 |

---

## 整合儀錶板與智慧自動排程

專案內建完整儀錶板系統（詳細設計與欄位規則見 [docs/DASHBOARD.md](docs/DASHBOARD.md)）：

### 互動模式（支援手動補齊與智慧自動排程）
在 Windows 可直接雙擊 `dashboard/啟動儀錶板.bat`，或執行：

```bash
python dashboard/serve.py --lan --auto-sync
```

- **電腦瀏覽**：自動開啟 `http://127.0.0.1:8765/`
- **手機瀏覽**：同一 Wi-Fi 下可使用終端機顯示的區域網路網址（`http://<區網IP>:8765/`），或直接以手機相機掃描終端機印出的 **QR Code** 開啟，介面自動切換為手機雙欄卡片與觸控圖表。
- **空間感玻璃磨砂介面 ＋ 無框多頁導覽 ＋ 淺／深色主題切換**：採用溫潤光影磨砂玻璃風格（預設淺色日光磨砂，可於右上角切換深色曜石磨砂並記憶於 `localStorage`），搭配頂部懸浮膠囊狀態列、桌面左側懸浮圓柱主導覽與底部懸浮高亮導覽膠囊；主要瀏覽頁移除外層多餘框線與大標題，涵蓋 `訓練日曆`（`index.html`，iPhone 行事曆式置頂固定月曆＋可滑動底部清單＋自動解析「縣市．鄉鎮市區」或「訓練台／跑步機／重訓器材」標籤＋詳情彈窗支援下滑關閉與左右滑動切換當日活動與健康）、`運動統計`（`sport.html`，吸頂純 SVG 圖示 5 子分頁支援左右滑動切換、甜甜圈運動占比圖、平滑趨勢圖、左右滑動翻頁歷史清單、星號路段 VAM／PR 追蹤、Google Maps／OSM 互動路線圖與連動高度坡面圖、自訂別名與群組管理系統）、`健康趨勢`（`health.html`，吸頂純 SVG 圖示 3 子分頁支援左右滑動切換、睡眠甜甜圈、EPOC 負荷／HRV／Body Battery／壓力上下同步對齊多圖表）與 `資料完整度`（`sync.html`，4 格狀態摘要卡＋斜紋進度條）。搭配無刷新軟切換、iOS PWA 下拉重新整理與狀態記憶，並支援 iPhone 點擊頂部回頁首。
- **智慧並行同步＋自動排程**：頁首與「資料完整度」頁面皆提供單顆「同步」按鈕（`POST /api/sync/smart`），支援 **Garmin + Strava 並行同步**、Garmin 短期 TTL 快取（10–15 分鐘內重複點擊略過未過期區塊，無錯誤區塊時不額外驗證連線）、與單次雙輸出聚合；若完全無資料變動則直接略過儀錶板重建。若資料量超過 API 單輪安全額度，將自動切換為背景排程並依剩餘額度動態調整間隔，等待 `:00/:15/:30/:45 UTC` 重置後接力抓完至 100%。
- **完整度與原始檔連結**：精簡顯示 Strava 詳情進度、剩餘 API 額度與 Garmin 20 類健康／EPOC 覆蓋率，詳細明細收合於折疊區內；所有 Strava 活動名稱旁亦附上 **`.fit ↓`** 下載連結（`https://www.strava.com/activities/<id>/export_original`），供登入 Strava 後自行下載原始檔；星號路段挑戰明細亦提供日期跳轉日曆與時間／PR 對齊顯示。

### 雲端獨立模式（Vercel ＋ Private Blob ＋ iPhone PWA）
若想完全不開電腦、讓 iPhone 獨立瀏覽並從雲端定時同步，專案已內建 Vercel 部署支援（完整步驟見 [docs/CLOUD.md](docs/CLOUD.md)）：
- 由根目錄 `app.py`（FastAPI）搭配 `vercel.json` 與 `dashboard/blob_store.py` 運作，所有金鑰存為 Vercel **Secret** 環境變數。
- 內建自訂密碼登入畫面（`DASHBOARD_PASSCODE` 簽章 Cookie，保留 30 天），保護健康數據、`/assets/data.js` 與 Google Maps 金鑰。
- 使用 **Private Vercel Blob** 壓縮儲存歷史快取與預聚合結果，並透過 `Vercel Schedules` 每 15 分鐘自動排程（`/api/cron/sync`）接力補齊歷史紀錄；Safari「加入主畫面」即可當作獨立 iPhone PWA 使用。

### 純靜態離線生成
若只需產生靜態 HTML 與資料檔（無需啟動背景伺服器）：

```bash
python dashboard/generate_dashboard.py
```

輸出檔案為 `dashboard/index.html`、`sport.html`、`health.html`、`sync.html` 與個人預聚合資料 `dashboard/assets/data.js`（`data.js` 已列於 `.gitignore`，不會上傳個人數據至 GitHub）。

---

## Strava 免費 API 速率限制保護機制

Strava 免費 API 上限為 **每 15 分鐘 100 次讀取 / 每日 1,000 次讀取**（總請求上限為 200 / 2,000）。本專案採用以下機制避免觸發 429 封鎖：

1. **Header 即時讀取（非盲目估算）**：每次收到 Strava API 回應即解析 `X-ReadRateLimit-Usage` / `X-ReadRateLimit-Limit`（與 `X-RateLimit-*`），記錄至 `strava/rate_limit.json`；僅在跨入尚未發送請求的新 15 分鐘／UTC 跨日視窗時，依官方重置時間將用量歸零。
2. **安全額度緩衝**：一般查詢保留安全餘量，批次補齊與自動排程預設保留 15 分鐘 `10` 次、每日 `50` 次緩衝，到達門檻即停止並進入重置等待。
3. **增量、TTL 快取與動態節流**：
   - **Strava**：`activities_index.json` 以 `per_page=200` 分頁增量抓取並偵測新增／變動活動（`new_activities` / `changed_activities`）；星號路段（`starred_segments.json`）僅在發現新活動時強制更新，否則沿用 15 分鐘 TTL 快取；單筆活動 `detail.json` 與路段串流 `segments/streams/<id>.json` 下載後永久快取於本機；補抓時依剩餘 15 分鐘額度動態調整請求間隔（`0.05s～0.35s`）。
   - **Garmin**：近期健康區間與活動索引採 `600s`、高解析逐日明細與健齡採 `900s`、靜態帳號／心率區間快照採 `43200s` 本機 TTL 快取，短時間內重複點擊同步不會重複請求 API（指定強制重抓仍會更新）。
   - **OAuth Access Token**：快取於 `.token_cache.json`（效期內重啟免重刷）。

---

## 專案結構與測試

```text
garmin-personal-mcp-zh/
├── src/garmin_personal_mcp/
│   ├── config.py          # .env 載入、日期解析與 JSON 讀寫工具
│   ├── garmin_client.py   # Garmin Connect 健康數據客戶端與同步工具
│   ├── strava_client.py   # Strava API v3 客戶端、Header 限流追蹤與快取
│   └── server.py          # stdio JSON-RPC 2.0 MCP Server
├── dashboard/
│   ├── assets/            # 樣式（styles.css）、入口（app.js）、模組化腳本（js/*.js）與 data.js
│   ├── icons/             # 專屬 SVG 圖示與 favicon.svg
│   ├── auto_sync.py       # 跨 15 分鐘視窗本機自動排程補齊引擎
│   ├── blob_store.py      # Private Vercel Blob 壓縮快照／Payload 存取層
│   ├── completeness.py    # Garmin / Strava 本機完整度稽核與遠端比對
│   ├── generate_dashboard.py # 多頁多層 RWD HTML 與 data.js 產生器（單次 Bundle 輸出）
│   ├── manifest.webmanifest  # iPhone / PWA 安裝資訊檔
│   ├── qr_terminal.py        # 零依賴純 Python 終端機 QR Code 產生器
│   ├── serve.py              # 本機互動 HTTP 伺服器與同步／偏好 API
│   ├── starred_prefs.py      # 星號路段管理系統設定（別名／群組／目標）持久化
│   └── 啟動儀錶板.bat        # Windows 一鍵啟動腳本（含 --lan --auto-sync）
├── app.py                 # Vercel FastAPI 入口（密碼 Cookie 登入、Blob 與排程端點）
├── requirements.txt       # Vercel Python 相依套件清單
├── vercel.json            # Vercel Fluid Compute 與每 15 分鐘排程設定
├── docs/
│   ├── DASHBOARD.md       # 儀錶板規格與擴充指南
│   ├── EXTENDING.md       # 新增 MCP 工具開發指南
│   └── CLOUD.md           # Vercel 與 Cloudflare Workers 雲端版說明
└── tests/
    └── test_mcp.py        # 單元與伺服器端點整合測試
```

執行單元測試：

```bash
python -m unittest discover -s tests -v
```

---

## 授權

MIT。Garmin、Garmin Connect 為 Garmin Ltd. 的商標；Strava 為 Strava, Inc. 的商標；本專案與兩者皆無隸屬關係，使用各平台 API 須遵守其各自服務條款。
