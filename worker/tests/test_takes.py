import pytest

from worker.takes import (
    Stream, build_stream, count_fillers, count_restarts, find_spans, normalize, rank_candidates, score_formula,
    takes_for_line, tokens_of, candidates_for_line,
)

LINE = "днес ще ви покажа новата камера"  # 6 words


def mk_words(text: str, t0: float = 0.0, step: float = 0.4):
    out = []
    t = t0
    for w in text.split():
        out.append({"w": w, "s": round(t, 3), "e": round(t + step - 0.05, 3), "p": 0.9})
        t += step
    return out


def stream_of(*parts, gap=1.5):
    words, t = [], 0.0
    for p in parts:
        ws = mk_words(p, t)
        words += ws
        t = ws[-1]["e"] + gap
    return build_stream(words)


def test_normalize():
    assert normalize("  Днес, ЩЕ  ви... покажа!  ") == "днес ще ви покажа"
    assert normalize("Ёж и 3 камери") == "еж и 3 камери"
    assert tokens_of("—") == []


def test_fillers():
    assert count_fillers(tokens_of("ъъ днес ами значи ще ммм ви")) == 4
    assert count_fillers(tokens_of("значимо амиго")) == 0


def test_restarts():
    assert count_restarts(tokens_of("днес ще ви покажа")) == 0
    assert count_restarts(tokens_of("днес днес ще ви покажа")) == 1
    assert count_restarts(tokens_of("днес ще днес ще ви покажа камерата")) == 1
    assert count_restarts(tokens_of("днес ще ви покажа камерата нали днес ще ви покажа камерата")) == 0  # too late
    assert count_restarts(tokens_of("днес ще ъъ днес ще ви покажа новата камера")) >= 1


def test_line_said_once():
    s = stream_of("и така днес ще ви покажа новата камера хайде")
    spans = find_spans(tokens_of(LINE), s)
    assert len(spans) == 1
    assert spans[0].similarity == 1.0
    assert s.tokens[spans[0].i] == "днес"
    assert s.tokens[spans[0].j] == "камера"


def test_line_said_three_times_last_clean():
    s = stream_of(
        "днес ще ви покажа новата",
        "днес ще ъъ ви покажа новата камера",
        "днес ще ви покажа новата камера",
    )
    cands = candidates_for_line(LINE, 1, 0, s)
    top = rank_candidates(cands)
    assert top[0].similarity == 1.0 and top[0].fillers == 0
    assert top[0].start_s > top[1].start_s  # latest clean take wins
    assert len(cands) == 3


def test_filler_take_counts_filler_and_loses():
    s = stream_of("днес ще ви ъъ покажа новата камера", "днес ще ви покажа новата камера")
    top = rank_candidates(candidates_for_line(LINE, 1, 0, s))
    assert top[0].fillers == 0
    assert top[1].fillers == 1


def test_filler_in_script_not_counted():
    s = stream_of("значи днес ще ви покажа")
    c = candidates_for_line("значи днес ще ви покажа", 1, 0, s)
    assert c[0].fillers == 0


def test_partial_take_found_with_lower_similarity():
    s = stream_of("днес ще ви покажа новата")
    spans = find_spans(tokens_of(LINE), s)
    assert len(spans) == 1
    assert 0.55 <= spans[0].similarity < 1.0


def test_unrelated_text_gives_nothing():
    assert find_spans(tokens_of(LINE), stream_of("въобще не става дума за това тук сега")) == []


def test_span_across_segment_boundaries():
    # the stream is the concatenation of segment words, so a take can start in one segment and end in the next
    seg1 = mk_words("днес ще ви", 0.0)
    seg2 = mk_words("покажа новата камера", 1.3)
    s = build_stream(seg1 + seg2)
    sp = find_spans(tokens_of(LINE), s)
    assert len(sp) == 1 and sp[0].similarity == 1.0
    assert (sp[0].i, sp[0].j) == (0, 5)


def test_overlapping_spans_merge_keep_best():
    s = stream_of("днес ще ви покажа новата камера камера")
    sp = find_spans(tokens_of(LINE), s)
    assert len(sp) == 1 and sp[0].similarity == 1.0


def test_times_text_and_pace():
    s = stream_of("и днес ще ви покажа новата камера")
    c = candidates_for_line(LINE, 7, 3, s)[0]
    assert c.clip_id == 7
    assert c.start_s == 0.4 and c.end_s == 2.75
    assert c.text == "днес ще ви покажа новата камера"
    assert c.words_per_sec == round(6 / 2.35, 2)


def test_score_formula_exact():
    assert score_formula(1.0, 0, 0, 1.0, 3.0) == pytest.approx(1.0)
    assert score_formula(0.8, 2, 1, 0.5, 5.0) == pytest.approx(0.6 * 0.8 + 0.15 * 0.5 + 0.10 * (2 / 3) + 0.05 + 0.025)
    assert score_formula(0.8, 9, 9, 0.0, None) == pytest.approx(0.48 + 0.025)  # caps at 4 fillers, 3 restarts
    assert score_formula(1.0, 0, 0, 0, 2.0) == pytest.approx(0.60 + 0.15 + 0.10 + 0.05)
    assert score_formula(1.0, 0, 0, 0, 3.8) == score_formula(1.0, 0, 0, 0, 2.0)
    assert score_formula(1.0, 0, 0, 0, 3.81) == pytest.approx(0.875)


def test_recency_and_ranking_rows():
    s1 = stream_of("днес ще ви покажа новата камера")
    s2 = stream_of("днес ще ви покажа новата камера")
    rows = takes_for_line(0, LINE, [(11, 0, s1), (22, 1, s2)])
    assert [r["rank"] for r in rows] == [1, 2]
    assert rows[0]["clip_id"] == 22 and rows[0]["chosen"] is True
    assert rows[1]["chosen"] is False
    assert rows[0]["score"] > rows[1]["score"]
    # same similarity, no flaws: only recency differs: 0.10 * (1 - 0)
    assert round(rows[0]["score"] - rows[1]["score"], 4) == 0.10


def test_keep_top_five_only():
    parts = ["днес ще ви покажа новата камера"] * 8
    rows = takes_for_line(0, LINE, [(1, 0, stream_of(*parts))])
    assert len(rows) == 5
    assert sum(r["chosen"] for r in rows) == 1
    assert rows[0]["start_s"] == max(r["start_s"] for r in rows)


def test_no_candidates_no_rows():
    assert takes_for_line(0, LINE, [(1, 0, stream_of("нищо общо"))]) == []
