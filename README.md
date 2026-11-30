# SubtitleTool

Local subtitle editor: auto-transcribe a video with faster-whisper, edit the subtitles,
and export an MP4 with them burned in (ffmpeg + ASS).

## Setup (Windows)

1. **ffmpeg** (must be on PATH):
   ```powershell
   winget install --id Gyan.FFmpeg -e
   ```
   Open a new terminal afterwards and check with `ffmpeg -version`.

2. **Python venv** (Python 3.10+; 3.11 recommended):
   ```powershell
   py -3.11 -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   ```
   The `nvidia-*` packages provide the CUDA libraries faster-whisper needs on an NVIDIA GPU;
   no separate CUDA Toolkit install is required (just a recent NVIDIA driver).

## Usage: editor

```powershell
.\.venv\Scripts\Activate.ps1
python app.py
```

Opens http://127.0.0.1:8765. Paste a video path (or pick one / upload; uploads go to `videos\`),
click **Transcribe**, then edit. Every change is autosaved to `<video>.subtitles.json`
next to the video, and reopening the video loads it.

Per segment: `−`/`+` nudge start/end by 0.1 s, type a time (`1:02.35` or `62.35`) + Enter,
**Now** sets it to the playhead. Segments never overlap: edits are clamped and a warning shows.
**Split** cuts at the text cursor (at that word's timestamp), **Merge next** joins with the
following segment.

**Styles** (header): Classic / TikTok-Reels / Boxed switch with one click and the preview
updates live. **Export MP4** renders `<name>_subtitled.mp4` next to the video (H.264,
`veryfast`, CRF 20, original resolution and audio); tick **.srt** to also save subtitles.

| Shortcut | Action |
|---|---|
| Space | play / pause (outside text fields) |
| Enter | finish editing a line |
| Ctrl+Enter | split at the text cursor |
| Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) | undo / redo |

## Usage: CLI

```powershell
python cli.py transcribe C:\path\to\video.mp4          # writes video.subtitles.json
python cli.py export C:\path\to\video.mp4 --srt        # writes video_subtitled.mp4 (+ .srt)
```

The first run downloads the Whisper model (~1.6 GB for large-v3-turbo).

## Settings

`settings.json`:

| key | default | notes |
|---|---|---|
| `model` | `large-v3-turbo` | `small` / `medium` for speed, `large-v3` for max accuracy |
| `device` | `auto` | `cuda` or `cpu` to force |
| `compute_type` | `auto` | float16 on GPU, int8 on CPU |
| `language` | `null` | auto-detect, or `"en"` / `"tr"` |
| `max_chars` | `42` | max characters per subtitle |
| `pause_split` | `0.6` | silence (s) that starts a new subtitle |

## Style presets

`presets.json` is shared by the browser preview and the ASS export, so editing a value there
changes both. Sizes are % of video height (`margin_h` is % of width). Useful knobs:

- `highlight`: a color (e.g. `"#FFE600"`) or `null`.
- `highlight_mode`: `"karaoke"` (words light up as spoken and stay lit, via ASS `\k` tags) or
  `"word"` (only the word being spoken is lit).
- `uppercase`, `font`, `size`, `outline`, `box`, `box_opacity`, `position` (`bottom`/`center`/`top`),
  `margin_v`.
- If you change `font`, also set `line_em` (Arial 1.117, Arial Black 1.41, Impact 1.22,
  Segoe UI 1.33) so the preview size matches the export.

Restart `app.py` after editing presets.
