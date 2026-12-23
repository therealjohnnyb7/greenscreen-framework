"""Find pointing gestures in a talking clip from its person matte (no pose model).

A raised hand shows as the top of the silhouette rising well above the head; pointing to the side shows as the
silhouette stretching sideways at chest height. Returns when it happens and where the fingertip is, in clip
coordinates (0..1 of the clip frame), so the editor/render can place an element there.

Usage (render node):  ./run.sh gesture ASSET_ID   or   ./run.sh gesture MATTE.mkv
"""
import json
import os
import subprocess
import sys

import numpy as np

from media import FFMPEG, FFPROBE
from settings import CACHE

FPS = 15


def matte_frames(path, width=160):
    info = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                           "-of", "csv=p=0", path], capture_output=True, text=True).stdout.strip().split(",")
    w, h = int(info[0]), int(info[1])
    H = int(round(h * width / w / 2) * 2)
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", path, "-vf", f"fps={FPS},scale={width}:{H},format=gray",
                          "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H, width) > 127


def find(masks, min_frames=3):
    """Gesture events: [{kind: up|left|right, t, end, x, y}] (x, y = fingertip, share of the clip frame)."""
    n, H, W = masks.shape
    rows = masks.any(2)
    top = np.array([np.argmax(r) if r.any() else H for r in rows]) / H  # silhouette top (0 = frame top)
    head = np.median(top)  # usual head top: most of a talking clip has the hands down
    band = masks[:, int(H * 0.30):int(H * 0.65), :]  # chest height
    cols = band.any(1)
    left = np.array([np.argmax(c) if c.any() else W for c in cols]) / W
    right = np.array([W - 1 - np.argmax(c[::-1]) if c.any() else 0 for c in cols]) / W
    base_l, base_r = np.median(left), np.median(right)
    events = []

    def runs(flag):
        i = 0
        while i < n:
            if flag[i]:
                j = i
                while j < n and flag[j]:
                    j += 1
                if j - i >= min_frames:
                    yield i, j
                i = j
            else:
                i += 1

    for i, j in runs(top < head - 0.08):
        k = i + int(np.argmin(top[i:j]))
        ys = np.argmax(masks[k].any(1))
        xs = np.nonzero(masks[k][ys])[0]
        events.append({"kind": "up", "t": round(i / FPS, 2), "end": round(j / FPS, 2),
                       "x": round(float(xs.mean()) / W, 3), "y": round(ys / H, 3)})
    for side, arr, base, sign in (("left", left, base_l, -1), ("right", right, base_r, 1)):
        for i, j in runs(sign * (arr - base) > 0.10):
            k = i + int(np.argmax(sign * arr[i:j]))
            col = int(round(arr[k] * W))
            ys = np.nonzero(masks[k][:, max(0, min(W - 1, col))])[0]
            events.append({"kind": side, "t": round(i / FPS, 2), "end": round(j / FPS, 2),
                           "x": round(float(arr[k]), 3), "y": round(float(ys.mean()) / H if len(ys) else 0.45, 3)})
    return sorted(events, key=lambda e: e["t"]), {"head_top": round(float(head), 3), "left": round(float(base_l), 3), "right": round(float(base_r), 3)}


def matte_for(asset):
    d = os.path.join(CACHE, asset)
    for name in ("alpha_rife.mkv", "alpha_plain.mkv"):
        if os.path.exists(os.path.join(d, name)):
            return os.path.join(d, name)
    raise FileNotFoundError(f"no matte for {asset} in {d}")


if __name__ == "__main__":
    arg = sys.argv[1]
    path = arg if os.path.exists(arg) else matte_for(arg)
    events, base = find(matte_frames(path))
    print(json.dumps({"matte": path, "baseline": base, "events": events}))
