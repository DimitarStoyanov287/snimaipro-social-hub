import logging
from datetime import datetime, timezone

import pytest

from worker import main as main_mod
from worker.drive import DriveFile
from worker.errors import JobError
from worker.media import MediaInfo

LINE1 = "днес ще ви покажа новата камера"
LINE2 = "после включваме микрофона"


def words(text, t0=0.0, step=0.4):
    out, t = [], t0
    for w in text.split():
        out.append({"w": w, "s": round(t, 3), "e": round(t + 0.35, 3), "p": 0.9})
        t += step
    return out


class FakeDb:
    def __init__(self, jobs):
        self.jobs = list(jobs)
        self.log = []
        self.clips, self.segments, self.takes = [], [], []
        self.final = {}
        self.lines = None
        self.progress_values = []

    def claim_next(self):
        return self.jobs.pop(0) if self.jobs else None

    def reset_job_data(self, job_id): self.log.append(("reset", job_id))
    def progress(self, job_id, p, msg): self.progress_values.append(p)
    def set_script_lines(self, job_id, lines): self.lines = lines
    def insert_clips(self, rows):
        self.clips += rows
        return [{"id": 100 + i, "drive_file_id": r["drive_file_id"]} for i, r in enumerate(rows)]
    def insert_segments(self, rows): self.segments += rows
    def insert_takes(self, rows): self.takes += rows
    def mark_done(self, job_id, msg): self.final[job_id] = ("done", msg)
    def mark_error(self, job_id, msg): self.final[job_id] = ("error", msg)


class FakeDrive:
    def __init__(self, files): self.files = files; self.downloaded = []
    def list_media(self, folder):
        if isinstance(self.files, Exception): raise self.files
        return self.files
    def download(self, fid, dest):
        self.downloaded.append(dest)
        open(dest, "wb").write(b"x")


class StubTranscriber:
    def __init__(self, by_name): self.by_name = by_name; self.calls = 0; self.order = []
    def transcribe(self, wav, language):
        i = self.calls; self.calls += 1
        self.order.append(language)
        w = self.by_name[i]
        return [{"start": w[0]["s"], "end": w[-1]["e"], "text": " ".join(x["w"] for x in w), "words": w}] if w else []


def fake_probe_factory(infos):
    it = iter(infos)
    return lambda path: next(it)


def info(created, dur=10.0, audio=True):
    return MediaInfo(dur, 25.0, 1080, 1920, None, created, audio)


def noop_extract(src, dst): open(dst, "wb").write(b"w")


def job(script=LINE1 + ". " + LINE2 + ".", jid="J1"):
    return {"id": jid, "drive_folder_id": "F", "script": script, "language": "bg"}


def test_full_flow_orders_clips_and_picks_latest_clean_take(caplog):
    caplog.set_level(logging.INFO)
    f = [DriveFile("a", "b_clip.mov", 1, None), DriveFile("b", "a_clip.mov", 1, None)]
    # file a was recorded later than b
    infos = [info(datetime(2026, 1, 2, tzinfo=timezone.utc)), info(datetime(2026, 1, 1, tzinfo=timezone.utc))]
    tr = StubTranscriber([
        words("днес ще ви покажа новата камера после включваме микрофона"),  # file a (later)
        words("днес ще ъъ ви покажа новата камера"),  # file b (earlier)
    ])
    db, drive = FakeDb([job()]), FakeDrive(f)
    n = main_mod.run(db, drive, tr, probe=fake_probe_factory(infos), extract_wav=noop_extract)
    assert n == 1
    assert db.final["J1"][0] == "done"
    # earlier clip got sort_order 0
    assert [(c["drive_file_id"], c["sort_order"]) for c in db.clips] == [("b", 0), ("a", 1)]
    assert db.lines == [LINE1 + ".", LINE2 + "."]
    line0 = sorted((t for t in db.takes if t["line_idx"] == 0), key=lambda t: t["rank"])
    assert line0[0]["clip_id"] == 101 and line0[0]["chosen"] and not line0[1]["chosen"]
    assert all(t["job_id"] == "J1" for t in db.takes)
    assert [t["rank"] for t in db.takes if t["line_idx"] == 1] == [1]
    assert db.progress_values[0] == 5 and db.progress_values[-1] == 95 and db.progress_values == sorted(db.progress_values)
    assert tr.order == ["bg", "bg"]
    # temp files gone
    import os
    assert not any(os.path.exists(p) for p in drive.downloaded)
    # privacy: no transcript, names or script in logs or final message
    blob = caplog.text + db.final["J1"][1]
    for secret in ("камера", "микрофона", "clip.mov", "покажа"):
        assert secret not in blob


