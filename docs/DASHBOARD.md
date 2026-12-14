# 產生你的 Garmin + Strava 整合儀錶板（給 AI 助理看的指南）

使用者同意產生儀錶板後，照這份指南做。目標：一個單檔 HTML 儀錶板，運動（Strava）和健康（Garmin）兩個分頁，用使用者自己的真實資料，不補假數字，缺資料就顯示「尚無資料」。

## 資料來源

優先用本機同步資料（`fitness_sync_all` 的輸出資料夾，預設 `~/garmin-strava-data`）：

- `strava/activities_index.json` 與 `strava/activities/<id>/detail.json`：Strava 活動摘要與詳情（日期、種類、距離、移動時間、爬升、心率、功率）
- `garmin/raw/`：Garmin 健康資料原始回應（睡眠、HRV、Body Battery、壓力、步數、體重、VO2 Max、血氧）

還沒同步過就先跑 `fitness_sync_all`，或直接用 MCP 工具即時查：`strava_personal_bests`、`strava_sport_records`、`strava_activities`、`garmin_sleep`、`garmin_recovery`、`garmin_daily`、`garmin_health_metrics`。

## 運動分頁要放什麼

1. **個人最佳成績卡**：依使用者主要運動放。跑步放 1500／3000／5000／10000 公尺、半馬、全馬；其他運動用 `garmin_sport_records` 的最長距離、最長時長。標明是整場成績還是分段成績，不要混寫。
2. **近況量**：近 7／30／90 天的活動次數、總時數、總距離。
3. **運動種類比例**：近 90 天各種類的時間占比。
4. **每週／每月量**：近 12 週、近 12 個月的總時數長條圖。
5. **最近活動列表**：最新 10 筆，日期、種類、距離、時長、平均心率。

## 健康分頁要放什麼

1. **睡眠**：近 30 天每晚時數和分數趨勢、本月 vs 上月平均、深睡／REM／淺睡組成。
2. **恢復**：Body Battery、HRV、靜止心率趨勢。
3. **日常**：壓力、步數趨勢，體重變化，VO2 Max（有資料才放）。

## 製作規則

- 單檔 HTML，CSS 和 JS 都寫在同一個檔案，圖表用純 CSS／SVG 或輕量圖表庫，不要依賴後端。
- 深色底、清楚的大字，手機上看得清楚；數字要標單位和日期範圍。
- 資料先聚合再嵌入，不要把全部原始 JSON 塞進 HTML。
- 缺資料的區塊顯示「尚無資料」，絕對不要估算或補假數字。
- 做好後告訴使用者檔案在哪裡、怎麼打開，並問要不要每天自動更新（排程重新同步加重新產生）。
