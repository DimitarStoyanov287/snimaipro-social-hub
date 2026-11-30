"""Spoken markers (docs/ARCHITECTURE.md, "Spoken markers") and the script_doc path of the worker."""
import pytest

from worker import main as main_mod
from worker.drive import DriveFile
from worker.takes import (
    apply_marks, build_stream, detect_markers, parse_number, takes_for_line, tokens_of,
)
from worker.tests.test_main import FakeDb, FakeDrive, StubTranscriber, fake_probe_factory, info, noop_extract

LINE = "днес ще ви покажа новата камера"
LINE_TOKENS = LINE.split()


def stream_from(parts, step=0.4):
    """parts: list of strings (speech, words get timings) or floats (silence in seconds).
    Whisper-like: punctuation stays attached to words."""
    words, t = [], 0.0
    for p in parts:
        if isinstance(p, (int, float)):
            t += p
            continue
        for w in p.split():
            words.append({"w": w, "s": round(t, 3), "e": round(t + step - 0.05, 3), "p": 0.9})
            t += step
    return words


def kinds(words, lines=None):
    return [(m.kind, m.scene, m.take) for m in build_stream(words, lines).markers]


# ---------------------------------------------------------------- slate
@pytest.mark.parametrize(
    "text, scene, take",
    [
        ("сцена три дубъл две", 3, 2),
        ("Сцена три, дубъл две.", 3, 2),
        ("сцена 3 дубъл 2", 3, 2),
        ("Сцена 3, дубъл 2", 3, 2),
        ("сцена 3. Дубъл 2.", 3, 2),
        ("сцена три дубл две", 3, 2),  # Whisper drops the soft sign
        ("сцена двайсет и пет дубъл десет", 25, 10),
        ("сцена двадесет и едно дубъл единайсет", 21, 11),
        ("сцена 12 дубъл 1", 12, 1),
        ("сцена шест", 6, None),
        ("дубъл четири", None, 4),
        ("сцена тринайсет, дубъл трийсет", 13, 30),
    ],
)
def test_slate_variants(text, scene, take):
    assert kinds(stream_from([text])) == [("slate", scene, take)]


def test_slate_rejects_bad_numbers_and_plain_words():
    assert kinds(stream_from(["сцена 31 дубъл 2"])) == [("slate", None, 2)]  # 31 is out of range, the take number still reads
    assert kinds(stream_from(["тази сцена е хубава"])) == []
    assert kinds(stream_from(["сцена"])) == []


def test_parse_number():
    assert parse_number(["три"], 0) == (3, 1)
    assert parse_number(["двайсет", "и", "пет", "x"], 0) == (25, 3)
    assert parse_number(["30"], 0) == (30, 1)
    assert parse_number(["0"], 0) is None
    assert parse_number(["камера"], 0) is None


def test_slate_tokens_excluded_even_if_digits_could_match_line():
    w = stream_from(["сцена три дубъл две", 1.0, "три камери"])
    st = build_stream(w)
    assert st.markers[0].i == 0 and st.markers[0].j == 3
    assert st.runs() == [(4, 5)]


# ---------------------------------------------------------------- phrase markers
@pytest.mark.parametrize("text", ["стоп отново", "Стоп, отново.", "стоп-отново", "стоп, отново!"])
def test_stop_again_with_and_without_comma(text):
    assert kinds(stream_from([text])) == [("fluff", None, None)]


def test_phrase_markers_and_non_markers():
    assert kinds(stream_from(["пазим"])) == [("keep", None, None)]
    assert kinds(stream_from(["Пазим!"])) == [("keep", None, None)]
    assert kinds(stream_from(["не става"])) == [("bad", None, None)]
    assert kinds(stream_from(["не, става"])) == [("bad", None, None)]
    assert kinds(stream_from(["стоп"])) == []
    assert kinds(stream_from(["отново"])) == []
    assert kinds(stream_from(["не знам"])) == []


def test_phrase_in_script_is_not_a_marker():
    w = stream_from(["не става за всичко"])
    assert kinds(w) == [("bad", None, None)]
    assert kinds(w, ["Тази камера не става за всичко."]) == []


# ---------------------------------------------------------------- spans and text
def test_spans_never_include_marker_words_and_never_cross_them():
    # a take interrupted by "стоп отново" and continued: the two halves must not merge into one span
    w = stream_from(["днес ще ви", "стоп, отново", "покажа новата камера"])
    st = build_stream(w)
    assert st.runs() == [(0, 2), (5, 7)]
    for row in takes_for_line(0, LINE, [(1, 0, st)]):
        assert "стоп" not in row["text"].lower() and "отново" not in row["text"].lower()


