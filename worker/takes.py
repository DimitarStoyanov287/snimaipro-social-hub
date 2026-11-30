"""Take finding and scoring (pure functions). Formulas are the contract in docs/ARCHITECTURE.md."""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

from rapidfuzz import fuzz

THRESHOLD = 0.55
MIN_LEN_FACTOR = 0.6
MAX_LEN_FACTOR = 1.6
KEEP_PER_LINE = 5
FILLER_WORDS = {"ъъ", "ъ", "ммм", "ам", "ами", "значи", "демек", "такова", "нали"}
_FILLER_RE = re.compile(r"^(?:ъ+|м{2,})$")
_NON_WORD = re.compile(r"[^\w]+", re.UNICODE)


def normalize(text: str) -> str:
    text = text.lower().replace("ё", "е")
    text = text.replace("_", " ")
    text = _NON_WORD.sub(" ", text)
    return " ".join(text.split())


def tokens_of(text: str) -> list[str]:
    n = normalize(text)
    return n.split() if n else []


def is_filler(token: str) -> bool:
    return token in FILLER_WORDS or bool(_FILLER_RE.match(token))


def count_fillers(tokens: list[str]) -> int:
    return sum(1 for t in tokens if is_filler(t))


def count_restarts(tokens: list[str]) -> int:
    """Back-to-back repeats of a 1 to 3 word run, plus the take's first 1-3 words reappearing
    (not adjacent) within the first 40% of the take."""
    n = len(tokens)
    count = 0
    i = 0
    while i < n:
        hit = 0
        for k in (3, 2, 1):
            if i + 2 * k <= n and tokens[i : i + k] == tokens[i + k : i + 2 * k]:
                hit = k
                break
        if hit:
            count += 1
            i += hit
        else:
            i += 1
    if count:  # a back-to-back repeat is already that restart; do not count it twice
        return count
    limit = 0.4 * n
    for k in (3, 2, 1):
        if n < 2 * k:
            continue
        head = tokens[:k]
        found = False
        for j in range(k + 1, n - k + 1):
            if j >= limit:
                break
            if tokens[j : j + k] == head:
                found = True
                break
        if found:
            count += 1
            break
    return count


@dataclass
class Stream:
    """Normalised word stream of one clip. Each token remembers its source Whisper word."""

    tokens: list[str]
    orig: list[int]  # index into the clip's word list
    words: list[dict]
    markers: list["Marker"] = field(default_factory=list)

    def is_marker(self, k: int) -> bool:
        return k in self.marker_tokens

    @property
    def marker_tokens(self) -> set[int]:
        cached = self.__dict__.get("_mt")
        if cached is None:
            cached = {k for m in self.markers for k in range(m.i, m.j + 1)}
            self.__dict__["_mt"] = cached
        return cached

    def runs(self) -> list[tuple[int, int]]:
        """Maximal token ranges (inclusive) without marker tokens: take spans never cross or include markers."""
        out: list[tuple[int, int]] = []
        a: int | None = None
        mt = self.marker_tokens
        for k in range(len(self.tokens)):
            if k in mt:
                if a is not None:
                    out.append((a, k - 1))
                    a = None
            elif a is None:
                a = k
        if a is not None:
            out.append((a, len(self.tokens) - 1))
        return out

    def start(self, i: int) -> float:
        return float(self.words[self.orig[i]]["s"])

    def end(self, j: int) -> float:
        return float(self.words[self.orig[j]]["e"])

    def text(self, i: int, j: int) -> str:
        a, b = self.orig[i], self.orig[j]
        return " ".join(str(w["w"]).strip() for w in self.words[a : b + 1]).strip()


def build_stream(words: list[dict], script_lines: list[str] | None = None) -> Stream:
    """Normalised stream plus spoken markers. A phrase marker that also occurs in a script line is
    treated as script text, not as a marker."""
    tokens: list[str] = []
    orig: list[int] = []
    for idx, w in enumerate(words):
        for t in tokens_of(str(w.get("w", ""))):
            tokens.append(t)
            orig.append(idx)
    stream = Stream(tokens, orig, words)
    protected: set[str] = set()
    if script_lines:
        joined = " ".join(" " + " ".join(tokens_of(l)) + " " for l in script_lines)
        for kind, phrase in (("fluff", "стоп отново"), ("keep", "пазим"), ("bad", "не става")):
            if f" {phrase} " in joined:
                protected.add(kind)
    stream.markers = detect_markers(stream, protected)
    return stream


