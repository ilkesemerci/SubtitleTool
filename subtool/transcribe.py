"""Transcription with faster-whisper, then regrouping words into short subtitle segments."""
import os
import sys
from pathlib import Path
from typing import Callable

from .config import load_settings


def _add_cuda_dlls():
    """On Windows, ctranslate2 needs cuBLAS/cuDNN DLLs; the nvidia-* pip wheels ship them."""
    if sys.platform != "win32":
        return
    try:
        import nvidia
    except ImportError:
        return
    for base in nvidia.__path__:
        for sub in ("cublas", "cudnn", "cuda_nvrtc"):
            d = Path(base) / sub / "bin"
            if d.is_dir():
                os.add_dll_directory(str(d))
                os.environ["PATH"] = str(d) + os.pathsep + os.environ["PATH"]


_model_cache = {}


def get_model(settings: dict):
    _add_cuda_dlls()
    from faster_whisper import WhisperModel

    device = settings["device"]
    if device == "auto":
        import ctranslate2
        device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
    compute = settings["compute_type"]
    if compute == "auto":
        compute = "float16" if device == "cuda" else "int8"
    key = (settings["model"], device, compute)
    if key not in _model_cache:
        print(f"Loading model {key[0]} on {device} ({compute})...", flush=True)
        _model_cache[key] = WhisperModel(key[0], device=device, compute_type=compute)
    return _model_cache[key]


def _text(ws):
    return " ".join(w["w"] for w in ws)


def _split_long(ws: list[dict], max_chars: int) -> list[list[dict]]:
    """Recursively bisect a phrase that is too long. The cut point balances the two
    halves' lengths, with a bonus for cutting after a comma or at a small pause, so we
    get "Hello everyone, / and welcome back" instead of a one-word orphan."""
    if len(_text(ws)) <= max_chars or len(ws) < 2:
        return [ws]
    best, best_cost = 1, float("inf")
    for i in range(1, len(ws)):
        cost = abs(len(_text(ws[:i])) - len(_text(ws[i:])))
        if ws[i - 1]["w"][-1] in ",;:":
            cost -= 12
        cost -= min(ws[i]["start"] - ws[i - 1]["end"], 0.5) * 20
        if cost < best_cost:
            best, best_cost = i, cost
    return _split_long(ws[:best], max_chars) + _split_long(ws[best:], max_chars)


def group_words(words: list[dict], max_chars: int = 42, pause: float = 0.6) -> list[dict]:
    """Two passes: (1) cut into phrases at long pauses and sentence ends,
    (2) split any phrase longer than max_chars into balanced pieces."""
    phrases, cur = [], []
    for w in words:
        if cur and (w["start"] - cur[-1]["end"] >= pause or cur[-1]["w"][-1] in ".?!…"):
            phrases.append(cur)
            cur = []
        cur.append(w)
    if cur:
        phrases.append(cur)

    segments = []
    for ph in phrases:
        for ws in _split_long(ph, max_chars):
            segments.append({"id": len(segments) + 1, "start": ws[0]["start"],
                             "end": ws[-1]["end"], "text": _text(ws), "words": ws})
    return segments


def transcribe(video: str | Path, on_progress: Callable[[float], None] | None = None,
               settings: dict | None = None) -> tuple[list[dict], str]:
    """Return (subtitle segments, detected language). on_progress gets 0..1."""
    settings = settings or load_settings()
    model = get_model(settings)
    segs, info = model.transcribe(
        str(video), language=settings["language"], word_timestamps=True,
        vad_filter=True, beam_size=5,
    )
    print(f"Language: {info.language} ({info.language_probability:.2f}), "
          f"duration {info.duration:.1f}s", flush=True)
    words = []
    for s in segs:  # generator: transcription happens while we iterate
        for w in s.words or []:
            text = w.word.strip()
            if text:
                words.append({"w": text, "start": round(w.start, 3), "end": round(w.end, 3)})
        if on_progress and info.duration:
            on_progress(min(s.end / info.duration, 1.0))
    if on_progress:
        on_progress(1.0)

    # Whisper can occasionally emit tiny overlaps; make word times monotonic.
    for a, b in zip(words, words[1:]):
        if b["start"] < a["end"]:
            b["start"] = a["end"]
        b["end"] = max(b["end"], b["start"])
    return group_words(words, settings["max_chars"], settings["pause_split"]), info.language
