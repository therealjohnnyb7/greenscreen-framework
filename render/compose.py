"""Build the final video from a project spec: per scene background + cut-out person (sloppy phone mask, hand-held
motion, awkward drag when the person changes side) + captions; join the scenes; room sound, music, loudness.

Everything here is plain ffmpeg + room.py. Sizes are tuned on a 1080 px wide canvas and scale with it.
"""
import math
import os
import re
import subprocess

import numpy as np

import adjust as ADJ
import framed as F
import keys as K
import room
import sfx
from media import FFMPEG, FFPROBE, loudness, media_info, run, voice_gain
from settings import FONTS

FORMATS = {"9:16": (1080, 1920), "1:1": (1080, 1080), "4:5": (1080, 1350), "16:9": (1920, 1080)}
FONT_FILES = {"tiktok": "TikTokSans-SemiBold.ttf", "igsans": "InstagramSans-Medium.ttf", "ig": "DMSans-SemiBold.ttf", "sf": "SF-Pro-Text-Semibold.otf", "sf-bold": "SF-Pro-Display-Bold.otf", "sf-heavy": "SF-Pro-Display-Heavy.otf"}

# mask look: (shrink factor, temporal noise, blur sigma at 854 px tall, threshold, contrast, lag frames at 60 fps)
MASKS = {"clean": None, "phone": (0.075, 28, 3.0, 55, 2.4, 5), "sloppy": (0.046, 50, 2.0, 45, 2.0, 8)}
# motion: (wander px, step px, step rate Hz, tilt rad, tilt step rad). Must match geometry.ts MOTIONS
MOTIONS = {"none": (0, 0, 8, 0, 0), "handheld": (0.8, 0.8, 8, 0.0096, 0.0016), "shaky": (1.0, 3.3, 15, 0.012, 0.006)}
# final export quality: (width share, x264 crf). max (default) ~30-40 MB/min at 1080p60, small =
# 720 wide ~10 MB/min. Must match spec.ts ExportSize.
SIZES = {"max": (1.0, 17), "small": (2 / 3, 23)}
MAX_FILE = float(os.environ.get("GS_MAX_FILE_MB") or 88) * 1024 * 1024  # long videos get a bit rate limit that keeps them under it
# Every scene leaves the filter graph as BT.709, video range, and says so (encode_scene writes the same tags). Without this
# the background file decides: JPG gave full range BT.601, PNG an invalid "gbr" tag, and players showed wrong colours.
OUT_COLOR = ("scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,"
             "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709")
