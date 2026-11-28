"""faster-whisper wrapper. Segments are plain dicts so the pipeline and tests do not depend on the library."""
from __future__ import annotations

import os
from typing import Protocol

DEFAULT_MODEL = "large-v3-turbo"


class Transcriber(Protocol):
    def transcribe(self, wav_path: str, language: str | None) -> list[dict]:
        """Returns [{"start","end","text","words":[{"w","s","e","p"}]}]."""


class FasterWhisperTranscriber:
    def __init__(self, model_name: str | None = None):
        self.model_name = model_name or os.environ.get("WHISPER_MODEL") or DEFAULT_MODEL
        self._model = None

    def _load(self):
        if self._model is None:
            from faster_whisper import WhisperModel

            self._model = WhisperModel(self.model_name, device="cpu", compute_type="int8")
        return self._model

    def transcribe(self, wav_path: str, language: str | None) -> list[dict]:
        model = self._load()
        segments, _info = model.transcribe(
            wav_path,
            language=language or None,
            word_timestamps=True,
            vad_filter=True,
            beam_size=5,
        )
        out: list[dict] = []
        for seg in segments:
            text = (seg.text or "").strip()
            if not text:
                continue
            words = [
                {
                    "w": w.word.strip(),
                    "s": round(float(w.start), 3),
                    "e": round(float(w.end), 3),
                    "p": round(float(w.probability), 3),
                }
                for w in (seg.words or [])
                if w.word and w.word.strip()
            ]
            out.append({"start": round(float(seg.start), 3), "end": round(float(seg.end), 3), "text": text, "words": words})
        return out
