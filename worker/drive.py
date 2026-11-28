"""Google Drive access with a service account (read only)."""
from __future__ import annotations

import io
import json
import os
import time
from dataclasses import dataclass

from .errors import JobError

MEDIA_EXTENSIONS = {".mp4", ".mov", ".m4v", ".mxf", ".mts", ".avi", ".wav", ".m4a", ".mp3"}
SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
CHUNK = 16 * 1024 * 1024


@dataclass
class DriveFile:
    id: str
    name: str
    size: int | None
    created_time: str | None


def is_media_name(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in MEDIA_EXTENSIONS


class DriveClient:
    def __init__(self, service_account_json: str | None = None, service=None):
        if service is None:
            from googleapiclient.discovery import build

            raw = service_account_json or os.environ.get("GOOGLE_SERVICE_ACCOUNT_JSON", "")
            if raw.strip():
                from google.oauth2 import service_account

                try:
                    info = json.loads(raw)
                except json.JSONDecodeError:
                    raise JobError("GOOGLE_SERVICE_ACCOUNT_JSON не е валиден JSON.") from None
                creds = service_account.Credentials.from_service_account_info(info, scopes=SCOPES)
            else:
                # Keyless: Workload Identity Federation (google-github-actions/auth sets up
                # application default credentials that impersonate the service account).
                import google.auth
                import google.auth.exceptions

                try:
                    creds, _ = google.auth.default(scopes=SCOPES)
                except google.auth.exceptions.DefaultCredentialsError:
                    raise JobError("Няма достъп до Google Drive: настрой Workload Identity или GOOGLE_SERVICE_ACCOUNT_JSON.") from None
            service = build("drive", "v3", credentials=creds, cache_discovery=False)
        self.service = service

    def list_media(self, folder_id: str) -> list[DriveFile]:
        from googleapiclient.errors import HttpError

        files: list[DriveFile] = []
        token = None
        while True:
            try:
                resp = (
                    self.service.files()
                    .list(
                        q=f"'{folder_id}' in parents and trashed = false",
                        fields="nextPageToken, files(id, name, size, createdTime)",
                        pageSize=1000,
                        pageToken=token,
                        supportsAllDrives=True,
                        includeItemsFromAllDrives=True,
                    )
                    .execute(num_retries=3)
                )
            except HttpError as e:
                if getattr(e.resp, "status", None) in (403, 404):
                    raise JobError(
                        "Нямам достъп до Google Drive папката. Сподели я с имейла на service account-а (Viewer)."
                    ) from None
                raise
            for f in resp.get("files", []):
                if is_media_name(f.get("name", "")):
                    size = f.get("size")
                    files.append(DriveFile(f["id"], f["name"], int(size) if size else None, f.get("createdTime")))
            token = resp.get("nextPageToken")
            if not token:
                return files

    def download(self, file_id: str, dest_path: str, attempts: int = 3) -> None:
        from googleapiclient.http import MediaIoBaseDownload

        last: Exception | None = None
        for attempt in range(attempts):
            try:
                request = self.service.files().get_media(fileId=file_id, supportsAllDrives=True)
                with open(dest_path, "wb") as fh:
                    dl = MediaIoBaseDownload(fh, request, chunksize=CHUNK)
                    done = False
                    while not done:
                        _, done = dl.next_chunk(num_retries=5)
                return
            except Exception as e:  # network or quota hiccup: restart the file
                last = e
                time.sleep(2 * (attempt + 1))
        raise JobError("Неуспешно изтегляне на файл от Google Drive.") from last
