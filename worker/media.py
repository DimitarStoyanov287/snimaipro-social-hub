"""ffprobe metadata and ffmpeg audio extraction."""
from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from datetime import datetime, timezone
from fractions import Fraction

from .errors import JobError


@dataclass
class MediaInfo:
    duration_s: float
    fps: float | None
    width: int | None
    height: int | None
    start_tc: str | None
    creation_time: datetime | None
    has_audio: bool


def _fps(value: str | None) -> float | None:
    if not value or value in ("0/0", "0"):
        return None
    try:
        f = float(Fraction(value))
    except (ValueError, ZeroDivisionError):
        return None
    return round(f, 3) if f > 0 else None


def _rotation(stream: dict) -> int:
    tags = stream.get("tags") or {}
    if "rotate" in tags:
        try:
            return int(float(tags["rotate"]))
        except ValueError:
            pass
    for sd in stream.get("side_data_list") or []:
        if "rotation" in sd:
            try:
                return int(round(float(sd["rotation"])))
            except (TypeError, ValueError):
                pass
    return 0


def _parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def parse_probe(data: dict) -> MediaInfo:
    """Pure part of probe(): turn ffprobe JSON into MediaInfo."""
    streams = data.get("streams") or []
    fmt = data.get("format") or {}
    video = next(
        (s for s in streams if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")),
        None,
    )
    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    duration = None
    for src in (fmt, video or {}):
        try:
            duration = float(src.get("duration"))
            break
        except (TypeError, ValueError):
            continue
    if duration is None:
        for s in streams:
            try:
                duration = float(s.get("duration"))
                break
            except (TypeError, ValueError):
                continue
    if duration is None or duration <= 0:
        raise JobError("Не успях да прочета дължината на един от клиповете.")

    width = height = fps = None
    if video:
        width, height = video.get("width"), video.get("height")
        if width and height and abs(_rotation(video)) % 180 == 90:
            width, height = height, width
        fps = _fps(video.get("avg_frame_rate")) or _fps(video.get("r_frame_rate"))

    tc = None
    creation = None
    for src in [fmt, *streams]:
        tags = {k.lower(): v for k, v in (src.get("tags") or {}).items()}
        tc = tc or tags.get("timecode")
        creation = creation or _parse_time(tags.get("creation_time"))
    return MediaInfo(
        duration_s=round(duration, 3),
        fps=fps,
        width=int(width) if width else None,
        height=int(height) if height else None,
        start_tc=tc,
        creation_time=creation,
        has_audio=has_audio,
    )


def probe(path: str) -> MediaInfo:
    proc = subprocess.run(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise JobError("Един от файловете не може да се прочете като видео или аудио.")
    return parse_probe(json.loads(proc.stdout or "{}"))


def extract_wav(src: str, dst: str) -> None:
    proc = subprocess.run(
        ["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", src, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", dst],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise JobError("Неуспешно извличане на звука от един от клиповете.")
