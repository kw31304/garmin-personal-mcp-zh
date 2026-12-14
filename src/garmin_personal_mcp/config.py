"""Configuration, environment loading, and shared formatting utilities."""
from __future__ import annotations

import json
import os
from datetime import date, timedelta
from pathlib import Path
from typing import Any

DEFAULT_DATA_DIR = "~/garmin-strava-data"


def load_dotenv(env_path: Path | None = None) -> None:
    """Load key=value pairs from .env without overriding existing env vars."""
    candidates = [env_path] if env_path else [
        Path.cwd() / ".env",
        Path(__file__).resolve().parents[2] / ".env",
    ]
    for path in candidates:
        if not path or not path.is_file():
            continue
        for raw_line in path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, val = line.partition("=")
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = val


def get_data_dir(override: str | None = None) -> Path:
    """Resolve the local data directory for synced Garmin & Strava files."""
    raw = (
        override
        or os.environ.get("FITNESS_DATA_DIR")
        or os.environ.get("GARMIN_DATA_DIR")
        or DEFAULT_DATA_DIR
    )
    return Path(raw).expanduser()


def parse_range(args: dict[str, Any], default_days: int = 30) -> tuple[date, date]:
    """Parse start/end ISO dates or days lookback from tool arguments."""
    end = date.fromisoformat(args["end"]) if args.get("end") else date.today()
    if args.get("start"):
        start = date.fromisoformat(args["start"])
    else:
        days = max(1, int(args.get("days", default_days)))
        start = end - timedelta(days=days - 1)
    return start, end


def chunks(start: date, end: date, days: int):
    """Yield inclusive [chunk_start, chunk_end] date intervals of at most `days`."""
    cur = start
    while cur <= end:
        ce = min(end, cur + timedelta(days=days - 1))
        yield cur, ce
        cur = ce + timedelta(days=1)


def fmt_duration(sec: float | int | None) -> str | None:
    """Format seconds into H:MM:SS or M:SS."""
    if sec is None:
        return None
    total = int(round(sec))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def read_json(path: Path, default: Any = None) -> Any:
    """Read JSON from disk, returning `default` if missing or invalid."""
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def write_json(path: Path, data: Any) -> None:
    """Write JSON to disk as UTF-8, creating parent directories as needed."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
