"""Split a script into spoken lines (see docs/ARCHITECTURE.md, "Script splitting")."""
from __future__ import annotations

import re

MAX_WORDS = 25

# Bulgarian abbreviations that end with a dot but do not end a sentence (lowercase, with the dot).
ABBREVIATIONS = {
    "т.е.", "т.н.", "т.к.", "т.нар.", "т.а.", "и т.н.", "др.", "пр.", "напр.", "вж.", "срв.", "бел.", "стр.",
    "св.", "г.", "гр.", "с.", "ул.", "бул.", "пл.", "кв.", "бл.", "вх.", "ет.", "ап.", "лв.", "ст.", "млн.", "млрд.",
    "хил.", "проф.", "доц.", "акад.", "инж.", "арх.", "ген.", "г-н.", "г-жа.", "тел.", "вкл.", "изкл.", "общ.",
    "обл.", "ок.", "см.", "мм.", "кг.", "км.", "мин.", "сек.", "ч.", "сл.", "ср.", "евр.", "щ.д.", "сащ.",
}
_END = re.compile(r"[.!?…]+[\"'”’»)\]]*$")
_DOTTED = re.compile(r"^(?:[^\W\d_]{1,3}\.){2,}$", re.UNICODE)  # т.е.  т.н.  и т.к.


def _is_sentence_end(token: str, next_token: str | None) -> bool:
    if not _END.search(token):
        return False
    core = re.sub(r"[\"'”’»)\]]+$", "", token)
    if core.endswith("?") or core.endswith("!") or core.endswith("…") or core.endswith("..."):
        return True
    low = core.lower().lstrip("\"'“‘«([")
    if low in ABBREVIATIONS or _DOTTED.match(low):
        return False
    # a short dotted token (3 letters at most) followed by a lowercase word is most likely an abbreviation
    if next_token is not None and len(low) <= 4:
        first = next_token.lstrip("\"'“‘«([")[:1]
        if first and first.islower():
            return False
    return True


def _split_sentences(paragraph: str) -> list[str]:
    tokens = paragraph.split()
    out: list[str] = []
    cur: list[str] = []
    for i, tok in enumerate(tokens):
        cur.append(tok)
        nxt = tokens[i + 1] if i + 1 < len(tokens) else None
        if _is_sentence_end(tok, nxt):
            out.append(" ".join(cur))
            cur = []
    if cur:
        out.append(" ".join(cur))
    return out


def _split_long(line: str) -> list[str]:
    words = line.split()
    if len(words) <= MAX_WORDS:
        return [line]
    # comma positions, as the number of words before the split
    cuts = [i + 1 for i, w in enumerate(words[:-1]) if w.endswith(",")]
    if not cuts:
        return [line]
    mid = len(words) / 2
    cut = min(cuts, key=lambda c: abs(c - mid))
    left = " ".join(words[:cut]).rstrip(" ,")
    right = " ".join(words[cut:])
    return _split_long(left) + _split_long(right)


def split_script(text: str | None) -> list[str]:
    """Blank lines and line breaks start a new line; sentence ends split further; long lines split at a comma."""
    if not text or not text.strip():
        return []
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines: list[str] = []
    for raw in text.split("\n"):
        raw = raw.strip()
        if not raw:
            continue
        for sentence in _split_sentences(raw):
            for piece in _split_long(sentence.strip()):
                piece = piece.strip()
                if piece:
                    lines.append(piece)
    return lines
