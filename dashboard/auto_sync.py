"""Smart background auto-backfill scheduler respecting Strava & Garmin API rate limits."""
from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from completeness import compute_completeness
from garmin_personal_mcp.strava_client import StravaClient, StravaRateLimitError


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

    def start(self) -> bool:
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
            self._thread = threading.Thread(target=self._run_loop, name="auto-backfill", daemon=True)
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

    def _run_loop(self) -> None:
        self._log("啟動智慧自動補齊排程...")
        try:
            # Step 1: Repair Garmin error chunks & sync latest Garmin days once if needed
            if not self._stop_event.is_set() and self.on_repair_garmin:
                comp = compute_completeness(self.data_dir)
                if comp["garmin"]["total_error_chunks"] > 0:
                    self._set_state("running", "修復 Garmin 錯誤區塊")
                    self._log(f"偵測到 {comp['garmin']['total_error_chunks']} 個 Garmin 錯誤區塊，開始修復...")
                    with self.sync_lock:
                        res = self.on_repair_garmin()
                    self._log(f"Garmin 修復完成：修復 {res.get('repaired_chunks', 0)} 個區塊。")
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
                                time.sleep(0.25)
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
