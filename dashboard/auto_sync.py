"""Smart background auto-backfill scheduler respecting Strava & Garmin API rate limits."""
from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from completeness import compute_completeness
from garmin_personal_mcp.garmin_client import sync_garmin_daily_details
from garmin_personal_mcp.strava_client import StravaClient, StravaRateLimitError


def _adaptive_pause(avail_15m: int) -> float:
    """Choose inter-request sleep duration based on remaining 15-minute quota."""
    if avail_15m > 40:
        return 0.05
    if avail_15m > 15:
        return 0.15
    return 0.35


class AutoBackfillManager:
    """Periodically resumes fetching missing Strava details and Garmin error chunks."""

    def __init__(
        self,
        data_dir: Path,
        on_rebuild: Callable[[], None] | None = None,
        on_repair_garmin: Callable[[], dict[str, Any]] | None = None,
        sync_lock: threading.Lock | None = None,
        reserve_15m: int = 10,
        reserve_day: int = 50,
        batch_cap: int = 80,
    ):
        self.data_dir = data_dir
        self.on_rebuild = on_rebuild
        self.on_repair_garmin = on_repair_garmin
        self.sync_lock = sync_lock or threading.Lock()
        self.reserve_15m = reserve_15m
        self.reserve_day = reserve_day
        self.batch_cap = batch_cap

        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

        self._state = "idle"
        self._phase = "待命中"
        self._started_at: str | None = None
        self._updated_at: str | None = None
        self._next_run_epoch: float | None = None
        self._fetched_session = 0
        self._batches_completed = 0
        self._last_message = "尚未啟動自動排程。"
        self._logs: list[str] = []

    def _log(self, msg: str) -> None:
        ts = datetime.now().strftime("%H:%M:%S")
        with self._lock:
            self._updated_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            self._last_message = msg
            self._logs.append(f"[{ts}] {msg}")
            if len(self._logs) > 15:
                self._logs = self._logs[-15:]

    def _set_state(self, state: str, phase: str, next_run_epoch: float | None = None) -> None:
        with self._lock:
            self._state = state
            self._phase = phase
            self._next_run_epoch = next_run_epoch
            self._updated_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    def status(self) -> dict[str, Any]:
        """Return a thread-safe snapshot of scheduler state and countdown."""
        with self._lock:
            wait_sec = 0
            next_iso = None
            if self._next_run_epoch is not None and self._state == "waiting_window":
                wait_sec = max(0, int(round(self._next_run_epoch - time.time())))
                next_iso = datetime.fromtimestamp(self._next_run_epoch).strftime("%Y-%m-%d %H:%M:%S")
            return {
                "state": self._state,
                "active": self._state in ("running", "waiting_window"),
                "phase": self._phase,
                "started_at": self._started_at,
                "updated_at": self._updated_at,
                "next_run_at": next_iso,
                "wait_seconds_remaining": wait_sec,
                "fetched_this_session": self._fetched_session,
                "batches_completed": self._batches_completed,
                "last_message": self._last_message,
                "logs": list(self._logs),
            }

    def start(self, skip_garmin: bool = False) -> bool:
        """Start background auto-backfill if not already active. Returns True if started."""
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return False
            self._stop_event.clear()
            self._started_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            self._fetched_session = 0
            self._batches_completed = 0
            self._state = "running"
            self._phase = "啟動自動排程"
            self._next_run_epoch = None
            self._thread = threading.Thread(
                target=self._run_loop,
                args=(skip_garmin,),
                name="auto-backfill",
                daemon=True,
            )
            self._thread.start()
            return True

    def stop(self) -> None:
        """Request the scheduler to stop cleanly."""
        self._stop_event.set()
        with self._lock:
            if self._state in ("running", "waiting_window"):
                self._state = "stopped"
                self._phase = "使用者已停止"
                self._next_run_epoch = None
        self._log("已收到停止指令，排程已暫停。")

    def _sleep_interruptible(self, target_epoch: float) -> bool:
        """Sleep until target_epoch, returning False if stopped early."""
        while not self._stop_event.is_set():
            remaining = target_epoch - time.time()
            if remaining <= 0:
                return True
            self._stop_event.wait(timeout=min(remaining, 1.0))
        return False

    def _rebuild_safe(self) -> None:
        if self.on_rebuild:
            try:
                self.on_rebuild()
            except Exception as exc:
                self._log(f"更新儀錶板快取失敗：{exc}")

    def _run_loop(self, skip_garmin: bool = False) -> None:
        self._log("啟動智慧自動補齊排程...")
        try:
            # Step 1: Repair Garmin error chunks, sync latest Garmin days & missing daily details
            if not skip_garmin and not self._stop_event.is_set() and self.on_repair_garmin:
                comp = compute_completeness(self.data_dir)
                g_need = (
                    comp["garmin"]["total_error_chunks"] > 0
                    or comp["garmin"].get("latest_date") != datetime.now().strftime("%Y-%m-%d")
                    or comp["garmin"].get("daily_details_missing", 0) > 0
                )
                if g_need:
                    self._set_state("running", "同步 Garmin 健康與逐日明細")
                    self._log("同步 Garmin 最新健康數據並補齊逐日明細...")
                    with self.sync_lock:
                        res = self.on_repair_garmin()
                        g_det = sync_garmin_daily_details(self.data_dir / "garmin" / "raw", pause=0.8, budget=120)
                    self._log(
                        f"Garmin 同步完成（修復 {res.get('repaired_chunks', 0)} 個錯誤、"
                        f"補抓逐日明細 {g_det['fetched']} 筆、尚餘 {g_det['remaining']} 筆）。"
                    )
                    self._rebuild_safe()

            # Step 2: Loop over Strava missing details across rate-limit windows
            first_pass = True
            while not self._stop_event.is_set():
                comp = compute_completeness(self.data_dir)
                sc_comp = comp["strava"]
                missing_count = sc_comp["details_missing"]

                if missing_count == 0 and sc_comp["full_history_synced"]:
                    self._rebuild_safe()
                    self._set_state("completed", "全部補齊完成")
                    self._log(f"🎉 Strava 全部 {sc_comp['cached_activities']} 筆 detail.json 與 Garmin 資料皆已補齊！")
                    return

                self._set_state(
                    "running",
                    f"補抓 Strava detail.json（{sc_comp['details_cached']}/{sc_comp['cached_activities']}）",
                )
                sc = StravaClient(data_dir=self.data_dir)

                with self.sync_lock:
                    if first_pass:
                        try:
                            _, meta = sc.sync_activity_index(
                                force_refresh=True,
                                full_backfill=not sc_comp["full_history_synced"],
                                reserve_15m=self.reserve_15m,
                                reserve_day=self.reserve_day,
                            )
                            if meta.get("api_calls"):
                                self._log(f"已刷新 Strava 活動索引（呼叫 {meta['api_calls']} 次）。")
                        except StravaRateLimitError as exc:
                            self._log(f"活動索引等待額度重置：{exc}")
                        first_pass = False

                    acts = sc._sorted_activities(sc.load_index()["activities"])
                    pending_ids = [
                        str(a["id"])
                        for a in acts
                        if not (sc.data_dir / "activities" / str(a["id"]) / "detail.json").is_file()
                    ]
                    if not pending_ids:
                        continue

                    snap = sc.limiter.snapshot()
                    avail_15m = max(0, snap["read_15m_remaining"] - self.reserve_15m)
                    avail_day = max(0, snap["read_day_remaining"] - self.reserve_day)
                    budget = min(len(pending_ids), avail_15m, avail_day, self.batch_cap)

                    batch_fetched = 0
                    rate_hit = False
                    if budget > 0:
                        self._log(f"開始本輪補抓（預計 {budget} 筆，尚缺 {len(pending_ids)} 筆）...")
                        for aid in pending_ids[:budget]:
                            if self._stop_event.is_set():
                                break
                            try:
                                sc.get_activity_detail(aid)
                                batch_fetched += 1
                                with self._lock:
                                    self._fetched_session += 1
                                if batch_fetched % 10 == 0:
                                    self._set_state(
                                        "running",
                                        f"補抓 Strava detail.json（+{self._fetched_session} 筆）",
                                    )
                                time.sleep(_adaptive_pause(max(0, avail_15m - batch_fetched)))
                            except StravaRateLimitError as exc:
                                rate_hit = True
                                self._log(f"觸及安全額度緩衝，暫停等待重置：{exc}")
                                break

                        with self._lock:
                            self._batches_completed += 1
                        self._rebuild_safe()
                        self._log(
                            f"本輪完成 +{batch_fetched} 筆（本階段累計 +{self._fetched_session} 筆）。"
                        )
                    else:
                        rate_hit = True

                if self._stop_event.is_set():
                    return

                # Re-check if all done
                comp_after = compute_completeness(self.data_dir)
                if comp_after["strava"]["details_missing"] == 0 and comp_after["strava"]["full_history_synced"]:
                    self._set_state("completed", "全部補齊完成")
                    self._log(f"🎉 Strava 全部 {comp_after['strava']['cached_activities']} 筆 detail.json 已補齊！")
                    return

                # Determine whether to pause for 15m or daily reset
                snap_after = sc.limiter.snapshot()
                avail_day_after = snap_after["read_day_remaining"] - self.reserve_day
                avail_15m_after = snap_after["read_15m_remaining"] - self.reserve_15m

                if avail_day_after <= 0:
                    next_day_dt = datetime.fromisoformat(snap_after["next_day_reset_utc"])
                    target_epoch = next_day_dt.timestamp() + 10.0
                    self._set_state("waiting_window", "已達每日安全額度保留，等待明日 UTC 重置", target_epoch)
                    self._log(f"今日讀取額度接近上限，將於 {snap_after['next_day_reset_utc']} 自動續抓。")
                    if not self._sleep_interruptible(target_epoch):
                        return
                elif rate_hit or avail_15m_after <= 0:
                    wait_sec = max(5, snap_after["seconds_to_15m_reset"] + 5)
                    target_epoch = time.time() + wait_sec
                    self._set_state("waiting_window", "等待 Strava 15 分鐘額度重置", target_epoch)
                    self._log(f"15 分鐘安全額度已達上限，約 {wait_sec} 秒後自動續抓下一批...")
                    if not self._sleep_interruptible(target_epoch):
                        return
                else:
                    # Short polite yield before next batch if budget still available
                    if not self._sleep_interruptible(time.time() + 1.0):
                        return
        except Exception as exc:
            self._set_state("error", "排程發生錯誤")
            self._log(f"自動排程錯誤：{exc}")


