"""GitHub Private Repo 雲端快取持久層：以單一無歷史膨脹分支保存壓縮封存檔與聚合指標。"""
from __future__ import annotations

import base64
import gzip
import json
import os
import shutil
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

_DASH_DIR = Path(__file__).resolve().parent
_SRC_DIR = _DASH_DIR.parent / "src"
for _p in (str(_DASH_DIR), str(_SRC_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from blob_store import (
    ARCHIVE_BLOB_PATH,
    META_BLOB_PATH,
    PAYLOAD_BLOB_PATH,
    _ETAG_MARKER,
    BlobQuotaExceededError,
    compute_data_tree_hash,
    pack_data_dir,
    unpack_archive,
)

GITHUB_API_BASE = "https://api.github.com"


def get_github_storage_config() -> tuple[str, str, str]:
    """Return `(owner/repo, token, branch)` from environment variables."""
    repo = os.environ.get("GITHUB_STORAGE_REPO", "").strip().strip("/")
    token = (
        os.environ.get("GITHUB_STORAGE_TOKEN", "").strip()
        or os.environ.get("GH_STORAGE_TOKEN", "").strip()
    )
    branch = os.environ.get("GITHUB_STORAGE_BRANCH", "").strip() or "main"
    return repo, token, branch


def github_storage_configured() -> bool:
    """Return True when both GITHUB_STORAGE_REPO (`owner/repo`) and token are configured."""
    repo, token, _ = get_github_storage_config()
    return bool(repo and "/" in repo and token)


class GitHubStateStore:
    """Store `archive.tar.gz`, `payload.json.gz`, and `meta.json` in a private GitHub repo."""

    def __init__(
        self,
        repo: str | None = None,
        token: str | None = None,
        branch: str | None = None,
        session: Any = None,
    ) -> None:
        cfg_repo, cfg_token, cfg_branch = get_github_storage_config()
        self.repo = (repo if repo is not None else cfg_repo).strip().strip("/")
        self.token = (token if token is not None else cfg_token).strip()
        self.branch = (branch if branch is not None else cfg_branch).strip() or "main"
        self._session = session or requests.Session()
        self._tree_cache: dict[str, dict[str, Any]] | None = None
        self._tree_fetched_at = 0.0
        self._tree_ttl = 5.0

    def _headers(self, accept: str = "application/vnd.github+json") -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.token}",
            "Accept": accept,
            "X-GitHub-Api-Version": "2022-11-28",
        }

    def _api(self, method: str, path: str, *, accept: str = "application/vnd.github+json", **kwargs: Any) -> requests.Response:
        url = f"{GITHUB_API_BASE}/repos/{self.repo}/{path.lstrip('/')}"
        headers = dict(self._headers(accept=accept))
        if "headers" in kwargs and isinstance(kwargs["headers"], dict):
            headers.update(kwargs.pop("headers"))
        timeout = kwargs.pop("timeout", 60)
        return self._session.request(method, url, headers=headers, timeout=timeout, **kwargs)

    @staticmethod
    def _raise_for_access(resp: requests.Response, action: str) -> None:
        if resp.status_code in (401, 403):
            detail = ""
            try:
                detail = str(resp.json().get("message") or "")
            except Exception:
                detail = (resp.text or "")[:180]
            raise BlobQuotaExceededError(
                f"GitHub 私人倉庫{action}失敗（HTTP {resp.status_code}）：{detail or '請檢查 GITHUB_STORAGE_REPO 與 GITHUB_STORAGE_TOKEN 權限'}"
            )
        if resp.status_code >= 400:
            raise RuntimeError(f"GitHub API {action} failed ({resp.status_code}): {(resp.text or '')[:300]}")

    def _get_tree_map(self, force: bool = False) -> dict[str, dict[str, Any]]:
        now = time.monotonic()
        if not force and self._tree_cache is not None and (now - self._tree_fetched_at) < self._tree_ttl:
            return self._tree_cache
        resp = self._api("GET", f"git/trees/{self.branch}", params={"recursive": "1"}, timeout=20)
        if resp.status_code in (404, 409):
            self._tree_cache = {}
            self._tree_fetched_at = now
            return self._tree_cache
        self._raise_for_access(resp, "讀取索引")
        data = resp.json()
        entries = {
            item["path"]: item
            for item in (data.get("tree") or [])
            if item.get("type") == "blob" and item.get("path")
        }
        self._tree_cache = entries
        self._tree_fetched_at = now
        return entries

    def _head_etag(self, pathname: str) -> str | None:
        entry = self._get_tree_map().get(pathname)
        return entry.get("sha") if entry else None

    def _download_pathname(self, pathname: str) -> bytes | None:
        sha = self._head_etag(pathname)
        if not sha:
            return None
        resp = self._api("GET", f"git/blobs/{sha}", accept="application/vnd.github.raw+json", timeout=60)
        if resp.status_code == 404:
            return None
        self._raise_for_access(resp, "下載檔案")
        return resp.content

    def _ensure_initialized(self) -> None:
        """Bootstrap an empty GitHub repository once so Git Data API accepts commits."""
        init_body = {
            "message": "Initialize fitness storage repository",
            "content": base64.b64encode(b"# kw-fit-data\nPrivate cache store.\n").decode("ascii"),
            "branch": self.branch,
        }
        resp = self._api("PUT", "contents/README.md", json=init_body, timeout=20)
        if resp.status_code not in (200, 201, 422):
            self._raise_for_access(resp, "初始化倉庫")

    def _create_blob_sha(self, raw: bytes) -> str:
        payload = {"content": base64.b64encode(raw).decode("ascii"), "encoding": "base64"}
        resp = self._api("POST", "git/blobs", json=payload, timeout=90)
        if resp.status_code == 409:
            self._ensure_initialized()
            resp = self._api("POST", "git/blobs", json=payload, timeout=90)
        self._raise_for_access(resp, "上傳物件")
        return str(resp.json()["sha"])

    def save_bundle(self, updates: dict[str, bytes]) -> dict[str, str]:
        """Atomically write multiple paths as a single parentless tip commit (zero git history growth)."""
        if not updates:
            return {}
        existing = self._get_tree_map(force=True)
        uploaded_shas: dict[str, str] = {}
        for path, raw in updates.items():
            uploaded_shas[path] = self._create_blob_sha(raw)

        merged: dict[str, str] = {p: str(info["sha"]) for p, info in existing.items() if info.get("sha")}
        merged.update(uploaded_shas)
        tree_items = [
            {"path": p, "mode": "100644", "type": "blob", "sha": sha}
            for p, sha in sorted(merged.items())
        ]
        t_resp = self._api("POST", "git/trees", json={"tree": tree_items}, timeout=30)
        self._raise_for_access(t_resp, "建立樹狀目錄")
        tree_sha = t_resp.json()["sha"]

        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        c_resp = self._api(
            "POST",
            "git/commits",
            json={"message": f"Sync fitness cache ({now_iso})", "tree": tree_sha, "parents": []},
            timeout=30,
        )
        self._raise_for_access(c_resp, "建立快照提交")
        commit_sha = c_resp.json()["sha"]

        r_resp = self._api("PATCH", f"git/refs/heads/{self.branch}", json={"sha": commit_sha, "force": True}, timeout=20)
        if r_resp.status_code in (404, 422):
            r_resp = self._api(
                "POST",
                "git/refs",
                json={"ref": f"refs/heads/{self.branch}", "sha": commit_sha},
                timeout=20,
            )
        self._raise_for_access(r_resp, "更新分支指標")

        self._tree_cache = {p: {"path": p, "sha": sha, "type": "blob"} for p, sha in merged.items()}
        self._tree_fetched_at = time.monotonic()
        return uploaded_shas

    def hydrate_data_dir(self, data_dir: Path, force: bool = False) -> bool:
        """Populate `data_dir` from `archive.tar.gz`, skipping download if cached blob SHA matches."""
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

        raw = self._download_pathname(ARCHIVE_BLOB_PATH)
        if raw is None:
            return False

        tmp_unpack = data_dir.parent / f".unpack_{data_dir.name}"
        if tmp_unpack.exists():
            shutil.rmtree(tmp_unpack, ignore_errors=True)
        try:
            unpack_archive(raw, tmp_unpack)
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
        """Compress `data_dir` JSON tree and store `archive.tar.gz` in the private repo."""
        archive_bytes = pack_data_dir(data_dir)
        shas = self.save_bundle({ARCHIVE_BLOB_PATH: archive_bytes})
        etag = shas.get(ARCHIVE_BLOB_PATH)
        if etag:
            (data_dir / _ETAG_MARKER).write_text(etag, encoding="utf-8")
        return etag

    def get_payload(self) -> dict[str, Any] | None:
        """Fetch and decompress `payload.json.gz`, or None if missing."""
        raw_gz = self._download_pathname(PAYLOAD_BLOB_PATH)
        if raw_gz is None:
            return None
        raw = gzip.decompress(raw_gz).decode("utf-8")
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None

    def save_payload(self, payload: dict[str, Any]) -> None:
        """Gzip and store `payload.json.gz` in the private repo."""
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        compressed = gzip.compress(encoded, compresslevel=6)
        self.save_bundle({PAYLOAD_BLOB_PATH: compressed})

    def get_meta(self) -> dict[str, Any]:
        """Fetch cloud sync metadata JSON (`last_sync_at`, `archive_hash`, etc.)."""
        raw = self._download_pathname(META_BLOB_PATH)
        if raw is None:
            return {}
        parsed = json.loads(raw.decode("utf-8"))
        return parsed if isinstance(parsed, dict) else {}

    def save_meta(self, meta: dict[str, Any]) -> None:
        """Store cloud sync metadata JSON in the private repo."""
        self.save_bundle({META_BLOB_PATH: json.dumps(meta, ensure_ascii=False).encode("utf-8")})


