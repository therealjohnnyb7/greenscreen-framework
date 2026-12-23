"""Keyframes: move / resize the person during a scene. Same maths as web/src/lib/keys.ts (keep them in step).

A keyframe {t, x, y, h, r, ease} says: at scene time t the person is at nudge (x, y) (share of the frame) with height h
(share of the frame height) and rotation r (degrees, + = clockwise; missing = the one before). The move to a keyframe ENDS at its time and lasts DUR[ease] (cut short by the keyframe
before it): "drag" = the awkward finger drag (same curve as the side change, with a small lift and tilt),
"smooth" = ease in/out, "jump" = snaps at t. Before the first keyframe the scene's own nudge/height apply.

value(t) = base + sum_k (key_k - key_{k-1}) * P_k(t), where P_k goes 0 -> 1 over its move (drag overshoots a little).
"""
import math

DUR = {"drag": 0.92, "smooth": 0.6, "jump": 0.0}
DRAG_KEYS = [(0, 0), (0.12, 0), (0.32, 0.55), (0.5, 0.6), (0.66, 1.08), (0.8, 0.96), (0.92, 1.0)]


def norm(keys):
    out = []
    for k in keys or []:
        try:
            out.append({"t": max(0.0, float(k["t"])), "x": float(k.get("x", 0)), "y": float(k.get("y", 0)),
                        "h": min(1.5, max(0.1, float(k.get("h", 0.575)))),
                        "r": None if k.get("r") is None else min(30.0, max(-30.0, float(k["r"]))),
                        "ease": k.get("ease") if k.get("ease") in DUR else "drag"})
        except (KeyError, TypeError, ValueError):
            continue
    return sorted(out, key=lambda k: k["t"])


def segments(base, keys):
    """base = {x, y, h, r}. One move per keyframe: start s, end e, ease, from a, to b."""
    segs, prev, prev_t = [], base, 0.0
    for k in keys:
        s = max(prev_t, k["t"] - DUR[k["ease"]])
        b = {"x": k["x"], "y": k["y"], "h": k["h"], "r": prev["r"] if k.get("r") is None else k["r"]}
        segs.append({"s": s, "e": k["t"], "ease": k["ease"], "a": prev, "b": b})
        prev, prev_t = b, k["t"]
    return segs


# ---- numbers (for the end position and tests) ----
def drag_curve(u):
    tq = math.floor(u * 30) / 30  # steps at 30 Hz like a finger
    for (t0, v0), (t1, v1) in zip(DRAG_KEYS, DRAG_KEYS[1:]):
        if tq < t1:
            return v0 + (v1 - v0) * (tq - t0) / (t1 - t0)
    return 1.0


def progress(seg, t):
    s, e = seg["s"], seg["e"]
    if seg["ease"] == "jump" or e - s < 1e-3:
        return 1.0 if t >= e else 0.0
    if t < s:
        return 0.0
    if t >= e:  # the move always ends exactly on the keyframe
        return 1.0
    if seg["ease"] == "smooth":
        u = min(1.0, (t - s) / (e - s))
        return u * u * (3 - 2 * u)
    return drag_curve((t - s) * DUR["drag"] / (e - s))


def value(base, segs, name, t):
    return base[name] + sum((g["b"][name] - g["a"][name]) * progress(g, t) for g in segs)


# ---- ffmpeg expressions (variable t = scene time) ----
def drag_expr(tv):
    tq = f"(floor(({tv})*30)/30)"
    e = "1"
    for (t0, v0), (t1, v1) in reversed(list(zip(DRAG_KEYS, DRAG_KEYS[1:]))):
        e = f"if(lt({tq},{t1}),{v0}+({v1}-{v0})*({tq}-{t0})/{t1 - t0:.3f},{e})"
    return f"({e})"


def progress_expr(seg):
    s, e = seg["s"], seg["e"]
    if seg["ease"] == "jump" or e - s < 1e-3:
        return f"gte(t,{e:.4f})"
    if seg["ease"] == "smooth":
        u = f"clip((t-{s:.4f})/{e - s:.4f},0,1)"
        return f"({u}*{u}*(3-2*{u}))"
    rate = DUR["drag"] / (e - s)
    return f"if(lt(t,{s:.4f}),0,if(gte(t,{e:.4f}),1,{drag_expr(f'(t-{s:.4f})*{rate:.5f}')}))"


def value_expr(base, segs, P, name):
    return f"({base[name]:.5f}" + "".join(f"+({g['b'][name] - g['a'][name]:.5f})*{p}" for g, p in zip(segs, P)) + ")"


def drag_amount(g, W, H, k):
    """Lift / tilt strength of a drag move: full for a move of 270 px (at 1080 wide) or more."""
    dist = math.hypot((g["b"]["x"] - g["a"]["x"]) * W, (g["b"]["y"] - g["a"]["y"]) * H)
    return min(1.0, dist / (270 * k))


def lift_tilt_exprs(segs, P, W, H, k):
    lift, tilt = [], []
    for g, p in zip(segs, P):
        if g["ease"] != "drag":
            continue
        f = drag_amount(g, W, H, k)
        if f <= 0:
            continue
        sgn = 1 if g["b"]["x"] >= g["a"]["x"] else -1
        lift.append(f"{55 * k * f:.2f}*sin(PI*min({p},1))")
        tilt.append(f"{0.035 * f * sgn:.5f}*sin(PI*min({p},1))")
    return ("(" + "+".join(lift) + ")") if lift else "0", ("(" + "+".join(tilt) + ")") if tilt else "0"
