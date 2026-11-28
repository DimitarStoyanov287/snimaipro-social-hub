"""Supabase PostgREST access with the service role (plain httpx)."""
from __future__ import annotations

import os
import time
from datetime import datetime, timezone

import httpx

BATCH = 500


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Db:
    def __init__(self, url: str | None = None, key: str | None = None, client: httpx.Client | None = None):
        url = url or os.environ["SUPABASE_URL"]
        key = key or os.environ["SUPABASE_SERVICE_ROLE_KEY"]
        self.http = client or httpx.Client(timeout=60)
        self.base = url.rstrip("/") + "/rest/v1"
        self.headers = {"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"}

    def _request(self, method: str, table: str, *, params=None, json=None, prefer: str | None = None, retries: int = 3):
        headers = dict(self.headers)
        if prefer:
            headers["Prefer"] = prefer
        last: Exception | None = None
        for attempt in range(retries):
            try:
                r = self.http.request(method, f"{self.base}/{table}", params=params, json=json, headers=headers)
            except httpx.TransportError as e:
                last = e
            else:
                if r.status_code < 500 and r.status_code != 429:
                    if r.status_code >= 400:
                        # never include the body: it may echo row data
                        raise RuntimeError(f"PostgREST {method} {table} failed with status {r.status_code}")
                    return r.json() if r.content else None
                last = RuntimeError(f"PostgREST {method} {table} failed with status {r.status_code}")
            time.sleep(min(2**attempt, 8) if attempt < retries - 1 else 0)
        raise last  # type: ignore[misc]

    # ---- jobs ----
    def requeue_stale(self, max_hours: float = 6) -> None:
        """A job left in 'processing' longer than the workflow timeout died with its runner: queue it again."""
        cutoff = datetime.fromtimestamp(time.time() - max_hours * 3600, timezone.utc).isoformat()
        self._request(
            "PATCH",
            "edit_jobs",
            params={"status": "eq.processing", "started_at": f"lt.{cutoff}"},
            json={"status": "queued", "progress": 0, "message": "Предишната обработка прекъсна, пускам я отново."},
        )

    def claim_next(self, attempts: int = 3) -> dict | None:
        """Atomically claim the oldest queued job. Returns the job row or None."""
        for _ in range(attempts):
            rows = self._request(
                "GET", "edit_jobs", params={"select": "id", "status": "eq.queued", "order": "created_at.asc", "limit": "1"}
            )
            if not rows:
                return None
            job_id = rows[0]["id"]
            claimed = self._request(
                "PATCH",
                "edit_jobs",
                params={"id": f"eq.{job_id}", "status": "eq.queued"},
                json={
                    "status": "processing",
                    "progress": 5,
                    "message": "Заявката е взета, започва обработка.",
                    "started_at": _now(),
                    "finished_at": None,
                },
                prefer="return=representation",
            )
            if claimed:
                return claimed[0]
            # empty: someone else took it, look for the next one
        return None

    def update_job(self, job_id: str, **fields) -> None:
        self._request("PATCH", "edit_jobs", params={"id": f"eq.{job_id}"}, json=fields)

    def progress(self, job_id: str, progress: int, message: str) -> None:
        self.update_job(job_id, progress=max(0, min(100, int(progress))), message=message)

    def set_script_lines(self, job_id: str, lines: list[str]) -> None:
        self.update_job(job_id, script_lines=lines)

    def mark_done(self, job_id: str, message: str) -> None:
        self.update_job(job_id, status="done", progress=100, message=message, finished_at=_now())

    def mark_error(self, job_id: str, message: str) -> None:
        self.update_job(job_id, status="error", message=message, finished_at=_now())

    # ---- results ----
    def reset_job_data(self, job_id: str) -> None:
        """A re-run starts clean: delete old takes, segments and clips (children first)."""
        for table in ("edit_takes", "edit_segments", "edit_clips"):
            self._request("DELETE", table, params={"job_id": f"eq.{job_id}"})

    def insert_clip(self, row: dict) -> int:
        out = self._request("POST", "edit_clips", json=row, prefer="return=representation")
        return int(out[0]["id"])

    def insert_clips(self, rows: list[dict]) -> list[dict]:
        """Bulk insert, returns inserted rows (id, drive_file_id)."""
        out: list[dict] = []
        for i in range(0, len(rows), BATCH):
            out += self._request("POST", "edit_clips", json=rows[i : i + BATCH], prefer="return=representation")
        return out

    def insert_segments(self, rows: list[dict]) -> None:
        for i in range(0, len(rows), BATCH):
            self._request("POST", "edit_segments", json=rows[i : i + BATCH], prefer="return=minimal")

    def insert_takes(self, rows: list[dict]) -> None:
        for i in range(0, len(rows), BATCH):
            self._request("POST", "edit_takes", json=rows[i : i + BATCH], prefer="return=minimal")
