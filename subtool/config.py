"""Settings (settings.json) and style presets (presets.json), both at the repo root."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

DEFAULT_SETTINGS = {
    "model": "large-v3-turbo",  # tiny/base/small/medium/large-v3/large-v3-turbo
    "device": "auto",           # auto | cuda | cpu
    "compute_type": "auto",     # auto -> float16 on GPU, int8 on CPU
    "language": None,           # None = auto-detect, or "en" / "tr"
    "max_chars": 42,            # max characters per subtitle segment
    "pause_split": 0.6,         # silence (s) between words that starts a new segment
}


def load_settings() -> dict:
    path = ROOT / "settings.json"
    user = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    return {**DEFAULT_SETTINGS, **user}


def load_presets() -> dict:
    data = json.loads((ROOT / "presets.json").read_text(encoding="utf-8"))
    return {k: v for k, v in data.items() if not k.startswith("_")}