# ---------------------------------------------------------------- spoken markers
MARKER_WINDOW_S = 3.0  # "пазим" / "не става" / "стоп отново" refer to a take that ended at most this long before
MARKER_MAX_GAP_TOKENS = 3  # ... with at most this many other spoken words in between
FLUFF_FACTOR = 0.5  # "стоп отново": the take before it
BAD_FACTOR = 0.3  # "не става"
KEEP_BONUS = 0.15  # "пазим"
SCENE_BONUS = 0.05  # clip slate scene equals the line's scene

_UNITS = {
    "едно": 1, "един": 1, "една": 1, "първа": 1, "две": 2, "два": 2, "втора": 2, "три": 3, "трета": 3,
    "четири": 4, "четвърта": 4, "пет": 5, "пета": 5, "шест": 6, "шеста": 6, "седем": 7, "седма": 7,
    "осем": 8, "осма": 8, "девет": 9, "девета": 9,
}
_TEENS = {
    "десет": 10, "десета": 10, "единадесет": 11, "единайсет": 11, "дванадесет": 12, "дванайсет": 12,
    "тринадесет": 13, "тринайсет": 13, "четиринадесет": 14, "четиринайсет": 14, "петнадесет": 15, "петнайсет": 15,
    "шестнадесет": 16, "шестнайсет": 16, "седемнадесет": 17, "седемнайсет": 17, "осемнадесет": 18,
    "осемнайсет": 18, "деветнадесет": 19, "деветнайсет": 19,
}
_TENS = {"двадесет": 20, "двайсет": 20, "тридесет": 30, "трийсет": 30}
_NUMBER_WORDS = {**_UNITS, **_TEENS, **_TENS}
_FUZZY_KEYS = [k for k in _NUMBER_WORDS if len(k) >= 5]
_DIGITS = re.compile(r"^\d{1,2}$")
MAX_SLATE_NUMBER = 30


@dataclass
class Marker:
    kind: str  # 'slate' | 'fluff' | 'keep' | 'bad'
    i: int  # first token index (inclusive)
    j: int  # last token index (inclusive)
    start_s: float
    end_s: float
    scene: int | None = None  # slate only
    take: int | None = None  # slate only


def _word_value(tok: str) -> int | None:
    if tok in _NUMBER_WORDS:
        return _NUMBER_WORDS[tok]
    if len(tok) >= 5:
        best, score = None, 0.0
        for k in _FUZZY_KEYS:
            r = fuzz.ratio(tok, k)
            if r > score:
                best, score = k, r
        if best is not None and score >= 85:
            return _NUMBER_WORDS[best]
    return None


def parse_number(toks: list[str], k: int) -> tuple[int, int] | None:
    """Number 1..30 starting at token k (digits or Bulgarian words, also 'двайсет и пет').
    Returns (value, index after the number)."""
    if k >= len(toks):
        return None
    t = toks[k]
    if _DIGITS.match(t):
        v = int(t)
        return (v, k + 1) if 1 <= v <= MAX_SLATE_NUMBER else None
    v = _word_value(t)
    if v is None:
        return None
    if v in (20, 30):
        if k + 2 < len(toks) and toks[k + 1] == "и":
            u = _UNITS.get(toks[k + 2]) or _word_value(toks[k + 2])
            if u is not None and 1 <= u <= 9 and v + u <= MAX_SLATE_NUMBER:
                return v + u, k + 3
        if k + 1 < len(toks) and v == 20:
            u = _UNITS.get(toks[k + 1])  # "двайсет пет" without "и"
            if u is not None and 1 <= u <= 9:
                return v + u, k + 2
    return v, k + 1


def _is_scene_word(t: str) -> bool:
    return t == "сцена" or (len(t) >= 5 and fuzz.ratio(t, "сцена") >= 80)


def _is_take_word(t: str) -> bool:
    return t.startswith("дубъл") or t.startswith("дубл") or t.startswith("дубьл") or (
        len(t) >= 4 and fuzz.ratio(t, "дубъл") >= 75
    )


