"""Take finding and scoring (pure functions). Formulas are the contract in docs/ARCHITECTURE.md."""
from __future__ import annotations

import math
import re
from dataclasses import dataclass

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

    def start(self, i: int) -> float:
        return float(self.words[self.orig[i]]["s"])

    def end(self, j: int) -> float:
        return float(self.words[self.orig[j]]["e"])

    def text(self, i: int, j: int) -> str:
        a, b = self.orig[i], self.orig[j]
        return " ".join(str(w["w"]).strip() for w in self.words[a : b + 1]).strip()


def build_stream(words: list[dict]) -> Stream:
    tokens: list[str] = []
    orig: list[int] = []
    for idx, w in enumerate(words):
        for t in tokens_of(str(w.get("w", ""))):
            tokens.append(t)
            orig.append(idx)
    return Stream(tokens, orig, words)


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
    total = len(toks)
    best: list[Span] = []
    for i in range(total):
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


def candidates_for_line(line: str, clip_id: int, order_key: int, stream: Stream) -> list[Candidate]:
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
        c.score = round(score_formula(c.similarity, c.fillers, c.restarts, recency, c.words_per_sec), 4)
    best = sorted(cands, key=lambda c: (-c.score, -c.similarity, tuple(-x for x in c.order)))
    return best[:keep]


def takes_for_line(line_idx: int, line: str, clips: list[tuple[int, int, Stream]]) -> list[dict]:
    """clips: (clip_id, sort_order, stream). Returns edit_takes rows (without job_id)."""
    cands: list[Candidate] = []
    for clip_id, order_key, stream in clips:
        cands.extend(candidates_for_line(line, clip_id, order_key, stream))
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
