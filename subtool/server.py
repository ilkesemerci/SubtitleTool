"""FastAPI backend: serves the editor page, videos, project JSON and background jobs."""
import shutil
import subprocess
import sys
import threading
import uuid
from pathlib import Path

from fastapi import Body, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from .config import ROOT, load_presets, load_settings
from .project import load_project, new_project, save_project

VIDEO_EXT = {".mp4", ".mov", ".m4v", ".mkv", ".webm"}
VIDEOS_DIR = ROOT / "videos"   # where uploads go; you can also open videos from anywhere by path
STATIC = ROOT / "static"

app = FastAPI()
jobs: dict[str, dict] = {}
gpu_lock = threading.Lock()  # one transcription/render at a time


@app.middleware("http")
async def no_cache(request: Request, call_next):
    # Local dev tool: always serve the latest JS/CSS after an update.
    resp = await call_next(request)
    if not request.url.path.startswith("/api/video"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


def video_file(path: str) -> Path:
    p = Path(path.strip().strip('"')).expanduser().resolve()
    if p.suffix.lower() not in VIDEO_EXT or not p.is_file():
        raise HTTPException(404, f"Video not found: {p}")
    return p


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/static/{name}")
def static(name: str):
    f = (STATIC / name).resolve()
    if f.parent != STATIC or not f.is_file():
        raise HTTPException(404)
    return FileResponse(f)


@app.get("/api/presets")
def presets():
    return load_presets()


@app.get("/api/videos")
def list_videos():
    VIDEOS_DIR.mkdir(exist_ok=True)
    return [str(p) for p in sorted(VIDEOS_DIR.iterdir())
            if p.suffix.lower() in VIDEO_EXT and not p.stem.endswith("_subtitled")]


@app.post("/api/upload")
def upload(file: UploadFile = File(...)):
    VIDEOS_DIR.mkdir(exist_ok=True)
    name = Path(file.filename or "video.mp4").name
    if Path(name).suffix.lower() not in VIDEO_EXT:
        raise HTTPException(400, "Unsupported file type")
    dest = VIDEOS_DIR / name
    i = 1
    while dest.exists():  # never overwrite an existing video
        dest = VIDEOS_DIR / f"{Path(name).stem}_{i}{Path(name).suffix}"
        i += 1
    with dest.open("wb") as f:
        shutil.copyfileobj(file.file, f)
    return {"path": str(dest)}


@app.post("/api/open")
def open_video(path: str = Body(..., embed=True)):
    p = video_file(path)
    return {"video": str(p), "project": load_project(p)}


@app.get("/api/video")
def serve_video(path: str):
    return FileResponse(video_file(path))  # supports Range requests, so seeking works


@app.put("/api/project")
def put_project(project: dict = Body(...)):
    if not isinstance(project.get("segments"), list):
        raise HTTPException(400, "Invalid project")
    project["video"] = str(video_file(project.get("video", "")))
    save_project(project)
    return {"ok": True}


def start_job(work) -> str:
    """Run work(job) in a thread. work updates job['progress'] / job['stage']."""
    job_id = uuid.uuid4().hex[:8]
    job = jobs[job_id] = {"status": "running", "stage": "Waiting…", "progress": 0.0,
                          "result": None, "error": None}

    def run():
        try:
            with gpu_lock:
                job["result"] = work(job)
            job["status"] = "done"
        except Exception as e:  # report any failure to the UI
            job.update(status="error", error=str(e))

    threading.Thread(target=run, daemon=True).start()
    return job_id


@app.post("/api/transcribe")
def transcribe_video(path: str = Body(...), language: str | None = Body(None)):
    p = video_file(path)
    settings = load_settings()
    if language:
        settings["language"] = language

    def work(job):
        from .transcribe import transcribe
        job["stage"] = "Loading model…"

        def progress(x):
            job.update(stage="Transcribing…", progress=x)

        segments, lang = transcribe(p, progress, settings)
        old = load_project(p)
        project = new_project(p, segments, old["style"] if old else "classic", lang)
        save_project(project)
        return project

    return {"job": start_job(work)}


@app.post("/api/export")
def export_video(path: str = Body(...), srt: bool = Body(False)):
    p = video_file(path)
    project = load_project(p)  # the autosaved file is the source of truth
    if not project:
        raise HTTPException(400, "Nothing to export yet: transcribe first")

    def work(job):
        from .render import export
        job["stage"] = "Rendering…"
        out = export(project, lambda x: job.update(progress=x), srt=srt)
        return {"output": str(out)}

    return {"job": start_job(work)}


@app.post("/api/reveal")
def reveal(path: str = Body(..., embed=True)):
    """Open Explorer with the file selected."""
    p = video_file(path)
    if sys.platform == "win32":
        subprocess.Popen(f'explorer /select,"{p}"')
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(p.parent)])
    return {"ok": True}


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404)
    return jobs[job_id]