def test_take_text_and_times_skip_marker_words():
    w = stream_from(["сцена три дубъл две,", 0.5, LINE, 0.3, "пазим"])
    rows = takes_for_line(0, LINE, [(1, 0, build_stream(w))])
    assert len(rows) == 1
    t = rows[0]
    for bad in ("сцена", "дубъл", "пазим", "три", "две"):
        assert bad not in t["text"].lower().split()
    assert t["text"] == LINE
    first_word = [x for x in w if x["w"] == "днес"][0]
    last_word = [x for x in w if x["w"] == "камера"][0]
    assert t["start_s"] == pytest.approx(first_word["s"], abs=1e-3)
    assert t["end_s"] == pytest.approx(last_word["e"], abs=1e-3)


def test_no_markers_means_unchanged_scores():
    w = stream_from([LINE, 2.0, "днес ще ъъ ви покажа новата камера"])
    a = takes_for_line(0, LINE, [(1, 0, build_stream(w))])
    st = build_stream(w)
    assert st.markers == []
    assert [r["rank"] for r in a] == [1, 2]
    assert a[0]["score"] > 0.9


# ---------------------------------------------------------------- penalties and bonuses
def two_takes(middle):
    """take A, <middle>, long silence, take B (same text). B is later, so it wins ties on recency."""
    return stream_from([LINE, *middle, 8.0, LINE])


def by_start(rows):
    return sorted(rows, key=lambda r: r["start_s"])


def test_stop_again_penalises_the_preceding_take_only():
    plain = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(two_takes([])))]))
    marked = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(two_takes([0.3, "стоп, отново"])))]))
    assert plain[0]["score"] < plain[1]["score"]  # recency
    assert marked[0]["score"] == pytest.approx(plain[0]["score"] * 0.5, abs=2e-4)
    assert marked[1]["score"] == pytest.approx(plain[1]["score"], abs=1e-6)
    assert [r["chosen"] for r in marked] == [False, True]


def test_stop_again_flips_the_ranking_for_an_earlier_better_take():
    # earlier take is clean, later one has fillers; without the marker the clean take wins only if score says so
    w = stream_from([LINE, 0.3, "стоп отново", 2.0, "днес ъъ ще ви ами покажа новата камера значи"])
    rows = takes_for_line(0, LINE, [(1, 0, build_stream(w))])
    assert rows[0]["start_s"] > 3.0 and rows[0]["chosen"]
    assert "стоп" not in " ".join(r["text"] for r in rows).lower()


def test_keep_bonus_within_three_seconds_and_capped():
    base = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(stream_from([LINE, 8.0, LINE])))]))
    near = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(stream_from([LINE, 2.0, "пазим", 8.0, LINE])))]))
    assert near[0]["score"] == pytest.approx(min(1.0, base[0]["score"] + 0.15), abs=2e-4)
    assert near[1]["score"] == pytest.approx(base[1]["score"], abs=1e-6)
    assert all(0 <= r["score"] <= 1 for r in near)
    assert apply_marks(0.97, ("keep",)) == 1.0


def test_keep_after_more_than_three_seconds_does_nothing():
    base = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(stream_from([LINE, 8.0, LINE])))]))
    far = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(stream_from([LINE, 3.6, "пазим", 8.0, LINE])))]))
    assert far[0]["score"] == pytest.approx(base[0]["score"], abs=1e-6)


def test_not_good_multiplies_by_point_three():
    base = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(stream_from([LINE, 8.0, LINE])))]))
    bad = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(stream_from([LINE, 1.0, "не става", 8.0, LINE])))]))
    assert bad[0]["score"] == pytest.approx(base[0]["score"] * 0.3, abs=2e-4)
    assert bad[1]["chosen"] and not bad[0]["chosen"]


def test_marker_does_not_leak_to_an_unrelated_earlier_take():
    # a take, lots of unrelated talk, then "не става": the first take is too far away
    w = stream_from([LINE, 0.5, "и така нататък още много приказки без край", 0.5, "не става"])
    st = build_stream(w)
    assert st.markers and st.markers[0].kind == "bad"
    row = takes_for_line(0, LINE, [(1, 0, st)])[0]
    base = takes_for_line(0, LINE, [(1, 0, build_stream(stream_from([LINE])))])[0]
    assert row["score"] == pytest.approx(base["score"], abs=1e-6)


def test_markers_only_affect_their_own_clip():
    clip_a = build_stream(stream_from([LINE, 0.3, "стоп отново"]))
    clip_b = build_stream(stream_from([LINE]))
    rows = takes_for_line(0, LINE, [(1, 0, clip_a), (2, 1, clip_b)])
    by_clip = {r["clip_id"]: r for r in rows}
    assert by_clip[1]["score"] < by_clip[2]["score"] * 0.6
    assert rows[0]["clip_id"] == 2