def smart_sync(
    data_dir: Path,
    mgr: AutoBackfillManager,
    sync_lock: threading.Lock,
    on_repair_garmin: Callable[[], dict[str, Any]],
    on_rebuild: Callable[[], None],
) -> dict[str, Any]:
    """One-click sync: complete immediately if within Strava quota, else auto-start scheduler."""
    if mgr.status()["active"]:
        return {
            "mode": "scheduled",
            "auto_sync": mgr.status(),
            "message": "自動補齊排程正在背景執行中。",
        }

    with sync_lock:
        sc = StravaClient(data_dir=data_dir)
        comp_before = compute_completeness(data_dir)
        full_synced = comp_before["strava"]["full_history_synced"]

        with ThreadPoolExecutor(max_workers=2) as pool:
            garmin_fut = pool.submit(on_repair_garmin)
            strava_fut = pool.submit(
                sc.sync_activity_index,
                force_refresh=True,
                full_backfill=not full_synced,
                reserve_15m=mgr.reserve_15m,
                reserve_day=mgr.reserve_day,
            )
            garmin_res = garmin_fut.result()
            try:
                _, idx_meta = strava_fut.result()
            except StravaRateLimitError as exc:
                on_rebuild()
                mgr.start(skip_garmin=True)
                return {
                    "mode": "scheduled",
                    "rebuilt": True,
                    "auto_sync": mgr.status(),
                    "message": f"Strava 接近限流（{exc}），已自動啟動排程等待重置後補齊。",
                }

        new_acts = int((idx_meta or {}).get("new_activities") or 0)
        changed_acts = int((idx_meta or {}).get("changed_activities") or 0)
        seg_meta: dict[str, Any] = {}
        try:
            _, seg_meta = sc.sync_starred_segments(
                force_refresh=new_acts > 0,
                cache_ttl=900,
                reserve_15m=mgr.reserve_15m,
                reserve_day=mgr.reserve_day,
            )
        except Exception:
            pass

        acts = sc._sorted_activities(sc.load_index()["activities"])
        pending_ids = [
            str(a["id"])
            for a in acts
            if not (sc.data_dir / "activities" / str(a["id"]) / "detail.json").is_file()
        ]
        snap = sc.limiter.snapshot()
        avail_15m = max(0, snap["read_15m_remaining"] - mgr.reserve_15m)
        avail_day = max(0, snap["read_day_remaining"] - mgr.reserve_day)
        safe_now = min(avail_15m, avail_day, mgr.batch_cap)

        if len(pending_ids) == 0:
            garmin_recent = (garmin_res or {}).get("recent_sync") or {}
            any_changed = any([
                int((garmin_res or {}).get("repaired_chunks") or 0),
                int(garmin_recent.get("health_chunks_fetched") or 0),
                int(garmin_recent.get("daily_details_fetched") or 0),
                int(garmin_recent.get("activities_fetched_new") or 0),
                new_acts,
                changed_acts,
                int((seg_meta or {}).get("api_calls") or 0),
            ])
            if any_changed:
                on_rebuild()
            return {
                "mode": "done",
                "fetched": 0,
                "rebuilt": any_changed,
                "garmin": garmin_res,
                "idx_meta": idx_meta,
                "auto_sync": mgr.status(),
                "message": "一鍵同步完成！Garmin 健康與 Strava 全部活動皆已是最新且 100% 完整。",
            }

        if len(pending_ids) <= safe_now:
            fetched = 0
            hit_limit = False
            for aid in pending_ids:
                try:
                    sc.get_activity_detail(aid)
                    fetched += 1
                    time.sleep(_adaptive_pause(max(0, avail_15m - fetched)))
                except StravaRateLimitError:
                    hit_limit = True
                    break
            on_rebuild()
            if hit_limit:
                mgr.start(skip_garmin=True)
                return {
                    "mode": "scheduled",
                    "fetched": fetched,
                    "auto_sync": mgr.status(),
                    "message": f"已補抓 {fetched} 筆詳情，剩餘項目接近限流，已自動切換背景排程接力補齊。",
                }
            return {
                "mode": "done",
                "fetched": fetched,
                "rebuilt": True,
                "garmin": garmin_res,
                "auto_sync": mgr.status(),
                "message": f"一鍵同步完成！已更新 Garmin 健康並補齊 {fetched} 筆 Strava 詳情（100% 完整）。",
            }

        # Too many items for one safe window -> auto-start background scheduler
        on_rebuild()

    mgr.start(skip_garmin=True)
    return {
        "mode": "scheduled",
        "pending": len(pending_ids),
        "safe_now": safe_now,
        "auto_sync": mgr.status(),
        "message": (
            f"偵測到尚餘 {len(pending_ids)} 筆 Strava 詳情（超過單輪安全額度 {safe_now} 次），"
            "已自動啟動智慧排程分批補齊至 100%！"
        ),
    }
