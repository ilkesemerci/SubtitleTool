"""Build an .ass subtitle file (and .srt) from a project + style preset.

Preset sizes are percentages of the video height, so the same numbers drive the
browser overlay and the burned-in export. We set PlayResX/PlayResY to the real
video size, so 1 ASS unit == 1 video pixel and the math stays simple.
"""
import re

ALIGN = {"bottom": 2, "center": 5, "top": 8}  # ASS numpad alignment, horizontally centered


def ass_color(hex_rgb: str, opacity: float = 1.0) -> str:
    """'#RRGGBB' -> '&HAABBGGRR' (ASS stores BGR, and alpha is inverted: 00 = opaque)."""
    h = hex_rgb.lstrip("#")
    a = round((1 - opacity) * 255)
    return f"&H{a:02X}{h[4:6]}{h[2:4]}{h[0:2]}".upper()


def tag_color(hex_rgb: str) -> str:
    """'#RRGGBB' -> '&HBBGGRR&', the form used inside override tags like {\\c...}."""
    h = hex_rgb.lstrip("#").upper()
    return f"&H{h[4:6]}{h[2:4]}{h[0:2]}&"


def ass_time(t: float) -> str:
    cs = max(0, round(t * 100))  # ASS uses centiseconds
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def ass_escape(text: str) -> str:
    # '{' starts an override block and '\' starts a tag in ASS; neutralize them.
    return (text.replace("\\", "/").replace("{", "(").replace("}", ")")
            .replace("\n", "\\N"))


def project_language(project: dict) -> str:
    """Stored language, or a guess from Turkish-only letters (older projects)."""
    if project.get("language"):
        return project["language"]
    text = " ".join(s["text"] for s in project["segments"])
    return "tr" if re.search("[ğĞışŞİ]", text) else "en"


def upper(text: str, lang: str) -> str:
    if lang == "tr":  # Turkish dotted/dotless i: i -> İ, ı -> I
        text = text.replace("i", "İ").replace("ı", "I")
    return text.upper()


def build_style(p: dict, w: int, h: int) -> str:
    size = round(p["size"] / 100 * h)
    outline = round(p["outline"] / 100 * h, 1)
    shadow = round(p.get("shadow", 0) / 100 * h, 1)
    margin_v = round(p["margin_v"] / 100 * h)
    margin_h = round(p["margin_h"] / 100 * w)
    if p.get("box"):
        # BorderStyle 3 = opaque box per line, drawn in OutlineColour; the
        # Outline value becomes the box padding (same formula as the preview).
        border_style, outline_col = 3, ass_color(p["box_color"], p["box_opacity"])
        outline = max(outline, round(size * 0.25))
    else:
        border_style, outline_col = 1, ass_color(p["outline_color"])
    base = ass_color(p["color"])
    # Karaoke (\k) paints each syllable in SecondaryColour until its turn, then
    # PrimaryColour. So for karaoke: Primary = highlight, Secondary = base color.
    if p.get("highlight") and p.get("highlight_mode", "karaoke") == "karaoke":
        primary, secondary = ass_color(p["highlight"]), base
    else:
        primary = secondary = base
    fields = [
        "Default", p["font"], size, primary, secondary, outline_col,
        ass_color("#000000", 0.5), -1 if p.get("bold") else 0, 0, 0, 0, 100, 100, 0, 0,
        border_style, outline, shadow, ALIGN.get(p["position"], 2),
        margin_h, margin_h, margin_v, 1,
    ]
    return "Style: " + ",".join(str(f) for f in fields)


def dialogue(start: float, end: float, text: str) -> str:
    return f"Dialogue: 0,{ass_time(start)},{ass_time(end)},Default,,0,0,0,,{text}"


def segment_events(seg: dict, p: dict, lang: str) -> list[str]:
    def tx(s):
        return ass_escape(upper(s, lang) if p.get("uppercase") else s)

    words = seg["words"]
    mode = p.get("highlight") and p.get("highlight_mode", "karaoke")
    if not mode or not words:
        return [dialogue(seg["start"], seg["end"], tx(seg["text"]))]

    if mode == "karaoke":
        # One event per segment; each word gets {\kN}, N = centiseconds until the
        # next word starts. A word lights up when its \k turn begins, i.e. at its
        # start time. Boundaries are rounded cumulatively (relative to the
        # segment start) so the durations never drift away from the word times.
        def cs(t):
            return max(0, round((t - seg["start"]) * 100))

        parts = []
        lead = cs(words[0]["start"])
        if lead:
            parts.append(f"{{\\k{lead}}}")  # silent lead-in, nothing lit yet
        for i, w in enumerate(words):
            nxt = cs(words[i + 1]["start"]) if i + 1 < len(words) else cs(seg["end"])
            space = " " if i + 1 < len(words) else ""
            parts.append(f"{{\\k{max(nxt - cs(w['start']), 0)}}}{tx(w['w'])}{space}")
        return [dialogue(seg["start"], seg["end"], "".join(parts))]

    # mode == "word": only the word being spoken is lit. One event per word,
    # from its start to the next word's start, with a color override on it.
    hl, base = tag_color(p["highlight"]), tag_color(p["color"])
    events = []
    if words[0]["start"] > seg["start"]:
        events.append(dialogue(seg["start"], words[0]["start"], tx(seg["text"])))
    for i, w in enumerate(words):
        s = max(w["start"], seg["start"])
        e = words[i + 1]["start"] if i + 1 < len(words) else seg["end"]
        if e <= s:
            continue
        text = " ".join(f"{{\\c{hl}}}{tx(x['w'])}{{\\c{base}}}" if j == i else tx(x["w"])
                        for j, x in enumerate(words))
        events.append(dialogue(s, e, text))
    return events


def build_ass(project: dict, preset: dict, width: int, height: int) -> str:
    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "WrapStyle: 0",  # smart wrap: balance long lines into two
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
        "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, "
        "BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        build_style(preset, width, height),
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    lang = project_language(project)
    for seg in project["segments"]:
        if seg["text"].strip():
            lines.extend(segment_events(seg, preset, lang))
    return "\n".join(lines) + "\n"


def build_srt(project: dict) -> str:
    def t(x):
        ms = max(0, round(x * 1000))
        h, ms = divmod(ms, 3600000)
        m, ms = divmod(ms, 60000)
        s, ms = divmod(ms, 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    out = []
    segs = [s for s in project["segments"] if s["text"].strip()]
    for i, seg in enumerate(segs, 1):
        out.append(f"{i}\n{t(seg['start'])} --> {t(seg['end'])}\n{seg['text']}\n")
    return "\n".join(out)