def test_no_script_mode_no_takes():
    db = FakeDb([job(script=None)])
    main_mod.run(db, FakeDrive([DriveFile("a", "a.mp4", 1, None)]), StubTranscriber([words("едно две три")]),
                 probe=fake_probe_factory([info(None)]), extract_wav=noop_extract)
    assert db.final["J1"][0] == "done"
    assert db.lines == [] and db.takes == [] and len(db.segments) == 1
    assert db.segments[0]["idx"] == 0 and db.segments[0]["clip_id"] == 100


def test_missing_creation_time_sorts_by_name_last():
    f = [DriveFile("a", "z.mp4", 1, None), DriveFile("b", "a.mp4", 1, None), DriveFile("c", "m.mp4", 1, None)]
    infos = [info(datetime(2026, 1, 1, tzinfo=timezone.utc)), info(None), info(None)]
    db = FakeDb([job(script=None)])
    main_mod.run(db, FakeDrive(f), StubTranscriber([[], [], []]),
                 probe=fake_probe_factory(infos), extract_wav=noop_extract)
    assert [c["drive_file_id"] for c in db.clips] == ["a", "b", "c"]  # z (has time), a, m


def test_empty_folder_is_readable_error():
    db = FakeDb([job()])
    main_mod.run(db, FakeDrive([]), StubTranscriber([]))
    assert db.final["J1"][0] == "error" and "папката" in db.final["J1"][1]


def test_drive_job_error_message_passes_through():
    db = FakeDb([job()])
    main_mod.run(db, FakeDrive(JobError("Нямам достъп до папката.")), StubTranscriber([]))
    assert db.final["J1"] == ("error", "Нямам достъп до папката.")


def test_unexpected_error_hides_details(caplog):
    class Boom(StubTranscriber):
        def transcribe(self, wav, language): raise ValueError("текст от транскрипта")
    db = FakeDb([job()])
    main_mod.run(db, FakeDrive([DriveFile("a", "a.mp4", 1, None)]), Boom([]),
                 probe=fake_probe_factory([info(None)]), extract_wav=noop_extract)
    st, msg = db.final["J1"]
    assert st == "error" and "транскрипта" not in msg and "транскрипта" not in caplog.text


def test_max_three_jobs_per_run():
    db = FakeDb([job(jid=f"J{i}", script=None) for i in range(5)])
    n = main_mod.run(db, FakeDrive([]), StubTranscriber([]))
    assert n == 3 and len(db.jobs) == 2


def test_bad_clip_skipped_but_job_completes():
    f = [DriveFile("a", "a.mp4", 1, None), DriveFile("b", "b.mp4", 1, None)]
    calls = {"n": 0}

    def probe(path):
        calls["n"] += 1
        if calls["n"] == 1:
            raise JobError("bad")
        return info(None)

    db = FakeDb([job(script=None)])
    main_mod.run(db, FakeDrive(f), StubTranscriber([words("а б в")]), probe=probe, extract_wav=noop_extract)
    st, msg = db.final["J1"]
    assert st == "done" and "Пропуснати файлове: 1" in msg and len(db.clips) == 1


def test_rerun_resets_first():
    db = FakeDb([job(script=None)])
    main_mod.run(db, FakeDrive([]), StubTranscriber([]))
    assert db.log[0] == ("reset", "J1")
