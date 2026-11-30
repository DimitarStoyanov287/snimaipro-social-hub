"""Worker entry point: claim queued montage jobs, transcribe clips, find takes.

Privacy: this repo is public and Actions logs are public. Log only ids, counts and durations,
never transcript text, file names or script text.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import tempfile
import time
from datetime import datetime, timezone

from . import media as media_mod
from . import takes as takes_mod
from .db import Db
from .drive import DriveClient
from .errors import JobError
from .script import split_script
from .transcribe import FasterWhisperTranscriber

log = logging.getLogger("worker")
MAX_JOBS_PER_RUN = 3
_FAR_FUTURE = datetime.max.replace(tzinfo=timezone.utc)


def _ext(name: str) -> str:
    return os.path.splitext(name)[1].lower() or ".bin"


def resolve_script(job: dict) -> tuple[list[str], list[int | None], bool]:
    """(lines, scene per line, from_doc). With `script_doc` the web's `script_lines` are used as-is
    (no re-splitting); older jobs keep the splitter and have no scenes."""
    doc = job.get("script_doc")
    if isinstance(doc, str):
        try:
            doc = json.loads(doc)
        except ValueError:
            doc = None
    if not isinstance(doc, dict):
        return split_script(job.get("script")), [], False
    doc_lines = [l for l in (doc.get("lines") or []) if isinstance(l, dict)]
    lines = job.get("script_lines")
    if isinstance(lines, str):
        try:
            lines = json.loads(lines)
        except ValueError:
            lines = None
    if not isinstance(lines, list):
        lines = [str(l.get("text", "")) for l in doc_lines]
    lines = [str(l) for l in lines]
    scenes: list[int | None] = []
    for pos in range(len(lines)):
        sc = doc_lines[pos].get("scene") if pos < len(doc_lines) else None
        scenes.append(sc if isinstance(sc, int) and not isinstance(sc, bool) else None)
    return lines, scenes, True


def process_job(job: dict, db, drive, transcriber, probe=media_mod.probe, extract_wav=media_mod.extract_wav) -> None:
    job_id = job["id"]
    t0 = time.time()
    db.reset_job_data(job_id)

    files = drive.list_media(job["drive_folder_id"])
    if not files:
        raise JobError("В папката няма видео или аудио файлове (mp4, mov, m4v, mxf, mts, avi, wav, m4a, mp3).")
    total = len(files)
    language = (job.get("language") or "bg").strip() or None
    log.info("job %s: %d files", job_id, total)

    results: list[dict] = []
    skipped = 0
    for n, f in enumerate(files, start=1):
        db.progress(job_id, 5 + int(85 * (n - 1) / total), f"Обработка на клип {n} от {total}.")
        with tempfile.TemporaryDirectory(prefix="montage-") as tmp:
            src = os.path.join(tmp, "clip" + _ext(f.name))
            try:
                drive.download(f.id, src)
                info = probe(src)
                segments: list[dict] = []
                if info.has_audio:
                    wav = os.path.join(tmp, "audio.wav")
                    extract_wav(src, wav)
                    segments = transcriber.transcribe(wav, language)
            except JobError:
                skipped += 1
                log.warning("job %s: clip %d skipped: %s", job_id, n, "JobError")
                continue
        words = sum(len(s.get("words", [])) for s in segments)
        log.info("job %s: clip %d/%d %.1fs, %d segments, %d words", job_id, n, total, info.duration_s, len(segments), words)
        results.append({"file": f, "info": info, "segments": segments})

    if not results:
        raise JobError("Нито един от файловете не можа да бъде обработен.")

    # recording order: creation_time, then name
    results.sort(
        key=lambda r: (r["info"].creation_time is None, r["info"].creation_time or _FAR_FUTURE, r["file"].name.lower())
    )

    clip_rows = [
        {
            "job_id": job_id,
            "drive_file_id": r["file"].id,
            "name": r["file"].name,
            "duration_s": r["info"].duration_s,
            "fps": r["info"].fps,
            "width": r["info"].width,
            "height": r["info"].height,
            "start_tc": r["info"].start_tc,
            "has_audio": r["info"].has_audio,
            "sort_order": i,
        }
        for i, r in enumerate(results)
    ]
    inserted = db.insert_clips(clip_rows)
    id_by_drive = {row["drive_file_id"]: int(row["id"]) for row in inserted}

    seg_rows: list[dict] = []
    clips_for_takes = []
    for i, r in enumerate(results):
        clip_id = id_by_drive[r["file"].id]
        all_words: list[dict] = []
        for idx, s in enumerate(r["segments"]):
            seg_rows.append(
                {
                    "job_id": job_id,
                    "clip_id": clip_id,
                    "idx": idx,
                    "start_s": s["start"],
                    "end_s": s["end"],
                    "text": s["text"],
                    "words": s.get("words", []),
                }
            )
            all_words.extend(s.get("words", []))
        clips_for_takes.append((clip_id, i, all_words))
    db.insert_segments(seg_rows)

    lines, scenes, from_doc = resolve_script(job)
    if not from_doc:
        db.set_script_lines(job_id, lines)
    take_count = 0
    if lines:
        db.progress(job_id, 95, "Търсене на дублите за всеки ред от сценария.")
        streams = [(cid, order, takes_mod.build_stream(w, lines)) for cid, order, w in clips_for_takes]
        counts: dict[str, int] = {}
        for _, _, st in streams:
            for m in st.markers:
                counts[m.kind] = counts.get(m.kind, 0) + 1
        if counts:
            log.info("job %s: spoken markers %s", job_id, dict(sorted(counts.items())))
        take_rows: list[dict] = []
        for line_idx, line in enumerate(lines):
            scene = scenes[line_idx] if line_idx < len(scenes) else None
            for row in takes_mod.takes_for_line(line_idx, line, streams, scene):
                row["job_id"] = job_id
                take_rows.append(row)
        db.insert_takes(take_rows)
        take_count = len(take_rows)

    msg = f"Готово: {len(results)} клипа, {len(seg_rows)} сегмента"
    if lines:
        msg += f", {len(lines)} реда от сценария, {take_count} дубъла"
    if skipped:
        msg += f". Пропуснати файлове: {skipped}"
    db.mark_done(job_id, msg + ".")
    log.info("job %s: done in %.0fs (%d clips, %d segments, %d lines, %d takes, %d skipped)",
             job_id, time.time() - t0, len(results), len(seg_rows), len(lines), take_count, skipped)


def run(db, drive, transcriber, max_jobs: int = MAX_JOBS_PER_RUN, **kw) -> int:
    done = 0
    if hasattr(db, "requeue_stale"):
        db.requeue_stale()
    for _ in range(max_jobs):
        job = db.claim_next()
        if not job:
            break
        try:
            process_job(job, db, drive, transcriber, **kw)
        except JobError as e:
            log.error("job %s failed: JobError", job["id"])
            db.mark_error(job["id"], e.message)
        except Exception as e:
            log.error("job %s failed: %s", job["id"], type(e).__name__)
            db.mark_error(job["id"], "Неочаквана грешка при обработката. Опитай отново или виж логовете в GitHub Actions.")
        done += 1
    log.info("run finished, %d job(s) processed", done)
    return done


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    missing = [k for k in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY") if not os.environ.get(k)]
    # Google: either a JSON key or keyless Workload Identity (GOOGLE_APPLICATION_CREDENTIALS from google-github-actions/auth).
    if not os.environ.get("GOOGLE_SERVICE_ACCOUNT_JSON") and not os.environ.get("GOOGLE_APPLICATION_CREDENTIALS"):
        missing.append("GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS")
    if missing:
        log.error("Missing environment variables: %s", ", ".join(missing))
        return 1
    db = Db()
    drive = DriveClient()
    run(db, drive, FasterWhisperTranscriber())
    return 0


if __name__ == "__main__":
    sys.exit(main())
