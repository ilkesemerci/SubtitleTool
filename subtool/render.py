"""Burn subtitles into the video with ffmpeg + libass."""
import json
import subprocess
from pathlib import Path
from typing import Callable

from .ass import build_ass, build_srt
from .config import load_presets

COPY_AUDIO_EXT = {".mp4", ".mov", ".m4v"}  # containers whose audio can be stream-copied into MP4


def probe(video: str | Path) -> dict:
    """Return displayed width/height (rotation applied) and duration."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams",
         "-show_format", "-of", "json", str(video)],
        capture_output=True, text=True, check=True,
    ).stdout
    data = json.loads(out)
    s = data["streams"][0]
    w, h = int(s["width"]), int(s["height"])
    rot = int(s.get("tags", {}).get("rotate", 0))
    for sd in s.get("side_data_list", []):
        rot = int(sd.get("rotation", rot))
    if abs(rot) % 180 == 90:  # phone videos often store landscape pixels + a rotate flag
        w, h = h, w
    return {"width": w, "height": h, "duration": float(data["format"].get("duration", 0))}


def output_path(video: str | Path) -> Path:
    v = Path(video)
    return v.with_name(v.stem + "_subtitled.mp4")


def export(project: dict, on_progress: Callable[[float], None] | None = None,
           srt: bool = False) -> Path:
    video = Path(project["video"])
    info = probe(video)
    preset = load_presets()[project.get("style", "classic")]

    ass_file = video.with_name(video.stem + ".ass")
    ass_file.write_text(build_ass(project, preset, info["width"], info["height"]),
                        encoding="utf-8-sig")
    if srt:
        video.with_name(video.stem + ".srt").write_text(build_srt(project), encoding="utf-8")

    out = output_path(video)
    audio = ["-c:a", "copy"] if video.suffix.lower() in COPY_AUDIO_EXT else ["-c:a", "aac", "-b:a", "192k"]
    # Run ffmpeg from the .ass folder and pass a bare filename: escaping Windows
    # paths ("C:\...") inside a filtergraph is painful and error-prone.
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(video),
           "-vf", f"ass='{ass_file.name}'", "-map", "0:v:0", "-map", "0:a?",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
           *audio, "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", str(out)]
    proc = subprocess.Popen(cmd, cwd=ass_file.parent, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True)
    for line in proc.stdout:  # -progress emits key=value lines
        if line.startswith("out_time_us=") and on_progress and info["duration"]:
            us = line.split("=", 1)[1].strip()
            if us.isdigit():
                on_progress(min(int(us) / 1e6 / info["duration"], 1.0))
    err = proc.stderr.read()
    if proc.wait() != 0:
        raise RuntimeError(f"ffmpeg failed:\n{err}")
    if on_progress:
        on_progress(1.0)
    return out
