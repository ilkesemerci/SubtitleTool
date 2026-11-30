# SubtitleTool

**Auto-subtitles for your short videos: transcribed locally, edited in your browser, burned into the MP4.**

A small, free, offline alternative to online caption editors. Drop in a video, get word-accurate
subtitles from Whisper on your own GPU, fix them in a simple editor, pick a style (including
TikTok/Reels-style word highlighting) and export a ready-to-post MP4. No cloud, no account,
no watermark.

<!-- DEMO: add a screenshot or GIF of the editor as docs/demo.gif, then delete the arrows around the next line -->
<!-- <p align="center"><img src="docs/demo.gif" alt="SubtitleTool editor demo" width="800"></p> -->

## Features

- **Automatic transcription** with [faster-whisper](https://github.com/SYSTRAN/faster-whisper)
  (`large-v3-turbo` by default) with word-level timestamps. Works great for English and Turkish,
  and any language Whisper supports.
- **Smart segmentation**: short subtitles (≤ 42 characters, max 2 lines) split at natural
  pauses and sentence ends, with no one-word orphans.
- **Live preview editor**: video on the left, segments on the right. Click a line to jump
  there; the active line follows playback.
- **Edit text inline**: word timings are kept for unchanged words and redistributed for new ones.
- **Precise timing**: ±0.1 s nudges, typed times, or "set to playhead". Segments can never
  overlap: edits are clamped, with a warning.
- **Split / merge / delete** lines, with full **undo / redo** (Ctrl+Z / Ctrl+Shift+Z).
- **Three style presets**, switched with one click:
  - *Classic*: white text, black outline.
  - *TikTok / Reels*: big, bold, uppercase, with each word lighting up as it is spoken.
  - *Boxed*: text on a semi-transparent box.
- **What you see is what you export**: the preview and the ASS renderer read the same preset
  file, so the burned-in result matches the editor.
- **One-click export** to `<name>_subtitled.mp4` (H.264, original resolution and audio), with an
  optional `.srt`.
- **Autosave**: every change is saved to a JSON file next to the video; reopen it any time.

## Requirements

- Windows, macOS or Linux with **Python 3.10+** and **ffmpeg**.
- An **NVIDIA GPU** is recommended (an RTX 3060 Laptop GPU transcribes a 1-minute clip in
  seconds). It also runs on CPU, just slower; pick a smaller model in `settings.json`.

## Quick start (Windows)

```powershell
# 1. ffmpeg (open a new terminal afterwards)
winget install --id Gyan.FFmpeg -e

# 2. get the code and install
git clone https://github.com/ilkesemerci/SubtitleTool.git
cd SubtitleTool
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# 3. run
python app.py
```

Your browser opens at http://127.0.0.1:8765. The first transcription downloads the Whisper
model (~1.6 GB).

The `nvidia-*` pip packages provide the CUDA libraries, so no CUDA Toolkit install is needed,
just a recent NVIDIA driver. On macOS/Linux, install ffmpeg with your package manager
(`brew install ffmpeg`, `sudo apt install ffmpeg`) and use `python3 -m venv .venv` and
`source .venv/bin/activate`.

## Using the editor

1. Paste a video path, pick one, or **Upload** (uploads go to `videos/`).
2. Choose the language (or Auto) and click **Transcribe**.
3. Edit: click a line to jump to it, type to fix text, adjust timings, split or merge.
4. Pick a style and click **Export MP4**, optionally ticking **.srt**.

| Control | Action |
|---|---|
| `−` / `+` | nudge start or end by 0.1 s |
| time field | type `1:02.35` or `62.35`, then Enter |
| **Now** | set start or end to the current playhead |
| **Split** / Ctrl+Enter | split at the text cursor (at that word's timestamp) |
| **Merge next** | join with the following line |
| Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) | undo / redo |
| Space | play / pause (outside text fields) |
| Enter | finish editing a line |

## Command line

```powershell
python cli.py transcribe C:\path\to\video.mp4 [--lang tr] [--model small]
python cli.py export C:\path\to\video.mp4 [--style tiktok] [--srt]
```

## Settings

`settings.json`:

| key | default | notes |
|---|---|---|
| `model` | `large-v3-turbo` | `small` / `medium` for speed, `large-v3` for maximum accuracy |
| `device` | `auto` | `cuda` or `cpu` to force |
| `compute_type` | `auto` | float16 on GPU, int8 on CPU |
| `language` | `null` | auto-detect, or e.g. `"en"` / `"tr"` |
| `max_chars` | `42` | max characters per subtitle (try ~30 for big TikTok-style text) |
| `pause_split` | `0.6` | silence (s) that starts a new subtitle |

## Style presets

`presets.json` is shared by the browser preview and the export, so editing a value there
changes both. Sizes are % of the video height (`margin_h` is % of the width).

- `highlight`: a color (e.g. `"#FFE600"`) or `null`.
- `highlight_mode`: `"karaoke"` (words light up as spoken and stay lit, via ASS `\k` tags)
  or `"word"` (only the word being spoken is lit).
- `uppercase`, `font`, `size`, `outline`, `shadow`, `box`, `box_opacity`,
  `position` (`bottom` / `center` / `top`), `margin_v`.
- If you change `font`, also set `line_em` (Arial 1.117, Arial Black 1.41, Impact 1.22,
  Segoe UI 1.33) so the preview size matches the export.

Restart `app.py` after editing presets.

## How it works

```
video ──faster-whisper──▶ words + timestamps ──▶ <video>.subtitles.json ◀──▶ browser editor
                                                         │
                                       presets.json ─────┤
                                                         ▼
                                    .ass file (libass) ──ffmpeg──▶ <video>_subtitled.mp4
```

- `subtool/transcribe.py`: Whisper transcription and segmentation
- `subtool/ass.py`: ASS subtitle generation (styles, karaoke tags), plus SRT
- `subtool/render.py`: ffmpeg burn-in with progress
- `subtool/server.py`: FastAPI backend; `static/`: the editor (vanilla JS, no build step)

## License

[MIT](LICENSE)
