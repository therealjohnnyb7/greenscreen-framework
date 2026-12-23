"""RIFE 4.26 frame interpolation, streamed (any length, any size): repair frozen frames, then make a constant-rate clip.

Why: AI talking-head clips are often 24 fps inside a "60 fps" file, and repeat a frame about every 4th frame. That reads
as stutter. A frozen frame is replaced by the RIFE midpoint of its neighbours; every output frame is a RIFE frame at
its exact time. Frames are streamed, so long clips do not fill the RAM.
"""
import math
import os
import subprocess

import numpy as np
import torch
import torch.nn.functional as F
from safetensors.torch import load_file

from ifnet import IFNet, detect_rife_config
from media import FFMPEG
from settings import RIFE_MODEL, device

_model = None


def available():
    return os.path.exists(RIFE_MODEL)


def _dtype():
    return torch.float16 if device().startswith("cuda") else torch.float32


def _load():
    global _model
    if _model is None:
        sd = load_file(RIFE_MODEL)
        sd = {k.replace("module.", "", 1) if k.startswith("module.") else k: v for k, v in sd.items()}
        sd = {k.replace("flownet.", "", 1) if k.startswith("flownet.") else k: v for k, v in sd.items()}
        remap = {}
        for k in sd:
            for i in range(5):
                if k.startswith(f"block{i}."):
                    remap[k] = f"blocks.{i}.{k[len(f'block{i}.'):]}"
        sd = {remap.get(k, k): v for k, v in sd.items() if not k.startswith(("teacher.", "caltime."))}
        head_ch, channels = detect_rife_config(sd)
        m = IFNet(head_ch=head_ch, channels=channels)
        m.load_state_dict(sd)
        _model = m.eval().to(device(), _dtype())
    return _model


def _frames(path, w, h, scale=1):
    """Decoded frames as they are in the file (no duplication to the container rate)."""
    fw, fh = (w // scale, h // scale) if scale > 1 else (w, h)
    vf = ["-vf", f"scale={fw}:{fh}:flags=area"] if scale > 1 else []
    pix = "gray" if scale > 1 else "rgb24"
    ch = 1 if scale > 1 else 3
    p = subprocess.Popen([FFMPEG, "-v", "error", "-i", path, "-fps_mode", "passthrough", *vf, "-f", "rawvideo", "-pix_fmt", pix, "-"],
                         stdout=subprocess.PIPE)
    size = fw * fh * ch
    try:
        while True:
            b = p.stdout.read(size)
            if len(b) < size:
                break
            yield np.frombuffer(b, np.uint8).reshape(fh, fw, ch) if ch > 1 else np.frombuffer(b, np.uint8).reshape(fh, fw)
    finally:
        p.stdout.close()
        p.wait()


def frozen_frames(path, w, h):
    """Indexes of frames that repeat the previous one while the clip moves around them."""
    d = [0.0]
    prev = None
    for f in _frames(path, w, h, scale=8):
        f = f.astype(np.float32)
        if prev is not None:
            d.append(float(np.abs(f - prev).mean()))
        prev = f
    n = len(d)
    out = set()
    for i in range(2, n - 2):
        nb = (d[i - 2] + d[i - 1] + d[i + 1] + d[i + 2]) / 4
        if nb > 1.0 and d[i] < 0.3 * nb:
            out.add(i)
    return out, n


def interpolate(src, out, w, h, src_fps, fps=60, has_audio=True, crf=14, log=None, progress=None):
    """Write `out`: constant `fps`, RIFE frames between the (repaired) source frames, source audio copied in."""
    model = _load()
    frozen, n = frozen_frames(src, w, h)
    if n < 2:
        raise RuntimeError("clip has fewer than 2 frames")
    pw, ph = math.ceil(w / 64) * 64, math.ceil(h / 64) * 64

    def tens(img):
        x = torch.from_numpy(img).to(device()).permute(2, 0, 1)[None].to(_dtype()) / 255
        return F.pad(x, (0, pw - w, 0, ph - h), mode="replicate")

    @torch.no_grad()
    def mid(a, b, t):
        y = model(tens(a), tens(b), timestep=float(t))
        return (y[0, :, :h, :w].clamp(0, 1) * 255).round().byte().permute(1, 2, 0).cpu().numpy()

    def repaired():
        raw = _frames(src, w, h)
        prev, cur = None, next(raw, None)
        i = 0
        for nxt in raw:
            if i in frozen and prev is not None:
                cur = mid(prev, nxt, 0.5)
            yield cur
            prev, cur, i = cur, nxt, i + 1
        if cur is not None:
            yield cur

    n_out = int(round((n - 1) * fps / src_fps)) + 1
    cmd = [FFMPEG, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-"]
    if has_audio:
        cmd += ["-i", src, "-map", "0:v", "-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-ar", "48000"]
    cmd += ["-c:v", "libx264", "-crf", str(crf), "-preset", "fast", "-pix_fmt", "yuv420p", "-shortest", out]
    enc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    frames = repaired()
    f0, f1, i0 = next(frames), next(frames, None), 0
    for k in range(n_out):
        s = k * src_fps / fps
        want = min(int(math.floor(s + 1e-6)), n - 1)
        while i0 < want and f1 is not None:
            f0, f1, i0 = f1, next(frames, None), i0 + 1
        frac = s - i0
        img = f0 if frac < 1e-3 or f1 is None else mid(f0, f1, frac)
        enc.stdin.write(np.ascontiguousarray(img).tobytes())
        if progress and k % 60 == 0:
            progress(k / n_out)
    enc.stdin.close()
    if enc.wait() != 0:
        raise RuntimeError("encoder failed")
    if log:
        log(f"RIFE {n} frames @{src_fps:.2f} -> {n_out} @{fps}, repaired {len(frozen)}")
    return {"frames_in": n, "frames_out": n_out, "repaired": len(frozen)}
