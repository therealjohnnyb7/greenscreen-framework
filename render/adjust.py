"""Background and speaker colour adjustments for a scene: the same maths as web/src/lib/adjust.ts (the editor preview).

Order: per-channel curve (lut1d, 256 entries) -> saturation (colorchannelmixer, Rec.709 luma) -> blur (gblur) ->
vignette (a black PNG with alpha over the visible background, read with the movie= source so no input is added).
"""
import math
import os

KEYS = ["brightness", "contrast", "saturation", "warmth", "tint", "highlights", "shadows", "blur", "vignette"]
RANGE = {k: (-100, 100) for k in KEYS} | {"blur": (0, 100), "vignette": (0, 100)}


def norm(x):
    out = {}
    for k in KEYS:
        try:
            v = float((x or {}).get(k) or 0)
        except (TypeError, ValueError):
            v = 0.0
        lo, hi = RANGE[k]
        out[k] = int(round(min(hi, max(lo, v))))
    return out


def neutral(a):
    return not any(a[k] for k in KEYS)


def color_on(a):
    return any(a[k] for k in ("brightness", "contrast", "saturation", "warmth", "tint", "highlights", "shadows"))


def curve(a, ch, v):
    W, T, B, C = a["warmth"] / 100, a["tint"] / 100, a["brightness"] / 100, a["contrast"] / 100
    Hh, S = a["highlights"] / 100, a["shadows"] / 100
    gain = 1 + 0.1 * W if ch == 0 else (1 - 0.1 * W if ch == 2 else 1 - 0.08 * T)
    x = max(0.0, v * gain)
    x = math.pow(x, math.pow(2, -0.8 * B))
    x = (x - 0.5) * math.pow(2, 0.9 * C) + 0.5
    x = x + 0.25 * Hh * x * x
    y = 1 - min(1.0, max(0.0, x))
    x = x + 0.25 * S * y * y
    return min(1.0, max(0.0, x))


def write_cube(a, path):
    """1D LUT (.cube, 256 entries) for ffmpeg lut1d; entry i = curve(i/255) rounded to 8 bits like the editor."""
    rows = []
    for i in range(256):
        rows.append(" ".join(f"{round(curve(a, ch, i / 255) * 255) / 255:.6f}" for ch in range(3)))
    with open(path, "w") as fh:
        fh.write("LUT_1D_SIZE 256\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n" + "\n".join(rows) + "\n")
    return path


def mixer(a):
    s = 1 + a["saturation"] / 100
    w = [0.2126, 0.7152, 0.0722]
    m = [[w[c] * (1 - s) + (s if r == c else 0) for c in range(3)] for r in range(3)]
    names = "rgb"
    return "colorchannelmixer=" + ":".join(f"{names[r]}{names[c]}={m[r][c]:.6f}" for r in range(3) for c in range(3))


def blur_sigma(a, W):
    return a["blur"] * 0.3 * W / 1080


def vignette_png(a, w, h, path):
    """Black with alpha = vignetteAlpha (adjust.ts) at each pixel of a w x h area."""
    import numpy as np
    from PIL import Image
    xs = ((np.arange(w) + 0.5) / w) * 2 - 1
    ys = ((np.arange(h) + 0.5) / h) * 2 - 1
    d = np.sqrt(xs[None, :] ** 2 + ys[:, None] ** 2) / math.sqrt(2)
    t = np.clip((d - 0.3) / 0.7, 0, 1)
    alpha = (a["vignette"] / 100) * 0.85 * t * t * (3 - 2 * t)
    rgba = np.zeros((h, w, 4), np.uint8)
    rgba[..., 3] = np.round(alpha * 255).astype(np.uint8)
    Image.fromarray(rgba, "RGBA").save(path)
    return path


def color_filters(a, workdir, tag):
    parts = []
    if color_on(a):
        cube = write_cube(a, os.path.join(workdir, f"adj_{tag}.cube"))
        parts += ["format=rgb24", f"lut1d=file={cube}:interp=nearest"]
        if a["saturation"]:
            parts.append(mixer(a))
    return parts


def chain(a, W, w, h, workdir, tag):
    """Background filters and optional vignette overlay at the visible size."""
    parts = color_filters(a, workdir, tag)
    if a["blur"]:
        parts.append(f"gblur=sigma={blur_sigma(a, W):.3f}")
    vig = None
    if a["vignette"]:
        vig = vignette_png(a, w, h, os.path.join(workdir, f"vig_{tag}.png"))
    return parts, vig
