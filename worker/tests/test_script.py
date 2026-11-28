from worker.script import split_script


def test_empty():
    assert split_script(None) == []
    assert split_script("  \n \n") == []


def test_sentences_and_blank_lines():
    t = "Здравейте! Днес ще ви покажа камерата.\n\nКакво мислите? Пишете ни…"
    assert split_script(t) == ["Здравейте!", "Днес ще ви покажа камерата.", "Какво мислите?", "Пишете ни…"]


def test_abbreviations_stay_together():
    t = "Наемаме камери, обективи и др. техника. Т.е. всичко за снимките, т.н. пакет. Цената е 3.5 лв. на ден."
    assert split_script(t) == [
        "Наемаме камери, обективи и др. техника.",
        "Т.е. всичко за снимките, т.н. пакет.",
        "Цената е 3.5 лв. на ден.",
    ]


def test_line_breaks_split():
    assert split_script("първи ред без точка\nвтори ред\r\nтрети") == ["първи ред без точка", "втори ред", "трети"]


def test_long_line_splits_at_nearest_comma():
    words = [f"дума{i}" for i in range(30)]
    words[9] += ","
    words[14] += ","
    words[27] += ","
    out = split_script(" ".join(words) + ".")
    assert len(out) == 2
    assert out[0].split()[-1] == "дума14"
    assert all(len(x.split()) <= 25 for x in out)


def test_long_line_without_comma_stays():
    out = split_script(" ".join(["а"] * 30) + ".")
    assert len(out) == 1