def _like(t: str, word: str, floor: int = 80) -> bool:
    return t == word or (len(t) >= 4 and fuzz.ratio(t, word) >= floor)


def detect_markers(stream: Stream, protected: set[str] | None = None) -> list[Marker]:
    protected = protected or set()
    toks = stream.tokens
    n = len(toks)
    out: list[Marker] = []
    k = 0
    while k < n:
        t = toks[k]
        nxt = toks[k + 1] if k + 1 < n else ""
        found: tuple[str, int, int | None, int | None] | None = None  # kind, last token, scene, take
        if _is_scene_word(t):
            num = parse_number(toks, k + 1)
            if num:
                scene, e = num
                take = None
                last = e - 1
                if e < n and _is_take_word(toks[e]):
                    last = e
                    num2 = parse_number(toks, e + 1)
                    if num2:
                        take, last = num2[0], num2[1] - 1
                found = ("slate", last, scene, take)
        elif _is_take_word(t):  # slate without a scene: "дубъл две"
            num = parse_number(toks, k + 1)
            if num:
                found = ("slate", num[1] - 1, None, num[0])
        if found is None and t == "стоп" and _like(nxt, "отново") and "fluff" not in protected:
            found = ("fluff", k + 1, None, None)
        if found is None and _like(t, "пазим", 85) and "keep" not in protected:
            found = ("keep", k, None, None)
        if found is None and t == "не" and _like(nxt, "става") and "bad" not in protected:
            found = ("bad", k + 1, None, None)
        if found:
            kind, last, scene, take = found
            out.append(Marker(kind, k, last, stream.start(k), stream.end(last), scene, take))
            k = last + 1
        else:
            k += 1
    return out


@dataclass
class Span:
    i: int  # first token index (inclusive)
    j: int  # last token index (inclusive)
    similarity: float


def find_spans(line_tokens: list[str], stream: Stream, threshold: float = THRESHOLD) -> list[Span]:
    n = len(line_tokens)
    if n == 0 or not stream.tokens:
        return []
    line_norm = " ".join(line_tokens)
    lo = max(1, math.ceil(MIN_LEN_FACTOR * n))
    hi = max(lo, math.floor(MAX_LEN_FACTOR * n))
    toks = stream.tokens
    best: list[Span] = []
    starts = []
    for a, b in stream.runs():  # spans never cross or include marker words
        starts.extend((i, b + 1) for i in range(a, b + 1))
    for i, total in starts:
        top: Span | None = None
        for length in range(lo, hi + 1):
            if i + length > total:
                break
            sim = fuzz.ratio(" ".join(toks[i : i + length]), line_norm) / 100.0
            # tie: prefer the length closest to the script line
            if top is None or sim > top.similarity + 1e-9 or (
                abs(sim - top.similarity) <= 1e-9 and abs(length - n) < abs((top.j - top.i + 1) - n)
            ):
                top = Span(i, i + length - 1, sim)
        if top is not None and top.similarity >= threshold:
            best.append(top)
    # merge overlapping spans, keep the best (greedy by similarity, earlier first on ties)
    best.sort(key=lambda s: (-s.similarity, s.i))
    chosen: list[Span] = []
    for s in best:
        if all(s.j < c.i or s.i > c.j for c in chosen):
            chosen.append(s)
    chosen.sort(key=lambda s: s.i)
    return chosen


@dataclass
class Candidate:
    clip_id: int
    order: tuple  # recording order key: (clip sort_order, start_s)
    start_s: float
    end_s: float
    text: str
    similarity: float
    fillers: int
    restarts: int
    words_per_sec: float | None
    score: float = 0.0
    marks: tuple = ()  # marker adjustments applied: subset of fluff, bad, keep, scene



def pace_ok(wps: float | None) -> bool:
    return wps is not None and 2.0 <= wps <= 3.8


def score_formula(similarity: float, fillers: int, restarts: int, recency: float, wps: float | None) -> float:
    pace = 1.0 if pace_ok(wps) else 0.5
    return (
        0.60 * similarity
        + 0.15 * (1 - min(fillers, 4) / 4)
        + 0.10 * (1 - min(restarts, 3) / 3)
        + 0.10 * recency
        + 0.05 * pace
    )


