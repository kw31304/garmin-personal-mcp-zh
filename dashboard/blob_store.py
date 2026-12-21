"""Private Vercel Blob persistence layer for serverless dashboard state."""
from __future__ import annotations

import gzip
import io
import json
import os
import shutil
import tarfile
from pathlib import Path
from typing import Any

ARCHIVE_BLOB_PATH = "garmin-strava/archive.tar.gz"
PAYLOAD_BLOB_PATH = "garmin-strava/payload.json.gz"
META_BLOB_PATH = "garmin-strava/meta.json"
_ETAG_MARKER = ".blob_etag"


def blob_configured() -> bool:
    """Return True when Vercel Blob credentials (OIDC store ID or token) are configured."""
    return bool(
        os.environ.get("BLOB_READ_WRITE_TOKEN")
        or os.environ.get("VERCEL_BLOB_READ_WRITE_TOKEN")
        or os.environ.get("BLOB_STORE_ID")
    )


def pack_data_dir(data_dir: Path) -> bytes:
    """Pack `garmin/` and `strava/` JSON files inside `data_dir` into a gzipped tarball."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=6) as tar:
        for top in ("garmin", "strava"):
            sub = data_dir / top
            if not sub.is_dir():
                continue
            for file_path in sorted(sub.rglob("*")):
                if not file_path.is_file():
                    continue
                if file_path.suffix != ".json":
                    continue
                rel = file_path.relative_to(data_dir).as_posix()
                tar.add(str(file_path), arcname=rel, recursive=False)
    return buf.getvalue()


def unpack_archive(archive_bytes: bytes, data_dir: Path) -> None:
    """Safely extract a gzipped tarball snapshot into `data_dir`."""
    data_dir.mkdir(parents=True, exist_ok=True)
    root_resolved = data_dir.resolve()
    buf = io.BytesIO(archive_bytes)
    with tarfile.open(fileobj=buf, mode="r:gz") as tar:
        for member in tar.getmembers():
            if not member.isfile():
                continue
            rel = Path(member.name)
            if rel.is_absolute() or ".." in rel.parts:
                continue
            dest = (root_resolved / rel).resolve()
            if not dest.is_relative_to(root_resolved):
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            extracted = tar.extractfile(member)
            if extracted is None:
                continue
            with extracted:
                dest.write_bytes(extracted.read())


class BlobStateStore:
    """Manage gzipped archive, pre-aggregated payload, and metadata in Private Vercel Blob."""

    def __init__(self, blob_sync: Any = None) -> None:
        self._blob = blob_sync

    def _sdk(self) -> Any:
        if self._blob is None:
            from vercel.blob import sync as blob_sync
            self._blob = blob_sync
        return self._blob

    @staticmethod
    def _is_not_found(exc: Exception) -> bool:
        name = type(exc).__name__
        if "NotFound" in name:
            return True
        return "404" in str(exc) or "not found" in str(exc).lower()

    def _head_etag(self, pathname: str) -> str | None:
        try:
            res = self._sdk().head_blob(pathname)
            return getattr(res, "etag", None)
        except Exception as exc:
            if self._is_not_found(exc):
                return None
            raise

    def hydrate_data_dir(self, data_dir: Path, force: bool = False) -> bool:
        """Populate `data_dir` from `archive.tar.gz`, skipping download if warm ETag matches."""
        data_dir.mkdir(parents=True, exist_ok=True)
        marker = data_dir / _ETAG_MARKER
        remote_etag = self._head_etag(ARCHIVE_BLOB_PATH)
        if remote_etag is None:
            return False

        if not force and marker.is_file():
            try:
                if marker.read_text(encoding="utf-8").strip() == remote_etag:
                    return False
            except OSError:
                pass

        try:
            res = self._sdk().get_blob(ARCHIVE_BLOB_PATH, access="private")
        except Exception as exc:
            if self._is_not_found(exc):
                return False
            raise

        tmp_unpack = data_dir.parent / f".unpack_{data_dir.name}"
        if tmp_unpack.exists():
            shutil.rmtree(tmp_unpack, ignore_errors=True)
        try:
            unpack_archive(res.body, tmp_unpack)
            for top in ("garmin", "strava"):
                dst = data_dir / top
                if dst.exists():
                    shutil.rmtree(dst, ignore_errors=True)
                src = tmp_unpack / top
                if src.is_dir():
                    shutil.move(str(src), str(dst))
        finally:
            shutil.rmtree(tmp_unpack, ignore_errors=True)

        marker.write_text(remote_etag, encoding="utf-8")
        return True

    def save_archive(self, data_dir: Path) -> str | None:
        """Compress `data_dir` JSON tree and overwrite `archive.tar.gz` in Private Blob."""
        archive_bytes = pack_data_dir(data_dir)
        self._sdk().put_blob(
            ARCHIVE_BLOB_PATH,
            archive_bytes,
            access="private",
            allow_overwrite=True,
            content_type="application/gzip",
            cache_control_max_age=0,
        )
        etag = self._head_etag(ARCHIVE_BLOB_PATH)
        if etag:
            (data_dir / _ETAG_MARKER).write_text(etag, encoding="utf-8")
        return etag

    def get_payload(self) -> dict[str, Any] | None:
        """Fetch and decompress the cached dashboard payload JSON, or None if missing."""
        try:
            res = self._sdk().get_blob(PAYLOAD_BLOB_PATH, access="private")
        except Exception as exc:
            if self._is_not_found(exc):
                return None
            raise
        raw = gzip.decompress(res.body).decode("utf-8")
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None

    def save_payload(self, payload: dict[str, Any]) -> None:
        """Gzip and overwrite `payload.json.gz` in Private Blob."""
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        compressed = gzip.compress(encoded, compresslevel=6)
        self._sdk().put_blob(
            PAYLOAD_BLOB_PATH,
            compressed,
            access="private",
            allow_overwrite=True,
            content_type="application/gzip",
            cache_control_max_age=0,
        )

    def get_meta(self) -> dict[str, Any]:
        """Fetch cloud sync metadata JSON (`last_sync_at`, `garmin_history_seeded`, etc.)."""
        try:
            res = self._sdk().get_blob(META_BLOB_PATH, access="private")
        except Exception as exc:
            if self._is_not_found(exc):
                return {}
            raise
        parsed = json.loads(res.body.decode("utf-8"))
        return parsed if isinstance(parsed, dict) else {}

    def save_meta(self, meta: dict[str, Any]) -> None:
        """Overwrite cloud sync metadata JSON in Private Blob."""
        self._sdk().put_blob(
            META_BLOB_PATH,
            json.dumps(meta, ensure_ascii=False).encode("utf-8"),
            access="private",
            allow_overwrite=True,
            content_type="application/json",
            cache_control_max_age=0,
        )
