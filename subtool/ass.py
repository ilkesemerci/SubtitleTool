"""Build an .ass subtitle file (and .srt) from a project + style preset.

Preset sizes are percentages of the video height, so the same numbers drive the
browser overlay and the burned-in export. We set PlayResX/PlayResY to the real
video size, so 1 ASS unit == 1 video pixel and the math stays simple.
"""

ALIGN = {"bottom": 2, "center": 5, "top": 8}  # ASS numpad alignment, horizontally centered


def ass_color(hex_rgb: str, opacity: float = 1.0) -> str:
    """'#RRGGBB' -> '&HAABBGGRR' (ASS stores BGR, and alpha is inverted: 00 = opaque)."""
    h = hex_rgb.lstrip("#")
    r, g, b = h[0:2], h[2:4], h[4:6]
    a = round((1 - opacity) * 255)
    return f"&H{a:02X}{b}{g}{r}".upper()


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


def build_style(p: dict, w: int, h: int) -> str:
    size = round(p["size"] / 100 * h)
    outline = round(p["outline"] / 100 * h, 1)
    shadow = round(p.get("shadow", 0) / 100 * h, 1)
    margin_v = round(p["margin_v"] / 100 * h)
    margin_h = round(p["margin_h"] / 100 * w)
    if p.get("box"):
        # BorderStyle 3 = opaque box drawn in OutlineColour; Outline acts as box padding.
        border_style, outline_col = 3, ass_color(p["box_color"], p["box_opacity"])
        outline = max(outline, round(size * 0.25))
    else:
        border_style, outline_col = 1, ass_color(p["outline_color"])
    primary = ass_color(p["color"])
    fields = [
        "Default", p["font"], size, primary, primary, outline_col,
        ass_color("#000000", 0.5), -1 if p.get("bold") else 0, 0, 0, 0, 100, 100, 0, 0,
        border_style, outline, shadow, ALIGN.get(p["position"], 2),
        margin_h, margin_h, margin_v, 1,
    ]
    return "Style: " + ",".join(str(f) for f in fields)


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
    for seg in project["segments"]:
        text = seg["text"].upper() if preset.get("uppercase") else seg["text"]
        lines.append(f"Dialogue: 0,{ass_time(seg['start'])},{ass_time(seg['end'])},"
                     f"Default,,0,0,0,,{ass_escape(text)}")
    return "\n".join(lines) + "\n"


def build_srt(project: dict) -> str:
    def t(x):
        ms = max(0, round(x * 1000))
        h, ms = divmod(ms, 3600000)
        m, ms = divmod(ms, 60000)
        s, ms = divmod(ms, 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    out = []
    for i, seg in enumerate(project["segments"], 1):
        out.append(f"{i}\n{t(seg['start'])} --> {t(seg['end'])}\n{seg['text']}\n")
    return "\n".join(out)