def marks_for_span(stream: Stream, span: Span, line_scene: int | None = None) -> tuple:
    """Spoken-marker adjustments that apply to a take span (see docs/ARCHITECTURE.md, "Spoken markers")."""
    marks: list[str] = []
    end_s = stream.end(span.j)
    mt = stream.marker_tokens
    slate_scene: int | None = None
    for m in stream.markers:
        if m.kind == "slate":
            if m.j < span.i and m.scene is not None:
                slate_scene = m.scene  # the latest slate before the take wins
            continue
        if m.i <= span.j:
            continue
        gap_tokens = sum(1 for k in range(span.j + 1, m.i) if k not in mt)
        gap_s = m.start_s - end_s
        if gap_tokens > MARKER_MAX_GAP_TOKENS or gap_s > MARKER_WINDOW_S:
            continue
        marks.append(m.kind)
    if line_scene is not None and slate_scene == line_scene:
        marks.append("scene")
    return tuple(sorted(set(marks)))


def apply_marks(score: float, marks: tuple) -> float:
    """Marker adjustments after the base score: multipliers first, then bonuses, clamped to 0..1."""
    if "fluff" in marks:
        score *= FLUFF_FACTOR
    if "bad" in marks:
        score *= BAD_FACTOR
    if "keep" in marks:
        score += KEEP_BONUS
    if "scene" in marks:
        score += SCENE_BONUS
    return max(0.0, min(1.0, score))


def candidates_for_line(line: str, clip_id: int, order_key: int, stream: Stream, line_scene: int | None = None) -> list[Candidate]:
    line_tokens = tokens_of(line)
    line_fillers = count_fillers(line_tokens)
    out: list[Candidate] = []
    for span in find_spans(line_tokens, stream):
        toks = stream.tokens[span.i : span.j + 1]
        start = stream.start(span.i)
        end = stream.end(span.j)
        dur = end - start
        wps = round(min(len(toks) / dur, 999.99), 2) if dur > 0 else None
        out.append(
            Candidate(
                clip_id=clip_id,
                order=(order_key, start),
                start_s=round(start, 3),
                end_s=round(end, 3),
                text=stream.text(span.i, span.j),
                similarity=round(span.similarity, 4),
                fillers=max(0, count_fillers(toks) - line_fillers),
                restarts=count_restarts(toks),
                words_per_sec=wps,
                marks=marks_for_span(stream, span, line_scene),
            )
        )
    return out


def rank_candidates(cands: list[Candidate], keep: int = KEEP_PER_LINE) -> list[Candidate]:
    """Score all candidates of one line, return the top `keep` sorted best first."""
    if not cands:
        return []
    ordered = sorted(cands, key=lambda c: c.order)
    m = len(ordered)
    for idx, c in enumerate(ordered):
        recency = idx / (m - 1) if m > 1 else 1.0
        base = score_formula(c.similarity, c.fillers, c.restarts, recency, c.words_per_sec)
        c.score = round(apply_marks(base, c.marks), 4)
    best = sorted(cands, key=lambda c: (-c.score, -c.similarity, tuple(-x for x in c.order)))
    return best[:keep]


def takes_for_line(
    line_idx: int, line: str, clips: list[tuple[int, int, Stream]], line_scene: int | None = None
) -> list[dict]:
    """clips: (clip_id, sort_order, stream). Returns edit_takes rows (without job_id).
    The marker note (fluff/bad/keep/scene) has no column in edit_takes, so it only shapes score and rank."""
    cands: list[Candidate] = []
    for clip_id, order_key, stream in clips:
        cands.extend(candidates_for_line(line, clip_id, order_key, stream, line_scene))
    rows = []
    for rank, c in enumerate(rank_candidates(cands), start=1):
        rows.append(
            {
                "line_idx": line_idx,
                "clip_id": c.clip_id,
                "start_s": c.start_s,
                "end_s": c.end_s,
                "text": c.text,
                "similarity": c.similarity,
                "fillers": c.fillers,
                "restarts": c.restarts,
                "words_per_sec": c.words_per_sec,
                "score": c.score,
                "rank": rank,
                "chosen": rank == 1,
            }
        )
    return rows
