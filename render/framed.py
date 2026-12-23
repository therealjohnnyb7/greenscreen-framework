"""Scene layouts without a cutout (scene.layout). Must match web/src/lib/framed.ts.
full = the clip fills the frame, in its own room; photo = the background fills the frame and only the voice is heard;
card = full + the background as a small rounded picture; mix = green screen, but the clip fills the frame for a few
seconds (scene.solo) and then goes back (drawn in compose.scene_video). No layout = green screen (compose.scene_video)."""
import re

LAYOUTS = ("full", "photo", "card")
FRAME = {"x": 0.5, "y": 0.35, "zoom": 1.0}  # focus of the clip and its size (1 = just fills the frame)
CARD = {"x": 0.45, "y": 0.755, "w": 0.62, "h": 0.19, "s": 0.0, "e": None}  # centre, size (shares of the frame), scene seconds
CARD_RADIUS, CARD_FADE = 36, 0.12  # px at 1080 wide; seconds
PUSH = 0.05  # a full photo grows this much during its scene


def num(v, d, lo, hi):
    try:
        return min(hi, max(lo, float(v)))
    except (TypeError, ValueError):
        return d


def layout(sc):
    """The layout to draw. A camera roll intro shows its photo first, so its card becomes a plain full frame."""
    v = sc.get("layout")
    if v not in LAYOUTS or not sc.get("clip_path"):
        return None
    if v == "card" and (sc.get("photoCue") or not sc.get("bg_path")):
        return "full"
    return v


def solo(sc, dur):
    """mix: (start, end) in scene seconds of the full frame moment; None in other layouts. Same as framed.ts soloOf()."""
    if sc.get("layout") != "mix" or not sc.get("clip_path"):
        return None
    v = sc.get("solo") or {}
    s = num(v.get("s"), 0, 0, dur)
    e = num(v.get("e"), s + min(3.5, dur * 0.5), 0, dur)
    return (s, e) if e - s > 0.05 else None


def frame(sc):
    f = sc.get("frame") or {}
    out = {"x": num(f.get("x"), FRAME["x"], 0, 1), "y": num(f.get("y"), FRAME["y"], 0, 1), "zoom": num(f.get("zoom"), 1, 1, 3)}
    out["cuts"] = sorted(({"t": num(c.get("t"), 0, 0, 36000), "zoom": num(c.get("zoom"), 1, 1, 3)} for c in f.get("cuts") or []), key=lambda c: c["t"])
    return out


def card(sc):
    c = sc.get("card") or {}
    e = c.get("e")
    return {"x": num(c.get("x"), CARD["x"], 0, 1), "y": num(c.get("y"), CARD["y"], 0, 1), "w": num(c.get("w"), CARD["w"], 0.15, 1),
            "h": num(c.get("h"), CARD["h"], 0.08, 0.9), "s": num(c.get("s"), 0, 0, 36000), "e": None if e is None else num(e, 0, 0, 36000)}


def overscan(m, W, H):
    """Extra size that hides the edges while the picture drifts and tilts. m = compose.MOTIONS entry."""
    wander, step, _, tilt, tstep = m
    k, r = W / 1080, tilt + tstep
    mx, my = (22 * wander + 1.5 * step) * k, (16 * wander + 1.2 * step) * k
    return 1 / (1 - 2 * max((mx + r * H / 2) / W, (my + r * W / 2) / H))


def cover(sw, sh, W, H):
    s = max(W / sw, H / sh)
    return max(W, int(round(sw * s / 2)) * 2), max(H, int(round(sh * s / 2)) * 2)


def zoom_expr(f, T):
    e = f"{(f['cuts'][-1] if f['cuts'] else f)['zoom']:.4f}"
    steps = [f["zoom"]] + [c["zoom"] for c in f["cuts"]]
    for c, z in reversed(list(zip(f["cuts"], steps))):
        e = f"if(lt({T},{c['t']:.3f}),{z:.4f},{e})"
    return f"({e})"


def view(Sw, Sh, W, H, fps, fx, fy, zoom, over, motion=("0", "0", "0")):
    """Filter: picture Sw x Sh -> W x H seen at a zoom (expression) around the focus, moved by motion (compose.motion_exprs).
    perspective samples between pixels, so a slow drift of the whole frame stays smooth."""
    T = f"(on/{fps})"
    dx, dy, rot = (re.sub(r"\bt\b", T, e) for e in motion)
    cx, cy = f"({Sw}/2+({fx:.4f}-0.5)*({Sw}-{W}/{zoom}))", f"({Sh}/2+({fy:.4f}-0.5)*({Sh}-{H}/{zoom}))"
    z = f"({zoom}*{over:.5f})"
    pts = []
    for i, (px, py) in enumerate([(0, 0), (Sw, 0), (0, Sh), (Sw, Sh)]):
        u, v = f"({px - W / 2:.1f}-{dx})", f"({py - H / 2:.1f}-{dy})"
        pts += [f"x{i}='{cx}+(cos({rot})*{u}+sin({rot})*{v})/{z}'", f"y{i}='{cy}+(cos({rot})*{v}-sin({rot})*{u})/{z}'"]
    return f"perspective={':'.join(pts)}:interpolation=cubic:sense=source:eval=frame,crop={W}:{H}:0:0"


def rounded_mask(w, h, r, path):
    from PIL import Image, ImageDraw
    m = Image.new("L", (w * 4, h * 4), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, w * 4 - 1, h * 4 - 1), r * 4, fill=255)
    m.resize((w, h), Image.LANCZOS).save(path)
