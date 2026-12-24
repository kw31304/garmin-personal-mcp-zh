# 雲端版（iPhone 獨立瀏覽與 Vercel 託管）

本專案提供兩種雲端模式，讓你不開家用電腦也能在 iPhone 或其他裝置使用：

---

## 方案一：Vercel 雲端整合儀錶板（推薦・支援 iPhone PWA 與金鑰託管）

透過根目錄的 [app.py](../app.py)、[vercel.json](../vercel.json) 與 [dashboard/blob_store.py](../dashboard/blob_store.py)，可將完整多頁整合儀錶板免費部署至 **Vercel**，並搭配 **Private Vercel Blob** 保存歷史快取與 **Vercel Schedules** 每 15 分鐘自動排程補齊。

### 功能與安全設計
- **Secret 金鑰託管**：`GARMIN_PERSONAL_API_KEY`、`STRAVA_*`、`GOOGLE_MAPS_API_KEY`、`DASHBOARD_PASSCODE` 與 `CRON_SECRET` 全數存於 Vercel **Secret** 環境變數，不進前端或 Git 版控。
- **自訂密碼登入畫面（Cookie Session）**：保護全部 HTML 頁面、`/assets/data.js` 與同步 API，登入後於瀏覽器／iPhone PWA 保持 30 天免重複輸入。
- **Google Maps 網域白名單**：上線取得 `https://<你的專案>.vercel.app` 後，即可在 Google Cloud Console 將 `GOOGLE_MAPS_API_KEY` 的應用程式限制鎖定為該網域，防止外部盜用。
- **從頭雲端補抓＋排程接力＋自動快取升級**：首次按「同步」會透過 `max_seconds` 安全斷點先行保存進度至 Private Blob，再由 `vercel.json` 定義的 `*/15 * * * *` 排程（`/api/cron/sync`）持續把所有歷史資料接力抓齊；每次版本更新若調整聚合格式（例如新增活動鄉鎮 `geo_cache.json` 解析），首次載入時即會自動從 `archive.tar.gz` 升級並回寫新版 `payload.json.gz`。

### 部署步驟
1. 將專案推送至 GitHub（個人資料夾與 `.env` 均已由 `.gitignore` 排除）。
2. 在 [Vercel Dashboard](https://vercel.com/new) 匯入本倉庫（或安裝 CLI 執行 `npx vercel`）：
   - Framework Preset 可維持 **FastAPI / Other**（Vercel 會自動偵測根目錄 `app.py` 與 `requirements.txt`）。
3. 前往專案 **Storage → Create Database → Blob** 建立一個 **Private** 存取權限的 Blob Store 並連結至此專案。
4. 前往專案 **Settings → Environment Variables** 新增以下 **Secret** 變數：
   - `DASHBOARD_PASSCODE`：自訂儀錶板解鎖密碼
   - `CRON_SECRET`：任意 16 字元以上隨機字串（用於保護 `/api/cron/sync`）
   - `GARMIN_PERSONAL_API_KEY`
   - `STRAVA_CLIENT_ID`、`STRAVA_CLIENT_SECRET`、`STRAVA_REFRESH_TOKEN`
   - `GOOGLE_MAPS_API_KEY`（選填；填寫後請同步到 Google Cloud Console 限制僅允許 `https://<你的專案>.vercel.app/*`）
5. 觸發 **Redeploy** 後，用 iPhone Safari 開啟專案網址輸入密碼登入，點「分享 → 加入主畫面」即成為獨立運作的 iPhone PWA。
6. 登入後前往「資料完整度 → 同步」啟動首次雲端抓取（之後每 15 分鐘由排程自動接力直到 100%）。

---

## 方案二：Cloudflare Workers 輕量 MCP（AI 助理遠端連接）

如果只需要手機版／網頁版 AI 助理查詢近期摘要，可使用 `cloud/` 的輕量 Workers 版本：

取捨先講清楚：
- 雲端 MCP 版只查最近資料（某一天健康摘要、最近 20 筆運動）；完整歷史同步與圖表儀錶板請用上方的 **Vercel 方案** 或電腦本機版。
- 金鑰存在 Cloudflare 的環境變數裡，不在本機。
- 網址用你自己設的 `MCP_ACCESS_TOKEN` 保護，不要外流。

### 部署步驟
1. 註冊免費 Cloudflare 帳號。
2. 在 `cloud/` 資料夾執行 `npx wrangler deploy`（或用 Cloudflare 後台上傳 `worker.js`）。
3. 設定兩個環境密碼（Secrets）：
   - `GARMIN_PERSONAL_API_KEY`：你的 Garmin Personal API 金鑰
   - `MCP_ACCESS_TOKEN`：自己設一組長密碼
4. 部署完成拿到網址，例如 `https://garmin-personal-mcp-cloud.<你的帳號>.workers.dev`
5. 在 AI 的遠端 MCP 連接器填入 `<網址>/mcp`，並帶上 `Authorization: Bearer <MCP_ACCESS_TOKEN>`。
6. 也可以直接用瀏覽器或捷徑查：`<網址>/health?token=<MCP_ACCESS_TOKEN>`
