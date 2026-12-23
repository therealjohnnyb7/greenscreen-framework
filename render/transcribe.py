"""Word timings with faster-whisper (GPU when its CUDA 12 libraries load, else CPU int8)."""
import os
import subprocess

import numpy as np

from media import FFMPEG
from settings import device

MODEL = os.environ.get("GS_WHISPER_MODEL", "medium")
_model = None


def _load():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel
        try:
            if not device().startswith("cuda"):
                raise RuntimeError("no CUDA device")
            _model = WhisperModel(MODEL, device="cuda", compute_type="float16")
            _model.transcribe(np.zeros(16000, np.float32))  # fails here when libcublas.so.12 is missing
        except Exception:
            _model = WhisperModel(MODEL, device="cpu", compute_type="int8", cpu_threads=min(8, os.cpu_count() or 4))
    return _model


def words(path, language=None):
    """[{w, s, e}] for the clip's speech; [] when there is no audio."""
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True).stdout
    if len(raw) < 16000 * 4 * 0.3:
        return [], None
    segs, info = _load().transcribe(np.frombuffer(raw, np.float32), word_timestamps=True, language=language, vad_filter=False)
    out = [{"w": w.word.strip(), "s": round(w.start, 2), "e": round(w.end, 2)} for seg in segs for w in (seg.words or []) if w.word.strip()]
    return out, getattr(info, "language", None)
