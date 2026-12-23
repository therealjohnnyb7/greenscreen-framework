"""Person matte with Robust Video Matting (ResNet-50): alpha video (ffv1 gray) + one clean RGBA cutout frame."""
import subprocess

import numpy as np
import torch
from PIL import Image

from media import FFMPEG
from settings import device

_model = None


def _load():
    global _model
    if _model is None:
        _model = torch.hub.load("PeterL1n/RobustVideoMatting", "resnet50", trust_repo=True, verbose=False).to(device()).eval()
    return _model


@torch.no_grad()
def matte(src, alpha_out, w, h, fps, cutout_png=None, cutout_at=1.0, progress=None, total=None):
    """Alpha for every frame of `src` (already constant rate). Saves one RGBA frame at `cutout_at` seconds."""
    model = _load()
    ratio = max(0.2, min(1.0, 480 / max(w, h)))
    dec = subprocess.Popen([FFMPEG, "-v", "error", "-i", src, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                           stdout=subprocess.PIPE)
    enc = subprocess.Popen([FFMPEG, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
                            "-c:v", "ffv1", "-level", "3", alpha_out], stdin=subprocess.PIPE)
    rec = [None] * 4
    n = 0
    bbox = None
    cut_i = int(round(cutout_at * fps))
    size = w * h * 3
    while True:
        b = dec.stdout.read(size)
        if len(b) < size:
            break
        rgb = np.frombuffer(b, np.uint8).reshape(h, w, 3)
        x = torch.from_numpy(rgb.copy()).to(device()).permute(2, 0, 1)[None].float() / 255
        _fgr, pha, *rec = model(x, *rec, downsample_ratio=ratio)
        a = (pha[0, 0].clamp(0, 1) * 255).byte().cpu().numpy()
        enc.stdin.write(a.tobytes())
        if cutout_png and (n == cut_i or bbox is None):
            Image.fromarray(np.dstack([rgb, a]), "RGBA").save(cutout_png)
            ys, xs = np.nonzero(a > 128)
            if len(xs):
                bbox = [round(float(xs.min()) / w, 4), round(float(ys.min()) / h, 4), round(float(xs.max() + 1) / w, 4), round(float(ys.max() + 1) / h, 4)]
        n += 1
        if progress and total and n % 60 == 0:
            progress(min(1.0, n / total))
    dec.stdout.close()
    dec.wait()
    enc.stdin.close()
    if enc.wait() != 0:
        raise RuntimeError("alpha encoder failed")
    return {"frames": n, "bbox": bbox}
