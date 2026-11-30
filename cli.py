"""Command-line pipeline (milestone 1).

  python cli.py transcribe my_video.mp4 [--lang tr] [--model small]
  python cli.py export my_video.mp4 [--srt] [--style tiktok]
"""
import argparse
import sys

from subtool.config import load_settings
from subtool.project import load_project, new_project, save_project


def bar(label):
    def show(p):
        n = int(p * 30)
        sys.stdout.write(f"\r{label} [{'#' * n}{'.' * (30 - n)}] {p * 100:5.1f}%")
        sys.stdout.flush()
        if p >= 1:
            print()
    return show


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=["transcribe", "export"])
    ap.add_argument("video")
    ap.add_argument("--lang", help="force language, e.g. en or tr (default: auto)")
    ap.add_argument("--model", help="override model from settings.json")
    ap.add_argument("--srt", action="store_true", help="also write an .srt (export)")
    ap.add_argument("--style", help="preset id for export, e.g. classic / tiktok / boxed")
    args = ap.parse_args()

    if args.command == "transcribe":
        from subtool.transcribe import transcribe
        settings = load_settings()
        if args.lang:
            settings["language"] = args.lang
        if args.model:
            settings["model"] = args.model
        segments, language = transcribe(args.video, bar("Transcribing"), settings)
        old = load_project(args.video)
        path = save_project(new_project(args.video, segments,
                                        old["style"] if old else "classic", language))
        print(f"{len(segments)} segments -> {path}")
    else:
        from subtool.render import export
        project = load_project(args.video)
        if project is None:
            sys.exit("No project found. Run 'transcribe' first.")
        if args.style:
            project["style"] = args.style
        out = export(project, bar("Rendering   "), srt=args.srt)
        print(f"Done -> {out}")


if __name__ == "__main__":
    main()