COLOR_TAGS = ["-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
# awkward finger drag: (time s, progress) keys, sampled at 30 Hz so it steps like a finger drag
DRAG_KEYS = [(0, 0), (0.12, 0), (0.32, 0.55), (0.5, 0.6), (0.66, 1.08), (0.8, 0.96), (0.92, 1.0)]

DEFAULT_STYLE = {
    "rife": True, "size": "max", "mask": "phone", "motion": "handheld", "transition": "drag", "bgColor": "#000000",
    "person": {"height": 0.575, "side": "right"},
    "captions": {"on": True, "style": "box", "x": 0.5, "y": 0.5, "size": 58, "font": "tiktok", "maxWords": 4, "maxChars": 20, "lines": 1, "radius": 13, "spacing": 1.07},
    "audio": {"room": "room", "loudness": -14, "music": None, "musicVolume": -17, "musicStart": 0, "pitch": "keep",
              "roomSize": None, "roomWet": None, "roomSeed": 5, "eqTilt": 0, "pitchShift": 0,
              "sfx": {"on": False, "volume": -12, "seed": 1, "kinds": ["whoosh", "pop", "riser"]}},
}


def merged_style(spec):
    s = {k: (dict(v) if isinstance(v, dict) else v) for k, v in DEFAULT_STYLE.items()}
    for k, v in (spec.get("style") or {}).items():
        if isinstance(v, dict) and isinstance(s.get(k), dict):
            s[k].update({kk: vv for kk, vv in v.items() if vv is not None})
        elif v is not None:
            s[k] = v
    return s


# ---------------- captions ----------------
TAIL = re.compile(r"^(-|\.)[^\W_]|^['’](all|s|re|ve|ll|d|m|t)(?![^\W_])", re.I)


def glued_words(words):
    """Whisper splits some words in two ("sign" "-up", "y" "'all"): put them back together. Same as spec.ts gluedWords()."""
    out = []
    for w in words:
        if out and TAIL.search(w["w"]) and re.search(r"[^\W_]$", out[-1]["w"]):
            out[-1] = {**out[-1], "w": out[-1]["w"] + w["w"], "e": w["e"]}
        else:
            out.append(w)
    return out


def auto_captions(words, start, end, max_words=4, max_chars=20, rows=1, speed=1.0):
    """Group words (clip time) into short lines; returns [{text, s, e}] in scene time (after trim, at the scene speed).
    Same as spec.ts autoCaptions()."""
    ws = glued_words([w for w in words if w["s"] >= start - 0.05 and (end is None or w["s"] < end)])
    lines, cur = [], []

    def flush():
        lines.append({"text": " ".join(re.sub(r"[.,;:]$", "", x["w"]) for x in cur), "s": (cur[0]["s"] - start) / speed, "e": (cur[-1]["e"] - start) / speed})
        cur.clear()

    for w in ws:
        if cur and len(wrap_rows(" ".join(x["w"] for x in cur + [w]), max_chars, 99)) > rows:
            flush()  # the word would need one row too many: it starts the next caption
        cur.append(w)
        if w["w"][-1:] in ",.?!;:" or len(cur) >= max_words:
            flush()
    if cur:
        flush()
    for i, c in enumerate(lines):  # hold each line until the next one when the gap is short
        nxt = lines[i + 1]["s"] if i + 1 < len(lines) else None
        c["e"] = nxt if nxt is not None and nxt - c["e"] < 0.6 else c["e"] + 0.35
        c["s"], c["e"] = round(max(0.0, c["s"]), 2), round(c["e"], 2)
    return lines


def wrap_rows(text, max_chars, max_lines):
    """Rows of up to max_chars (whole words), at most max_lines per paragraph; a new line always starts a new row.
    Same rule as spec.ts wrapRows()."""
    out = []
    for para in text.split("\n"):
        rows = []
        for w in para.split():
            if rows and (len(rows[-1]) + 1 + len(w) <= max_chars or len(rows) >= max_lines):
                rows[-1] += " " + w
            else:
                rows.append(w)
        out += rows
    return out


def caption_layout(cap, W):
    """Sizes in output px, measured from an Instagram/TikTok-style caption (rows overlap, stepped box).
    preview.ts drawCaption() uses the same numbers."""
    k = W / 1080
    size = max(10, round(float(cap.get("size", 58)) * k))
    spacing = min(1.8, max(0.9, float(cap.get("spacing", 1.07))))
    pitch = size * spacing                    # baseline to baseline
    return {"size": size, "pitch": pitch, "box": pitch + 0.61 * size,  # each row box is taller than the pitch: rows overlap
            "padx": size * 0.39, "base": size * 0.32,                    # baseline below the row box centre
            "radius": float(cap.get("radius", 13)) * k, "stroke": max(2, round(5 * k))}


def caption_shape(widths, pitch, box, r):
    """Stepped background: one rounded box per row (as wide as its text, centred on x=0, row i from i*pitch to
    i*pitch+box, so rows overlap) and concave fillets where a narrow row meets a wider one. Returns boxes
    [x0, y0, x1, y1, tl, tr, br, bl] and fillets (px, py, sx, sy, rr) = a square from the inside corner P towards
    (sx, sy) minus a circle. Same as preview.ts captionShape()."""
    r = min(r, box / 2)
    boxes = [[-w / 2, i * pitch, w / 2, i * pitch + box, r, r, r, r] for i, w in enumerate(widths)]
    fillets = []
    for a, b in zip(boxes, boxes[1:]):
        d = ((a[2] - a[0]) - (b[2] - b[0])) / 2  # > 0: the upper row is wider (each side)
        rr = min(r, abs(d) / 2)
        if abs(d) < 0.5:
            a[6] = a[7] = b[4] = b[5] = 0
        elif d > 0:  # the narrow row hangs below the wide one: join at the wide row's bottom edge
            a[6] = a[7] = rr
            b[4] = b[5] = 0
            fillets += [(b[0], a[3], -1, 1, rr), (b[2], a[3], 1, 1, rr)]
        else:  # the narrow row sits on the wide one: join at the wide row's top edge
            b[4] = b[5] = rr
            a[6] = a[7] = 0
            fillets += [(a[0], b[1], -1, -1, rr), (a[2], b[1], 1, -1, rr)]
    return boxes, fillets


def fillet_points(px, py, sx, sy, rr, n=12):
    cx, cy = px + sx * rr, py + sy * rr
    return [(px, py)] + [(cx - sx * rr * math.cos(t), cy - sy * rr * math.sin(t)) for t in (i / n * math.pi / 2 for i in range(n + 1))]


def leading_emoji(row, size):
    """Render a leading pictograph separately because the caption fonts lack color glyphs."""
    if not row or not 0x1F300 <= ord(row[0]) <= 0x1FAFF:
        return None, row
    from PIL import Image, ImageDraw, ImageFont
    try:
        font = ImageFont.truetype(os.path.join(FONTS, "NotoColorEmoji.ttf"), 109)
    except OSError:
        return None, row
    glyph = Image.new("RGBA", (165, 160))
    ImageDraw.Draw(glyph).text((0, 0), row[0], font=font, embedded_color=True)
    if not glyph.getbbox():
        return None, row
    glyph = glyph.crop(glyph.getbbox())
    ratio = size * 1.14 / max(glyph.size)
    return glyph.resize(tuple(max(1, round(d * ratio)) for d in glyph.size), Image.LANCZOS), row[1:].lstrip("\ufe0f")


_font_warned = set()


def caption_font(key, px):
    """The caption font; when its file is not installed, another installed one, then Pillow's own."""
    from PIL import ImageFont
    want = FONT_FILES.get(key, FONT_FILES["tiktok"])
    for name in dict.fromkeys([want, *FONT_FILES.values()]):
        try:
            font = ImageFont.truetype(os.path.join(FONTS, name), px)
        except OSError:
            continue
        break
    else:
        name, font = "Pillow's own font", ImageFont.load_default(px)
    if name != want and want not in _font_warned:
        _font_warned.add(want)
        print(f"caption font {want} is not in {FONTS}: using {name}", flush=True)
    return font


def caption_png(text, cap, W, path, ss=4):
    """One caption as an RGBA PNG (stepped box or outline, centred rows). Drawn at ss x then scaled down."""
    from PIL import Image, ImageDraw
    L = caption_layout(cap, W)
    rows = wrap_rows(text, int(cap.get("maxChars", 20)), int(cap.get("lines", 1)))
    font = caption_font(cap.get("font", "tiktok"), L["size"] * ss)
    style = cap.get("style", "box")
    runs = [leading_emoji(r, L["size"] * ss) for r in rows]
    advances = [icon.width + round(0.13 * L["size"] * ss) if icon else 0 for icon, _ in runs]
    widths = [(font.getlength(r) + adv) / ss + 2 * L["padx"] for (_, r), adv in zip(runs, advances)]
    edge = L["stroke"] + 2 if style == "outline" else 1
    total = (len(rows) - 1) * L["pitch"] + L["box"]
    w = int(math.ceil(max(widths) + 2 * edge)) // 2 * 2 + 2
    h = int(math.ceil(total + 2 * edge)) // 2 * 2 + 2
    ox, oy = w / 2, (h - total) / 2  # shape origin (centre top) in px
    im = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    if style in ("box", "dark"):
        mask = Image.new("L", im.size, 0)
        d = ImageDraw.Draw(mask)
        X = lambda x: (ox + x) * ss
        Y = lambda y: (oy + y) * ss
        boxes, fillets = caption_shape(widths, L["pitch"], L["box"], L["radius"])
        for x0, y0, x1, y1, *rad in boxes:
            d.rectangle([X(x0), Y(y0), X(x1), Y(y1)], fill=255)
            for (cxs, cys), q in zip(((0, 0), (1, 0), (1, 1), (0, 1)), rad):  # tl, tr, br, bl
                if q <= 0:
                    continue
                cx, cy = (x1 - q if cxs else x0 + q), (y1 - q if cys else y0 + q)
                d.rectangle([X(x1 - q if cxs else x0), Y(y1 - q if cys else y0), X(x1 if cxs else x0 + q), Y(y1 if cys else y0 + q)], fill=0)
                d.ellipse([X(cx - q), Y(cy - q), X(cx + q), Y(cy + q)], fill=255)
        for f in fillets:
            d.polygon([(X(x), Y(y)) for x, y in fillet_points(*f)], fill=255)
        fill = (255, 255, 255) if style == "box" else (0, 0, 0)
        alpha = 255 if style == "box" else 217
        im.paste(Image.new("RGBA", im.size, fill + (alpha,)), (0, 0), mask.point(lambda v: v * alpha // 255))
    d = ImageDraw.Draw(im)
    ink = (0, 0, 0, 255) if style == "box" else (255, 255, 255, 255)
    for i, (icon, r) in enumerate(runs):
        cy = (oy + i * L["pitch"] + L["box"] / 2) * ss
        if icon:
            im.alpha_composite(icon, (round(((w - widths[i]) / 2 + L["padx"]) * ss), round(cy - icon.height / 2)))
        c = ((w * ss + advances[i]) / 2, cy + L["base"] * ss)
        if style == "outline":
            d.text(c, r, font=font, anchor="ms", fill=ink, stroke_width=L["stroke"] * ss, stroke_fill=(0, 0, 0, 255))
        else:
            d.text(c, r, font=font, anchor="ms", fill=ink)
    im.resize((w, h), Image.LANCZOS).save(path)
    return path


def caption_images(lines, cap, W, workdir, tag):
    """[(png, s, e)] for the scene's caption lines (empty when captions are off)."""
    if not cap.get("on") or cap.get("style") == "none" or not lines:
        return []
    out = []
    for i, c in enumerate(lines):
        text = str(c.get("text", "")).strip()
        if text and float(c["e"]) > float(c["s"]):
            out.append((caption_png(text, cap, W, os.path.join(workdir, f"cap_{tag}_{i:03d}.png")), float(c["s"]), float(c["e"])))
    return out


def text_cap(item, cap):
    """Caption settings for a text item: its own style, size and font; rows only where the text has new lines."""
    return {**cap, "style": item.get("style") if item.get("style") in ("box", "dark", "outline") else "box",
            "size": min(240, max(16, float(item.get("size") or 72))), "font": item.get("font") or cap.get("font", "tiktok"),
            "maxChars": 999, "lines": 99}


def scene_texts(sc):
    texts = sc.get("texts") or []
    cue = sc.get("photoCue") or {}
    if cue.get("recreated") and cue.get("label") is not False:
        return [*texts, {"text": "Dramatization", "x": 0.5, "y": 0.11, "size": 38, "style": "dark"}]
    return texts


def text_overlays(texts, cap, W, H, dur, workdir, idx, chain, first_input):
    """Text on the screen: one PNG per item (drawn like a caption, then turned by rot), placed by its centre, kept inside
    the frame like a caption (preview.ts drawText() uses the same numbers). Returns (inputs, filter parts, last label)."""
    from PIL import Image
    inputs, parts = [], []
    for j, it in enumerate(texts or []):
        text = str(it.get("text") or "").strip()
        if not text:
            continue
        s0 = max(0.0, float(it.get("s") or 0))
        s1 = dur if it.get("e") is None else min(dur, float(it["e"]))
        if s1 <= s0:
            continue
        png = os.path.join(workdir, f"txt_s{idx}_{j:02d}.png")
        caption_png(text, text_cap(it, cap), W, png)
        im = Image.open(png)
        w0 = im.width
        cx = min(W - w0 / 2, max(w0 / 2, float(it.get("x", 0.5)) * W))  # same clamp as a caption
        cy = float(it.get("y", 0.25)) * H
        rot = min(45.0, max(-45.0, float(it.get("rot") or 0)))
        if rot:  # PIL turns counter-clockwise for + angles; ours is clockwise like the canvas
            im = im.rotate(-rot, resample=Image.BICUBIC, expand=True)
            im.save(png)
        n = first_input + len(inputs) // 2
        inputs += ["-i", png]
        parts.append(f"{chain}[{n}:v]overlay=x={cx - im.width / 2:.1f}:y={cy - im.height / 2:.1f}:enable='between(t,{s0:.3f},{s1:.3f})'[t{j}]")
        chain = f"[t{j}]"
    return inputs, parts, chain


# ---------------- motion ----------------
def _hash(k, rate):
    v = f"sin(floor(t*{rate})*{k})*43758.5453"
    return f"(({v})-floor({v}))"


def motion_exprs(motion, k, seed):
    wander, step, rate, tilt, tstep = MOTIONS.get(motion, MOTIONS["handheld"])
    # Match the saved variation in geometry.ts. Old projects retain their index-based motion.
    ph = seed % 628 / 100 if seed >= 1000 else seed * 1.7
    tx, ty, tr = [(85 + ((seed >> shift) % 31)) / 100 if seed >= 1000 else 1 for shift in (10, 16, 22)]
    dx = f"({14 * wander * k:.2f}*sin(2*PI*0.37*{tx}*t+{ph:.2f})+{8 * wander * k:.2f}*sin(2*PI*0.91*{tx}*t+{1.3 + ph:.2f})+{1.5 * step * k:.2f}*(2*{_hash(12.9898 + seed, rate)}-1))"
    dy = f"({10 * wander * k:.2f}*sin(2*PI*0.29*{ty}*t+{0.7 + ph:.2f})+{6 * wander * k:.2f}*sin(2*PI*1.13*{ty}*t+{2.1 + ph:.2f})+{1.2 * step * k:.2f}*(2*{_hash(78.233 + seed, rate)}-1))"
    rot = f"({tilt:.4f}*sin(2*PI*0.5*{tr}*t+{0.4 + ph:.2f})+{tstep:.4f}*(2*{_hash(39.3468 + seed, rate)}-1))"
    return dx, dy, rot


def drag_progress():
    tq = "(floor(t*30)/30)"
    e = "1"
    for (t0, v0), (t1, v1) in reversed(list(zip(DRAG_KEYS, DRAG_KEYS[1:]))):
        e = f"if(lt({tq},{t1}),{v0}+({v1}-{v0})*({tq}-{t0})/{t1 - t0:.3f},{e})"
    return f"({e})"


def side_x(side, W, cw, k):
    edge = 30 * k
    return {"left": -edge, "center": (W - cw) / 2}.get(side, W - cw + edge)


def turn_pad(w, h, a):
    """Extra border so a w x h picture turned by up to a radians stays inside (rotate keeps ow = iw + 2 pad)."""
    c, s = math.cos(a), math.sin(a)
    return int(max(w * c + h * s - w, w * s + h * c - h) / 2) + 6


def bg_filter(sc, style, W, H, fps, workdir=None, idx=0):
    """Background input args and filter (output label [bg]). scene.adjust (colour, blur, vignette; adjust.py = the
    editor's adjust.ts) applies to the background image at its visible size."""
    # background: image (looped) or video (looped), cover-cropped at the chosen focus (zoom >= 1) or smaller on the
    # bg colour (zoom < 1), or a flat colour
    bg = sc.get("bg") or {}
    fx, fy, zoom = float(bg.get("x", 0.5)), float(bg.get("y", 0.5)), min(4.0, max(0.1, float(bg.get("zoom", 1))))
    col = style.get("bgColor", "#000000").replace("#", "0x")
    inputs = []
    if sc.get("bg_path") and sc.get("bg_kind") == "video":
        inputs += ["-stream_loop", "-1", "-i", sc["bg_path"]]
    elif sc.get("bg_path"):
        inputs += ["-loop", "1", "-framerate", str(fps), "-i", sc["bg_path"]]
    else:
        inputs += ["-f", "lavfi", "-i", f"color=c={col}:s={W}x{H}:r={fps}"]
    zw, zh = int(round(W * zoom / 2)) * 2, int(round(H * zoom / 2)) * 2
    adj = ADJ.norm(sc.get("adjust"))
    on = bool(sc.get("bg_path")) and workdir is not None and not ADJ.neutral(adj)

    def adjusted(src_label, w, h, out_label):
        """[src] at w x h -> colour, blur, vignette -> [out] (rgba)."""
        parts, vig = ADJ.chain(adj, W, w, h, workdir, f"s{idx}")
        body = ",".join(parts) if parts else "null"
        if not vig:
            return f"{src_label}{body},format=rgba{out_label}"
        return (f"{src_label}{body},format=rgba[adj{idx}];movie={vig},format=rgba[vig{idx}];"
                f"[adj{idx}][vig{idx}]overlay=0:0:eof_action=repeat:format=auto,format=rgba{out_label}")

    if zoom >= 1 or not sc.get("bg_path"):  # fills the frame: cover crop at the focus
        base = (f"[0:v]scale={zw}:{zh}:force_original_aspect_ratio=increase:flags=lanczos,"
                f"crop={W}:{H}:(iw-{W})*{fx:.4f}:(ih-{H})*{fy:.4f},fps={fps},setsar=1")
        bgf = (f"{base}[bgsrc{idx}];" + adjusted(f"[bgsrc{idx}]", W, H, "[bg]")) if on else f"{base},format=rgba[bg]"
    else:  # smaller than the frame: placed on the bg colour; the focus moves it (0 = left/top edge, 1 = right/bottom)
        if on:  # the visible image size, exactly (the vignette covers it)
            mi = media_info(sc["bg_path"])
            sw, sh = max(1, int(mi.get("w") or zw)), max(1, int(mi.get("h") or zh))
            k = max(zw / sw, zh / sh)
            vw, vh = max(2, int(round(sw * k / 2)) * 2), max(2, int(round(sh * k / 2)) * 2)
            img = (f"[0:v]scale={vw}:{vh}:flags=lanczos,fps={fps},setsar=1[imgsrc{idx}];"
                   + adjusted(f"[imgsrc{idx}]", vw, vh, "[img]") + ";")
        else:
            img = f"[0:v]scale={zw}:{zh}:force_original_aspect_ratio=increase:flags=lanczos,fps={fps},setsar=1,format=rgba[img];"
        bgf = (f"color=c={col}:s={W}x{H}:r={fps},format=rgba[base];" + img +
               f"[base][img]overlay=x=(W-w)*{fx:.4f}:y=(H-h)*{fy:.4f}:shortest=1,format=rgba[bg]")
    return inputs, bgf


def caption_overlays(lines, cap, sc, W, workdir, idx, chain, first_input):
    """Captions: one PNG per line, overlaid in its time window, centred at the scene's position (the middle by default),
    kept inside the frame (preview.ts drawCaption() uses the same clamp). Returns (inputs, filter parts, last label)."""
    pos = sc.get("capPos") or {}
    cx = min(0.95, max(0.05, float(pos.get("x", 0.5))))
    cy = min(0.95, max(0.05, float(pos.get("y", 0.5))))
    inputs, parts = [], []
    for j, (png, s0, s1) in enumerate(caption_images(lines, cap, W, workdir, f"s{idx}")):
        inputs += ["-i", png]
        parts.append(f"{chain}[{first_input + j}:v]overlay=x='max(0,min(W-w,{cx:.4f}*W-w/2))':y={cy:.4f}*H-h/2:enable='between(t,{s0:.3f},{s1:.3f})'[c{j}]")
        chain = f"[c{j}]"
    return inputs, parts, chain


def encode_scene(inputs, fc_path, workdir, idx, quality, fps, dur, log):
    out = os.path.join(workdir, f"scene{idx:03d}.mp4")
    enc = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-profile:v", "high", "-r", str(fps), *COLOR_TAGS]
    # quality: "preview" or "final:<crf>:<max kbit/s>" (render() picks both)
    if quality == "preview":
        enc += ["-crf", "27", "-preset", "veryfast"]
    else:
        _, crf, cap = quality.split(":")
        enc += ["-crf", crf, "-preset", "medium", "-maxrate", f"{cap}k", "-bufsize", f"{int(cap) * 2}k"]
    run([FFMPEG, "-v", "error", "-y", "-threads", str(os.cpu_count() or 4), *inputs, "-/filter_complex", fc_path,
         "-map", "[v]", "-map", "[a2]", *enc, "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-t", f"{dur:.3f}", out], log)
    return out


def scene_still(sc, style, W, H, fps, quality, workdir, idx, log=None):
    """A scene with no person: the background and typed captions for sc["dur"] seconds, silent."""
    dur = min(60.0, max(0.5, float(sc.get("dur") or 3)))
    inputs, bgf = bg_filter(sc, style, W, H, fps, workdir, idx)
    lines = sc["captions"] if isinstance(sc.get("captions"), list) else []
    cin, cparts, chain = caption_overlays(lines, style["captions"], sc, W, workdir, idx, "[bg]", 1)
    tin, tparts, chain = text_overlays(scene_texts(sc), style["captions"], W, H, dur, workdir, idx, chain, 1 + len(cin) // 2)
    inputs += cin + tin
    eparts, chain = enter_filters(sc, W, H, chain, idx)
    fc = ";".join([bgf, *cparts, *tparts, *eparts, f"{chain}fps={fps},{OUT_COLOR}[v]", f"anullsrc=r=48000:cl=stereo,atrim=0:{dur:.3f}[a2]"])
    fc_path = os.path.join(workdir, f"scene{idx}.fc")
    with open(fc_path, "w") as fh:
        fh.write(fc)
    return encode_scene(inputs, fc_path, workdir, idx, quality, fps, dur, log), None, lines


# ---------------- entry effects (transitions) ----------------
# Must match web/src/lib/enter.ts (ENTER_DUR, whipDir, enterTransform, enterAmount).
ENTER_DUR = {"zoom": 0.3, "whip": 0.25, "shake": 0.4, "flash": 0.25, "blur": 0.35, "glitch": 0.23}


def whip_dir(scene_id):
    return -1 if sum(map(ord, scene_id or "")) % 2 else 1


def enter_filters(sc, W, H, chain, idx):
    """Entry effect on the whole frame at the start of the scene. Returns (filter parts, last label). zoom/whip/shake:
    scale by s(t) then crop W x H off-centre; flash: fade from white; blur: blend with a blurred copy; glitch: RGB split."""
    e = sc.get("enter") or "none"
    if e not in ENTER_DUR:
        return [], chain
    D, k = ENTER_DUR[e], W / 1080
    P = f"max(0,1-t/{D})"
    out = f"[en{idx}]"
    if e in ("zoom", "whip", "shake"):
        s = {"zoom": f"(1+0.15*pow({P},2))", "whip": f"(1+0.2*{P})", "shake": f"(1+0.05*{P})"}[e]
        scale = f"scale=w='trunc(iw*{s}/2)*2':h=-2:eval=frame"
        if e == "zoom":
            crop = f"crop={W}:{H}"
        elif e == "whip":
            crop = f"crop={W}:{H}:x='(iw-{W})/2*(1-({whip_dir(sc.get('id'))})*{P})':y='(ih-{H})/2'"
        else:
            crop = f"crop={W}:{H}:x='(iw-{W})/2*(1+0.9*sin(t*90)*{P})':y='(ih-{H})/2*(1+0.9*cos(t*77)*{P})'"
        extra = f",avgblur=sizeX={max(1, round(10 * k))}:sizeY=1:enable='lt(t,{D * 0.8:.3f})'" if e == "whip" else ""
        return [f"{chain}{scale},{crop}{extra}{out}"], out
    if e == "flash":
        return [f"{chain}fade=t=in:st=0:d={D}:color=white{out}"], out
    if e == "blur":
        PT = f"max(0,1-T/{D})"
        return [f"{chain}split[eA{idx}][eB{idx}]",
                f"[eB{idx}]gblur=sigma={18 * k:.1f}:enable='lt(t,{D})'[eC{idx}]",
                f"[eA{idx}][eC{idx}]blend=all_expr='A*(1-{PT})+B*{PT}':enable='lt(t,{D})'{out}"], out
    sh = max(1, round(14 * k))  # glitch
    return [f"{chain}rgbashift=rh={-sh}:bh={sh}:enable='between(t,0,0.1)+between(t,0.17,0.23)'{out}"], out


# ---------------- one scene ----------------
def voice_chain(sc, style, sp, dur, n):
    """The clip's voice (input n) at the scene speed -> [a2]; silence when the clip has no sound. Clips come from different
    video models at levels up to 10 dB apart, so each one is first brought to the same loudness."""
    if not sc.get("clip_audio"):
        return f"anullsrc=r=48000:cl=stereo,atrim=0:{dur:.3f}[a2]"
    if sp == 1:
        tempo = ""
    elif style["audio"].get("pitch") == "follow":  # tape style: the voice gets higher when faster
        tempo = f"aresample=48000,asetrate={48000 * sp:.3f},"
    else:
        tempo = f"atempo={sp:.4f},"  # faster/slower, same pitch
    trim = sc.get("trim") or {}
    gain = voice_gain(loudness(sc["clip_path"], float(trim.get("start") or 0), float(trim["end"]) if trim.get("end") else None))
    level = f"volume={gain:.2f}dB,alimiter=limit=0.84:level=0:latency=1," if abs(gain) >= 0.1 else ""
    return f"[{n}:a]{tempo}aresample=48000,aformat=channel_layouts=stereo,{level}apad,atrim=0:{dur:.3f}[a2]"


def scene_lines(sc, cap, t0, t1, sp):
    if isinstance(sc.get("captions"), list):
        return sc["captions"]
    return auto_captions(sc.get("words") or [], t0, float(t1) if t1 else None, int(cap.get("maxWords", 4)), int(cap.get("maxChars", 20)), int(cap.get("lines", 1)), sp)


def speaker_color(sc, workdir, idx):
    parts = ADJ.color_filters(ADJ.norm(sc.get("speakerAdjust")), workdir, f"speaker{idx}")
    return ",".join(parts) + "," if parts else ""


def speaker_flip(sc):
    """Apply to the speaker and matte together, before cropping or reframing."""
    return "hflip," if sc.get("mirror") is True else ""


def scene_framed(sc, style, W, H, fps, quality, workdir, idx, log=None):
    """A talking scene without a cutout: full frame, full photo or photo card (framed.py)."""
    kind, k = F.layout(sc), W / 1080
    t0, t1 = float(sc.get("trim", {}).get("start") or 0), sc.get("trim", {}).get("end")
    sp = min(2.0, max(0.5, float(sc.get("speed") or 1)))
    dur = ((float(t1) if t1 else sc["clip_duration"]) - t0) / sp
    reveal = min(float((sc.get("photoCue") or {}).get("seconds", 0)), max(0, dur - 0.5)) if sc.get("bg_path") else 0
    move = MOTIONS.get(style.get("motion", "handheld"), MOTIONS["handheld"])
    still = style.get("motion") == "none"
    inputs, parts = [], []
    if kind == "photo" or reveal > 0:  # the photo at full size, slowly growing
        inputs, bgf = bg_filter(sc, style, W, H, fps, workdir, idx)
        grow = "1" if still else f"(1+{F.PUSH}*min(1,on/{fps}/{dur:.3f}))"
        parts += [bgf, f"[bg]format=yuv420p,{F.view(W, H, W, H, fps, 0.5, 0.5, grow, 1)}[photo]"]
    elif kind == "card":
        c = F.card(sc)
        cw, ch = max(16, int(round(W * c["w"] / 2)) * 2), max(16, int(round(H * c["h"] / 2)) * 2)
        inputs, bgf = bg_filter({**sc, "bg": {**(sc.get("bg") or {}), "zoom": max(1, float((sc.get("bg") or {}).get("zoom", 1)))}}, style, cw, ch, fps, workdir, idx)
        mask = os.path.join(workdir, f"card{idx}.png")
        F.rounded_mask(cw, ch, F.CARD_RADIUS * k, mask)
        inputs += ["-loop", "1", "-framerate", str(fps), "-i", mask]
        parts += [bgf, f"[1:v]format=gray[cm];[bg][cm]alphamerge,fade=t=in:st={c['s']:.3f}:d={F.CARD_FADE}:alpha=1[card]"]
    n = inputs.count("-i")
    inputs += ["-ss", f"{t0:.3f}"] + (["-to", f"{float(t1):.3f}"] if t1 else []) + ["-i", sc["clip_path"]]
    chain = "[photo]"
    if kind != "photo":
        f = F.frame(sc)
        Sw, Sh = F.cover(sc["clip_w"], sc["clip_h"], W, H)
        motion = ("0", "0", "0") if still else motion_exprs(style.get("motion", "handheld"), k, sc.get("motionSeed", idx))
        look = F.view(Sw, Sh, W, H, fps, f["x"], f["y"], F.zoom_expr(f, f"(on/{fps})"), F.overscan(move, W, H), motion)
        spf = f"setpts=(PTS-STARTPTS)/{sp:.4f}," if sp != 1 else ""
        color = speaker_color(sc, workdir, idx)
        parts.append(f"[{n}:v]{spf}fps={fps},{color}{speaker_flip(sc)}scale={Sw}:{Sh}:flags=lanczos,setsar=1,format=yuv420p,{look}[full]")
        chain = "[full]"
        if reveal > 0:
            parts.append(f"[full][photo]overlay=0:0:enable='lt(t,{reveal:.3f})':shortest=1[ov]")
            chain = "[ov]"
        elif kind == "card":
            end = dur if c["e"] is None else c["e"]
            parts.append(f"[full][card]overlay=x={c['x'] * W - cw / 2:.1f}:y={c['y'] * H - ch / 2:.1f}:enable='between(t,{c['s']:.3f},{end:.3f})':shortest=1[ov]")
            chain = "[ov]"
    cap = style["captions"]
    lines = scene_lines(sc, cap, t0, t1, sp)
    cin, cparts, chain = caption_overlays(lines, cap, sc, W, workdir, idx, chain, n + 1)
    tin, tparts, chain = text_overlays(scene_texts(sc), cap, W, H, dur, workdir, idx, chain, n + 1 + len(cin) // 2)
    inputs += cin + tin
    eparts, chain = enter_filters(sc, W, H, chain, idx)
    fc = ";".join([*parts, *cparts, *tparts, *eparts, f"{chain}fps={fps},{OUT_COLOR}[v]", voice_chain(sc, style, sp, dur, n)])
    fc_path = os.path.join(workdir, f"scene{idx}.fc")
    with open(fc_path, "w") as fh:
        fh.write(fc)
    return encode_scene(inputs, fc_path, workdir, idx, quality, fps, dur, log), None, lines  # None: no side drag into the next scene


def scene_video(sc, style, W, H, fps, quality, workdir, idx, prev_side, log=None):
    """Render one scene to an mp4 (video + stereo aac). sc carries resolved local paths and clip facts."""
    if not sc.get("clip_path"):
        return scene_still(sc, style, W, H, fps, quality, workdir, idx, log)
    if F.layout(sc):
        return scene_framed(sc, style, W, H, fps, quality, workdir, idx, log)
    k = W / 1080
    color = speaker_color(sc, workdir, idx)
    clip, alpha = sc["clip_path"], sc["alpha_path"]
    sw, sh = sc["clip_w"], sc["clip_h"]
    t0 = float(sc.get("trim", {}).get("start") or 0)
    t1 = sc.get("trim", {}).get("end")
    sp = min(2.0, max(0.5, float(sc.get("speed") or 1)))  # clip speed; the scene is the trimmed clip / sp long
    dur = ((float(t1) if t1 else sc["clip_duration"]) - t0) / sp
    # Keep the original voice and captions running over the photo. Leave time for the speaker on short takes.
    reveal = min(float((sc.get("photoCue") or {}).get("seconds", 0)), max(0, dur - 0.5))
    enable = f":enable='gte(t,{reveal:.3f})'" if reveal > 0 else ""
    spf = f"setpts=(PTS-STARTPTS)/{sp:.4f}," if sp != 1 else ""
    height = float(sc.get("height") or style["person"]["height"])
    ch = int(round(H * height / 2)) * 2
    cw = int(round(ch * sw / sh / 2)) * 2
    side = sc.get("side") or style["person"]["side"]
    nudge = sc.get("nudge") or {}
    x_to = side_x(side, W, cw, k) + float(nudge.get("x") or 0) * W
    y0 = H - ch + 30 * k + float(nudge.get("y") or 0) * H
    # crop: cut the clip's edges off; what is left stays where it was in the full frame
    crop = sc.get("crop") or {}
    cl, ct, cr, cb = (min(0.45, max(0.0, float(crop.get(k) or 0))) for k in "ltrb")
    kw, kh = max(2, int(round(cw * (1 - cl - cr) / 2)) * 2), max(2, int(round(ch * (1 - ct - cb) / 2)) * 2)
    kx, ky = int(round(cw * cl)), int(round(ch * ct))
    cropf = f"crop={kw}:{kh}:{kx}:{ky}," if (cl or ct or cr or cb) else ""
    # rotation (degrees, + = clockwise) about the centre of the visible clip; keyframes can change it (key "r")
    rot0 = min(30.0, max(-30.0, float(sc.get("rot") or 0)))
    kf = K.norm(sc.get("keys"))
    rmax = math.radians(max([abs(rot0)] + [abs(kk["r"]) for kk in kf if kk["r"] is not None])) + 0.1  # + motion / drag tilt
    pad = turn_pad(kw, kh, rmax)
    dx, dy, rot = motion_exprs(style.get("motion", "handheld"), k, sc.get("motionSeed", idx))
    drag = style.get("transition") == "drag" and prev_side is not None and prev_side["side"] != side
    if drag:
        x_from = prev_side["x"]
        P = P_side = drag_progress()
        PC = f"min({P},1)"
        x_expr = f"{x_from:.1f}+({x_to - x_from:.1f})*{P}"
        lift = f"({55 * k:.1f}*sin(PI*{PC}))"
        rot = f"{rot}+({0.035 if x_to > x_from else -0.035}*sin(PI*{PC}))"
    else:
        x_expr, lift = f"{x_to:.1f}", "0"

    inputs, bgf = bg_filter(sc, style, W, H, fps, workdir, idx)
    seek = ["-ss", f"{t0:.3f}"] + (["-to", f"{float(t1):.3f}"] if t1 else [])
    inputs += [*seek, "-i", clip, *seek, "-i", alpha]

    m = MASKS.get(style.get("mask", "phone"))
    if m:
        f, noise, sigma, thr, gain, lag = m
        mw, mh = max(8, int(round(sw * f))), max(8, int(round(sh * f)))
        maskf = (f"[2:v]{spf}format=gray,scale={mw}:{mh}:flags=area,noise=alls={noise}:allf=t,scale={sw}:{sh}:flags=bilinear,"
                 f"gblur=sigma={sigma * sh / 854:.2f},lut=y='clip((val-{thr})*{gain},0,255)',tpad=start={lag}:start_mode=clone[a]")
    else:
        maskf = f"[2:v]{spf}format=gray[a]"
    x_end = x_to
    if not kf:
        person = (f"[1:v]{spf}{color}format=rgb24[f];[f][a]alphamerge,{speaker_flip(sc)}scale={cw}:{ch}:flags=bilinear,format=rgba,{cropf}"
                  f"rotate=a='{rot}+({math.radians(rot0):.5f})':c=black@0:ow=iw+{2 * pad}:oh=ih+{2 * pad}[p]")
        over = f"[bg][p]overlay=x='{x_expr}+{kx}+{dx}-{pad}':y='{y0 + ky:.1f}+{dy}-{lift}-{pad}':eval=frame:shortest=1{enable}[ov]"
    else:
        # keyframes: position and size change over time (keys.py). The person is cut out at the largest size, then
        # scaled per frame; the overlay places her centre, so rotation and size changes stay centred.
        base = {"x": float(nudge.get("x") or 0), "y": float(nudge.get("y") or 0), "h": height, "r": rot0}
        segs = K.segments(base, kf)
        P = [K.progress_expr(g) for g in segs]
        hmax = max([height] + [g["b"]["h"] for g in segs])
        chm = int(round(H * hmax / 2)) * 2
        cwm = int(round(chm * sw / sh / 2)) * 2
        kwm, khm = max(2, int(round(cwm * (1 - cl - cr) / 2)) * 2), max(2, int(round(chm * (1 - ct - cb) / 2)) * 2)
        cropm = f"crop={kwm}:{khm}:{int(round(cwm * cl))}:{int(round(chm * ct))}," if (cl or ct or cr or cb) else ""
        padm = turn_pad(kwm, khm, rmax)
        hx = K.value_expr(base, segs, P, "h")
        chx = f"({H}*{hx})"
        cwx = f"({chx}*{sw / sh:.6f})"
        sidex = {"left": f"({-30 * k:.2f})", "center": f"(({W}-{cwx})/2)"}.get(side, f"({W}-{cwx}+{30 * k:.2f})")
        xx = f"({sidex}+{K.value_expr(base, segs, P, 'x')}*{W})"
        if drag:  # the side-change drag still starts the scene
            xx = f"({xx}+({x_from - x_to:.1f})*(1-{P_side}))"
        klift, ktilt = K.lift_tilt_exprs(segs, P, W, H, k)
        rot = f"{rot}+{K.value_expr(base, segs, P, 'r')}*{math.pi / 180:.7f}"  # scene rotation + rotation keyframes
        cx = f"({xx}+{cwx}*{cl + (1 - cl - cr) / 2:.5f}+{dx})"
        cy = f"({H}-{chx}+{30 * k:.2f}+{K.value_expr(base, segs, P, 'y')}*{H}+{chx}*{ct + (1 - ct - cb) / 2:.5f}+{dy}-{lift}-{klift})"
        sizes = any(abs(g["b"]["h"] - height) > 1e-4 for g in segs)
        scalef = f",scale=w='max(2,iw*{hx}/{hmax:.5f})':h='max(2,ih*{hx}/{hmax:.5f})':eval=frame" if sizes else ""
        person = (f"[1:v]{spf}{color}format=rgb24[f];[f][a]alphamerge,{speaker_flip(sc)}scale={cwm}:{chm}:flags=bilinear,format=rgba,{cropm}"
                  f"rotate=a='{rot}+{ktilt}':c=black@0:ow=iw+{2 * padm}:oh=ih+{2 * padm}{scalef}[p]")
        over = f"[bg][p]overlay=x='{cx}-w/2':y='{cy}-h/2':eval=frame:shortest=1{enable}[ov]"
        last = segs[-1]["b"]
        che = int(round(H * last["h"] / 2)) * 2
        x_end = side_x(side, W, int(round(che * sw / sh / 2)) * 2, k) + last["x"] * W
    solo, chain, n = F.solo(sc, dur), "[ov]", 3
    if solo:  # layout mix: only the person, full frame, for a few seconds (hard cuts)
        f, move = F.frame(sc), MOTIONS.get(style.get("motion", "handheld"), MOTIONS["handheld"])
        Sw, Sh = F.cover(sw, sh, W, H)
        shake = ("0", "0", "0") if style.get("motion") == "none" else (dx, dy, motion_exprs(style.get("motion", "handheld"), k, sc.get("motionSeed", idx))[2])
        look = F.view(Sw, Sh, W, H, fps, f["x"], f["y"], F.zoom_expr(f, f"(on/{fps})"), F.overscan(move, W, H), shake)
        inputs += [*seek, "-i", clip]
        over += (f";[3:v]{spf}fps={fps},{color}{speaker_flip(sc)}scale={Sw}:{Sh}:flags=lanczos,setsar=1,format=yuv420p,{look}[solo];"
                 f"[ov][solo]overlay=0:0:enable='gte(t,{solo[0]:.3f})*lt(t,{solo[1]:.3f})'[ovs]")
        chain, n = "[ovs]", 4
    cap = style["captions"]
    lines = scene_lines(sc, cap, t0, t1, sp)
    cin, cparts, chain = caption_overlays(lines, cap, sc, W, workdir, idx, chain, n)
    tin, tparts, chain = text_overlays(scene_texts(sc), cap, W, H, dur, workdir, idx, chain, n + len(cin) // 2)
    inputs += cin + tin
    eparts, chain = enter_filters(sc, W, H, chain, idx)
    vparts = [over] + cparts + tparts + eparts
    vchain = ";".join(vparts) + f";{chain}fps={fps},{OUT_COLOR}[v]"
    achain = voice_chain(sc, style, sp, dur, 1)
    fc = ";".join([bgf, maskf, person, vchain, achain])
    fc_path = os.path.join(workdir, f"scene{idx}.fc")
    with open(fc_path, "w") as fh:
        fh.write(fc)
    out = encode_scene(inputs, fc_path, workdir, idx, quality, fps, dur, log)
    return out, {"side": side, "x": x_end}, lines


# ---------------- whole project ----------------
def finish_audio(joined, out, style, workdir, music_path=None, quality="final", log=None, sfx_events=None):
    """Room sound on the voice, room tone, phone-mic EQ, optional music bed (from musicStart), sound effects,
    loudness; video stream copied."""
    a = style["audio"]
    preset = a.get("room", "room")
    # voice pitch shift in semitones, same length, formants kept so the voice still sounds natural
    shift = float(a.get("pitchShift") or 0)
    pf = ["-af", f"rubberband=pitch={2 ** (shift / 12):.5f}:formant=preserved:pitchq=quality"] if abs(shift) >= 0.05 else []
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", joined, "-vn", "-ac", "1", "-ar", "48000", *pf, "-f", "f32le", "-"], capture_output=True).stdout
    x = np.frombuffer(raw, np.float32)
    total = len(x) / 48000
    voice = os.path.join(workdir, "voice.f32")
    if preset in room.PRESETS:
        room.apply(x, preset, a.get("roomSize"), a.get("roomWet"), a.get("roomSeed", 5)).tofile(voice)
    else:
        x.tofile(voice)
    eq = {"room": ("140", "10000", "0.06"), "strong": ("170", "8500", "0.1")}.get(preset)
    tilt = float(a.get("eqTilt") or 0)
    tiltf = f",treble=g={tilt:.1f}:f=3000:t=s:w=0.7" if abs(tilt) >= 0.1 else ""
    inputs = ["-i", joined, "-f", "f32le", "-ar", "48000", "-ac", "1", "-i", voice]
    parts = []
    if eq:
        hp, lp, tone = eq
        # room-tone level follows the room amount when it is set
        if a.get("roomWet") is not None:
            tone = f"{float(tone) * (0.5 + float(a['roomWet'])):.3f}"
        inputs += ["-f", "lavfi", "-t", f"{total + 1:.2f}", "-i", f"anoisesrc=c=pink:r=48000:a=0.02:seed={9 + int(a.get('roomSeed', 5))}"]
        parts.append(f"[1:a]highpass=f={hp},equalizer=f=300:t=q:w=1:g=-3,equalizer=f=2800:t=q:w=1.2:g=2.5,lowpass=f={lp}{tiltf}[vo]")
        parts.append(f"[2:a]lowpass=f=600,highpass=f=60,volume={tone}[rt]")
        mix = ["[vo]", "[rt]"]
    else:
        parts.append(f"[1:a]anull{tiltf}[vo]")
        mix = ["[vo]"]
    if music_path:
        mi = len([i for i in inputs if i == "-i"])
        start = max(0.0, float(a.get("musicStart") or 0))
        inputs += ["-stream_loop", "-1", "-i", music_path]
        vol = 10 ** (float(a.get("musicVolume", -18)) / 20)
        fade_in = "afade=t=in:d=0.6," if start > 0 else ""
        parts.append(f"[{mi}:a]aresample=48000,aformat=channel_layouts=mono,atrim=start={start:.3f},asetpts=PTS-STARTPTS,"
                     f"atrim=0:{total:.3f},{fade_in}volume={vol:.4f},"
                     f"afade=t=out:st={max(0, total - 1.5):.3f}:d=1.5[mu]")
        mix.append("[mu]")
    fx = a.get("sfx") or {}
    if fx.get("on") and sfx_events:
        path = os.path.join(workdir, "sfx.f32")
        sfx.track(total, sfx_events, fx.get("seed", 1), fx.get("volume", -20)).tofile(path)
        si = len([i for i in inputs if i == "-i"])
        inputs += ["-f", "f32le", "-ar", "48000", "-ac", "1", "-i", path]
        parts.append(f"[{si}:a]atrim=0:{total:.3f}[fx]")
        mix.append("[fx]")
    lufs = float(a.get("loudness", -14))
    parts.append(f"{''.join(mix)}amix=inputs={len(mix)}:normalize=0:duration=first,loudnorm=I={lufs}:TP=-1.5:LRA=9,aresample=48000[a]")
    fc = os.path.join(workdir, "audio.fc")
    with open(fc, "w") as fh:
        fh.write(";".join(parts))
    run([FFMPEG, "-v", "error", "-y", *inputs, "-/filter_complex", fc, "-map", "0:v", "-map", "[a]", "-c:v", "copy",
         "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-movflags", "+faststart", out], log)


def scene_seconds(sc):
    """Length of a scene in the video (same sums as scene_still / scene_video)."""
    if not sc.get("clip_path"):
        return min(60.0, max(0.5, float(sc.get("dur") or 3)))
    trim = sc.get("trim") or {}
    return (float(trim.get("end") or sc["clip_duration"]) - float(trim.get("start") or 0)) / min(2.0, max(0.5, float(sc.get("speed") or 1)))


def rate_cap(seconds):
    """Highest video bit rate (kbit/s) that keeps a video of this length under MAX_FILE. 20 Mbit/s = no real limit for our
    videos (they average 4-5); it starts to matter above about 2 minutes."""
    return int(min(20000, max(800, MAX_FILE * 8 / 1000 / max(1, seconds) - 200)))


def render(spec, scenes, workdir, out, quality="final", music_path=None, log=None, progress=None):
    """scenes: resolved scene dicts (see scene_video). Returns facts about the output."""
    style = merged_style(spec)
    W, H = FORMATS.get(spec.get("format", "9:16"), FORMATS["9:16"])
    fps = int(spec.get("fps") or 60)
    if quality == "preview":
        W, H, fps = W // 4 * 2, H // 4 * 2, 30  # even sizes (4:5 is 1350 high)
        enc_q = "preview"
    else:
        preset = style.get("size") if style.get("size") in SIZES else "max"
        share, crf = SIZES[preset]
        W, H = int(round(W * share / 2)) * 2, int(round(H * share / 2)) * 2
        enc_q = f"final:{crf}:{rate_cap(sum(map(scene_seconds, scenes)))}"
    os.makedirs(workdir, exist_ok=True)
    parts, prev, all_lines, durs = [], None, [], []
    for i, sc in enumerate(scenes):
        if progress:
            progress(i / (len(scenes) + 1), f"scene {i + 1}/{len(scenes)}")
        p, prev, lines = scene_video(sc, style, W, H, fps, enc_q, workdir, i, prev, log)
        parts.append(p)
        all_lines.append(lines)
        d = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p], capture_output=True).stdout
        durs.append(float(d.decode().strip() or 0))
    lst = os.path.join(workdir, "parts.txt")
    with open(lst, "w") as fh:
        fh.write("".join(f"file '{p}'\n" for p in parts))
    joined = os.path.join(workdir, "joined.mp4")
    run([FFMPEG, "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", joined], log)
    if progress:
        progress(len(scenes) / (len(scenes) + 1), "audio")
    fx = style["audio"].get("sfx") or {}
    evs = sfx.events(durs, [sc.get("texts") for sc in scenes], fx.get("kinds") or [], [sc.get("enter") for sc in scenes]) if fx.get("on") else None
    finish_audio(joined, out, style, workdir, music_path, quality, log, evs)
    info = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], capture_output=True).stdout
    return {"width": W, "height": H, "fps": fps, "duration": round(float(info.decode().strip() or 0), 3), "captions": all_lines,
            **({} if quality == "preview" else {"preset": preset})}
