# Garmin + Strava 整合 MCP（繁體中文）

讓你的 AI 助理透過單一 MCP Server 同時讀取：
- **Garmin Connect（健康數據）**：睡眠、HRV、Body Battery、靜止心率、壓力、每日步數、體重、VO2 Max、血氧與體能年齡。
- **Strava（運動紀錄）**：活動清單、單筆活動詳情、跑步個人最佳成績、各運動項目歷史統計與完整活動同步。

所有金鑰與資料只存在你自己的電腦；針對 **Strava 免費 API 頻率限制（每 15 分鐘 100 次讀取 / 每日 1,000 次讀取）**，內建 Header 即時監控、安全額度保留、本機增量快取與 6 小時 Access Token 快取，避免誤燒額度或觸發 429 限流。

## 第一步：準備金鑰

### 1. Garmin Personal API Key（健康數據）
1. 用電腦瀏覽器登入 [Garmin Connect 網頁版](https://connect.garmin.com)
2. 進「設定 -> 個人 API 金鑰」（Personal API Key）
3. 建立金鑰並複製保存（只顯示一次）

### 2. Strava API 憑證（運動紀錄）
1. 登入 [Strava API 設定頁](https://www.strava.com/settings/api) 取得 `STRAVA_CLIENT_ID` 與 `STRAVA_CLIENT_SECRET`
2. 透過 OAuth2 授權取得帶有 `activity:read_all,read` 權限的 `STRAVA_REFRESH_TOKEN`

## 第二步：安裝

需要 Python 3.10 以上：

```bash
cd D:\garmin-personal-mcp-zh
pip install -e .
```

安裝後可使用 `garmin-strava-mcp`（或相容舊指令 `garmin-personal-mcp`）。

## 第三步：接上你的 AI 工具

把以下單一設定加進 MCP 設定檔（如 `claude_desktop_config.json`、`.cursor/mcp.json`、Antigravity `mcp_config.json`），即可同時替代原本分開的 Garmin 與 Strava MCP：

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

若本機目錄下已有 `.env`，Server 也會自動載入作為預設值（MCP 設定檔中的 `env` 優先順序較高）。

## 工具清單

### Garmin 健康數據
| 工具 | 用途 |
|---|---|
| `garmin_profile` | Garmin 帳號設定與體重目標 |
| `garmin_sleep` | 睡眠時長、分數、深睡／REM／淺睡組成 |
| `garmin_recovery` | HRV、Body Battery、靜止心率、壓力 |
| `garmin_daily` | 每日步數、距離與目標 |
| `garmin_health_metrics` | 體重趨勢、VO2 Max、SpO2 血氧與體能年齡 |
| `garmin_sync_health` | 將 Garmin 健康歷史同步到本機（可中斷續跑，略過已完成舊區段） |

### Strava 運動紀錄（含免費 API 限流保護）
| 工具 | 用途 |
|---|---|
| `strava_profile` | 選手資訊、官方近期／今年／生涯統計與最新一筆活動 |
| `strava_activities` | 依日期區間與運動種類查活動清單（優先讀本機增量快取） |
| `strava_activity_detail` | 單筆活動詳情（含分段 splits、best efforts、裝備），讀後快取於本機 |
| `strava_personal_bests` | 1500／3000／5000／10000 公尺、半馬、全馬最佳成績 |
| `strava_sport_records` | 每種運動的歷史紀錄：次數、總時數、總距離、總爬升、最長距離與時長 |
| `strava_sync_all` | 增量同步活動至本機（每頁 200 筆節省額度，`detail` 採 `detail_budget` 限量） |
| `strava_rate_limit` | 查看目前 Strava 15 分鐘／每日讀取額度、重設時間與本機快取數量 |

### 整合分析與雙平台同步
| 工具 | 用途 |
|---|---|
| `fitness_summary` | 結合指定天數的 Strava 運動量與 Garmin 睡眠／HRV／靜止心率／壓力／步數 |
| `fitness_sync_all` | 一鍵同步 Garmin 健康數據與 Strava 運動紀錄到本機（預設 `~/garmin-strava-data`） |

## Strava 免費 API 速率限制設計說明

Strava 免費 API 限制為 **每 15 分鐘 100 次讀取 / 每日 1,000 次讀取**（總請求上限為 200 / 2,000）。本專案採用以下保護機制：

1. **Header 即時追蹤**：每次請求皆讀取 `X-ReadRateLimit-Usage` / `X-ReadRateLimit-Limit` 並持久化至 `strava/rate_limit.json`。
2. **安全額度保留**：查詢與批次同步會保留安全緩衝（如 15 分鐘留 3~10 次、每日留 20~50 次），接近上限時自動停止批次並回報重設時間，不盲目重試耗盡額度。
3. **增量與本地快取**：
   - `activities_index.json` 以每頁 200 筆（`per_page=200`）抓清單，1,000 筆運動僅需 5 次讀取；之後僅以 `after` 增量更新，並設 5 分鐘 TTL。
   - 單筆 `detail.json` 讀過即存本機，再次查詢 0 次 API 消耗。
   - OAuth Access Token 快取於 `.token_cache.json`（效期內重複啟動免重刷）。
