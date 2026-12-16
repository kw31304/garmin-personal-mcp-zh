# Garmin + Strava 整合儀錶板指南

本專案已內建完整儀錶板產生器（`dashboard/generate_dashboard.py`）與本機互動伺服器（`dashboard/serve.py`），亦可作為 AI 助理依照真實資料製作或擴充單檔 HTML 儀錶板的規格依據。

## 設計目標

- 產生單檔離線可開啟的 HTML 儀錶板（`dashboard/index.html`），CSS 與原生 JS 全數內嵌，無須外部 CDN 或後端即可檢視。
- 嚴格遵守**「資料先聚合、只用真實數據、不補假數字」**原則；任何缺失的欄位一律顯示「尚無資料」或「—」。
- **全面兼容手機瀏覽（Mobile-First RWD）**：支援 `360px` 至桌面寬度、零水平捲動、觸控友善分頁切換與圖表點擊提示，窄螢幕下表格自動轉換為卡片式排版。

---

## 資料來源與檔案位置

優先讀取本機同步資料夾（`fitness_sync_all` 輸出位置，預設 `~/garmin-strava-data`）：

- **Strava 運動紀錄**：
  - `strava/activities_index.json`：全部活動摘要索引（含活動 ID、名稱、種類、距離、移動時間、爬升、平均心率、功率、`url` 與 `export_original_url` 原始 `.fit` 下載連結）
  - `strava/athlete_profile.json`：選手檔案與官方 `stats` 統計
  - `strava/activities/<id>/detail.json`：單筆詳細紀錄
  - `strava/rate_limit.json`：Strava API 官方 Response Header 額度快照
- **Garmin 健康數據**（共 19 類）：
  - 區間健康資料：`sleep_summaries/`、`hrv_summaries/`、`body_battery/`、`daily_summaries/`、`steps/`、`stress/`、`weight/`、`vo2_max/`、`hydration/`、`wellness_activity_summaries/`、`effective_weight_goals/`
  - 帳號與設定快照：`fitness_age/`、`heart_rate_zones/`、`user_profile_settings/`、`activity_types/`
  - 逐日高明細曲線（僅針對有紀錄日期抓取）：`daily_sleep/`、`daily_hrv/`、`daily_spo2/`、`daily_heart_rate/`

若本機尚無資料，先執行 `fitness_sync_all` 或從儀錶板的「資料完整度」分頁點擊「一鍵自動同步」。

---

## 四大分頁規格

### 1. 運動 (`Strava`)
1. **近況運動量**：近 `7 / 30 / 90` 天的活動次數、總時數、總距離與總爬升（標明精確日期範圍）。
2. **主運動里程碑（騎乘）**：生涯騎乘總次數／距離／時數／爬升、單次最長距離、單次最大爬升、100 公里級（95–108 km）最快整場，**均附 Strava 活動頁直達連結與 `.fit ↓` 原始檔下載連結**（`https://www.strava.com/activities/<id>/export_original`）。
3. **近 90 天運動種類占比**：依運動種類（`Ride`、`VirtualRide`、`Run` 等）計算時數與百分比堆疊條。
4. **訓練量趨勢圖**：近 `12 週` 與近 `12 個月` 總運動時數長條圖（SVG 響應式，點擊或滑過顯示小時、距離與次數）。
5. **最近 10 筆活動列表**：日期、種類、可點擊活動名稱（附 `.fit ↓` 原始檔下載連結）、距離、移動時間、爬升、平均心率與平均功率；手機寬度（`<= 640px`）自動轉為活動卡片。
6. **各運動種類歷史統計 & 跑步整場最佳成績**：列舉所有運動累計與單次最長紀錄，以及 `1500 / 3000 / 5000 / 10000 公尺`、半馬、全馬整場最佳成績（無紀錄顯示「尚無資料」）。

### 2. 健康 (`Garmin`)
1. **睡眠總覽與趨勢**：近 30 天平均睡眠時數與分數、本月 vs 上月平均對比、近 30 天逐晚時數柱狀圖、睡眠分數折線圖，以及深睡／REM／淺睡平均組成比例。
2. **恢復趨勢（近 30 天）**：夜間平均 HRV（`ms`）與靜止心率（`bpm`）雙線圖、Body Battery 每日最高／最低折線圖。
3. **日常與身體組成**：近 30 天每日壓力折線圖、每日步數達標著色柱狀圖、最新體重／BMI／體脂、VO2 Max 與 Garmin 體能年齡。

### 3. 訓練 vs 恢復 (`Combo`)
- 將近 30 天 **Strava 每日訓練時數** 與 **Garmin 睡眠時數、夜間 HRV** 對齊在同一日期軸，並附近 14 天逐日對照表（手機自動轉為卡片），便於觀察高強度訓練後的恢復變化。

### 4. 資料完整度 (`Sync & Audit`)
1. **執行模式與精簡一鍵同步控制列**：
   - 透過 `dashboard/serve.py` 開啟時進入「互動模式」，主控列僅保留「**一鍵自動同步**」（排程進行時切換為「**暫停排程**」）與「**遠端比對**」；直接開啟 `dashboard/index.html`（`file://`）時則顯示「靜態檢視」並提示啟動指令。
2. **智慧分流與自動排程（`smart_sync` ＋ `AutoBackfillManager`）**：
   - 點擊「一鍵自動同步」（`POST /api/sync/smart`）會先更新 Garmin 與 Strava 活動索引；若尚缺筆數在 Strava 單輪安全額度內即直接抓完，**若資料過多可能超過 API 限制則自動啟動背景排程**，依 `:00/:15/:30/:45 UTC` 重置倒數接力補齊至 100%，並每 3 秒自動輪詢刷新畫面。
3. **雙平台摘要卡與摺疊明細**：
   - 主畫面精簡顯示 **Strava 運動完整度**（活動清單數、`detail.json` 完成度進度條、15 分鐘／每日剩餘額度）與 **Garmin 健康完整度**（涵蓋天數、近 30 天核心指標完整率、本機檔案與錯誤數）。
   - Garmin 19 類健康詳細覆蓋天數表與尚缺 `detail.json` 活動清單（附 `.fit ↓` 連結）收合於 `<details>` 折疊區塊內，保持電腦與手機版面簡潔。

---

## 常用指令

```bash
# 僅重新生成靜態單檔 HTML（dashboard/index.html）
python dashboard/generate_dashboard.py

# 啟動本機互動伺服器（預設 127.0.0.1:8765）
python dashboard/serve.py

# 開放區網手機連線並於啟動時自動排程補齊缺漏資料
python dashboard/serve.py --lan --auto-sync
```

Windows 環境可直接雙擊 `dashboard/啟動儀錶板.bat`，腳本會自動偵測已安裝相依套件的 Python 環境並以 `--lan --auto-sync` 模式啟動。