def seed_github_from_local(
    data_dir: Path,
    repo: str | None = None,
    token: str | None = None,
    branch: str | None = None,
) -> dict[str, Any]:
    """Pack local data_dir + build dashboard payload and upload in one atomic commit to GitHub."""
    from cloud_sync import _canonical_payload_hash
    from generate_dashboard import build_dashboard_payload

    store = GitHubStateStore(repo=repo, token=token, branch=branch)
    payload = build_dashboard_payload(data_dir=data_dir)
    tree_hash = compute_data_tree_hash(data_dir)
    payload_hash = _canonical_payload_hash(payload)
    now_str = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")
    sc = (payload.get("completeness") or {}).get("strava") or {}
    gc = (payload.get("completeness") or {}).get("garmin") or {}
    meta = {
        "last_sync_at": now_str,
        "garmin_history_seeded": True,
        "garmin_partial": int(gc.get("daily_details_missing") or 0) > 0,
        "pending_details": int(sc.get("details_missing") or 0),
        "archive_hash": tree_hash,
        "payload_hash": payload_hash,
        "logs": [f"[{now_str}] (seed) 由本機完整快取上傳至 GitHub Private Repo"],
    }
    archive_bytes = pack_data_dir(data_dir)
    payload_bytes = gzip.compress(json.dumps(payload, ensure_ascii=False).encode("utf-8"), compresslevel=6)
    meta_bytes = json.dumps(meta, ensure_ascii=False).encode("utf-8")
    shas = store.save_bundle({
        ARCHIVE_BLOB_PATH: archive_bytes,
        PAYLOAD_BLOB_PATH: payload_bytes,
        META_BLOB_PATH: meta_bytes,
    })
    return {
        "repo": store.repo,
        "branch": store.branch,
        "archive_bytes": len(archive_bytes),
        "payload_bytes": len(payload_bytes),
        "meta": meta,
        "shas": shas,
    }


if __name__ == "__main__":
    import argparse
    from garmin_personal_mcp.config import get_data_dir, load_dotenv

    load_dotenv()
    parser = argparse.ArgumentParser(description="Upload local fitness cache to GitHub Private Repo.")
    parser.add_argument("--data-dir", type=Path, default=None, help="Override FITNESS_DATA_DIR")
    parser.add_argument("--repo", default=None, help="Target owner/repo")
    parser.add_argument("--branch", default=None, help="Target branch (default: main)")
    args = parser.parse_args()
    target_dir = args.data_dir or get_data_dir()
    res = seed_github_from_local(target_dir, repo=args.repo, branch=args.branch)
    print(
        f"Uploaded to {res['repo']}@{res['branch']}: "
        f"archive={res['archive_bytes']}B, payload={res['payload_bytes']}B"
    )