def test_scene_bonus_via_slate_only_when_scenes_match():
    w = stream_from(["сцена два дубъл один", 0.5, LINE])
    st = build_stream(w)
    plain = takes_for_line(0, LINE, [(1, 0, st)])[0]["score"]
    match = takes_for_line(0, LINE, [(1, 0, st)], line_scene=2)[0]["score"]
    other = takes_for_line(0, LINE, [(1, 0, st)], line_scene=3)[0]["score"]
    none = takes_for_line(0, LINE, [(1, 0, build_stream(stream_from([LINE])))], line_scene=2)[0]["score"]
    assert match == pytest.approx(min(1.0, plain + 0.05), abs=2e-4)
    assert other == pytest.approx(plain, abs=1e-6)
    assert none == pytest.approx(plain, abs=1e-6)


def test_scene_slate_digits_and_latest_slate_wins():
    w = stream_from(["сцена 1 дубъл 1", 0.4, LINE, 6.0, "сцена 2, дубъл 1", 0.4, LINE])
    rows = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(w))], line_scene=2))
    first, second = rows
    plain = by_start(takes_for_line(0, LINE, [(1, 0, build_stream(w))]))
    assert first["score"] == pytest.approx(plain[0]["score"], abs=1e-6)
    assert second["score"] == pytest.approx(min(1.0, plain[1]["score"] + 0.05), abs=2e-4)


def test_apply_marks_order_and_clamp():
    assert apply_marks(0.8, ("fluff",)) == pytest.approx(0.4)
    assert apply_marks(0.8, ("bad", "keep")) == pytest.approx(0.8 * 0.3 + 0.15)
    assert apply_marks(0.8, ("fluff", "bad")) == pytest.approx(0.12)
    assert apply_marks(0.98, ("keep", "scene")) == 1.0
    assert apply_marks(0.0, ()) == 0.0


def test_tokens_stay_in_sync():
    w = stream_from(["сцена три дубъл две,", LINE, "пазим"])
    st = build_stream(w)
    assert len(st.tokens) == len(st.orig) == len(tokens_of(" ".join(x["w"] for x in w)))
    assert detect_markers(st) == st.markers


# ---------------------------------------------------------------- worker: script_doc vs legacy
SCRIPT = "Днес ще ви покажа новата камера. После включваме микрофона."


def run_job(job, speech):
    db = FakeDb([job])
    main_mod.run(db, FakeDrive([DriveFile("a", "a.mp4", 1, None)]), StubTranscriber([speech]),
                 probe=fake_probe_factory([info(None)]), extract_wav=noop_extract)
    assert db.final[job["id"]][0] == "done"
    return db


def base_job(**kw):
    return {"id": "J1", "drive_folder_id": "F", "script": SCRIPT, "language": "bg", **kw}


def ws(*parts):
    return stream_from(list(parts))


def test_legacy_job_splits_the_script():
    db = run_job(base_job(), ws(LINE, 1.0, "после включваме микрофона"))
    assert db.lines == ["Днес ще ви покажа новата камера.", "После включваме микрофона."]
    assert {t["line_idx"] for t in db.takes} == {0, 1}


def test_script_doc_uses_script_lines_as_is_without_resplitting():
    long_line = "Днес ще ви покажа новата камера. После включваме микрофона."  # one spoken line with a sentence end inside
    doc = {"meta": {"zoom": "авто"}, "lines": [{"idx": 0, "scene": 1, "text": long_line}], "boundaries": [], "warnings": []}
    db = run_job(base_job(script_doc=doc, script_lines=[long_line]), ws(LINE, 0.5, "после включваме микрофона"))
    assert db.lines is None  # the web wrote script_lines, the worker does not touch them
    assert {t["line_idx"] for t in db.takes} == {0}
    assert db.takes[0]["chosen"]


def test_script_doc_without_script_lines_falls_back_to_doc_text():
    doc = {"meta": {}, "lines": [{"idx": 0, "scene": 1, "text": LINE}, {"idx": 1, "scene": 2, "text": "после включваме микрофона"}]}
    db = run_job(base_job(script_doc=doc), ws(LINE, 1.0, "после включваме микрофона"))
    assert {t["line_idx"] for t in db.takes} == {0, 1}


def test_script_doc_scene_feeds_the_scene_bonus():
    doc = {"meta": {}, "lines": [{"idx": 0, "scene": 2, "text": LINE}]}
    speech = ws("сцена два дубъл едно", 0.5, LINE)
    with_doc = run_job(base_job(script_doc=doc, script_lines=[LINE]), speech)
    no_doc = run_job(base_job(script=LINE), speech)
    assert with_doc.takes[0]["score"] == pytest.approx(min(1.0, no_doc.takes[0]["score"] + 0.05), abs=2e-4)
    assert no_doc.takes[0]["text"] == LINE


def test_markers_never_end_up_in_stored_rows_or_logs(caplog):
    import logging
    caplog.set_level(logging.INFO)
    db = run_job(base_job(script=LINE), ws("сцена три дубъл две", 0.4, LINE, 0.3, "пазим"))
    assert all(w not in caplog.text for w in ("пазим", "дубъл", "камера"))
    assert all(w not in str(db.takes) for w in ("пазим", "дубъл", "сцена"))
    assert "keep" in caplog.text  # marker counts are logged, text is not
