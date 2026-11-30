"""Project JSON: one file per video, saved next to it as <video>.subtitles.json."""
import json
from pathlib import Path


def project_path(video: str | Path) -> Path:
    v = Path(video)
    return v.with_name(v.stem + ".subtitles.json")


def load_project(video: str | Path) -> dict | None:
    p = project_path(video)
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def save_project(project: dict) -> Path:
    p = project_path(project["video"])
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(project, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(p)  # atomic-ish: never leave a half-written project
    return p


def new_project(video: str | Path, segments: list, style: str = "classic",
                language: str | None = None) -> dict:
    return {"video": str(Path(video).resolve()), "style": style, "language": language,
            "segments": segments}
