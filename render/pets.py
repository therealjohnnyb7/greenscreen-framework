"""Add a dog or cat to the person matte. RVM (matte.py) knows people only: an animal in front of the person becomes a hole.

scan() samples the clip with Mask R-CNN; most clips have no animal and stop there. Where one is seen, every frame gets an
animal mask (DeepLabV3 for the shape, Mask R-CNN where motion blur defeats it), joined with the person matte. Holes inside
the joined shape (a microphone or hand between the two) are closed."""
import os
import subprocess

import numpy as np
import torch
import torch.nn.functional as TF
from scipy.ndimage import binary_fill_holes

from media import FFMPEG
from settings import device

VERSION = 1  # stored in the clip facts; raise it to rebuild cached mattes
PETS = (17, 18)  # COCO cat, dog
ANIMALS = tuple(range(16, 26))  # a blurred dog is sometimes called a bear or a sheep


def _models():
    from torchvision.models.detection import MaskRCNN_ResNet50_FPN_V2_Weights, maskrcnn_resnet50_fpn_v2
    from torchvision.models.segmentation import DeepLabV3_ResNet101_Weights, deeplabv3_resnet101
    det = maskrcnn_resnet50_fpn_v2(weights=MaskRCNN_ResNet50_FPN_V2_Weights.DEFAULT, box_detections_per_img=10).to(device()).eval()
    return det, lambda: deeplabv3_resnet101(weights=DeepLabV3_ResNet101_Weights.DEFAULT).to(device()).eval()


def _frames(src, w, h, extra=()):
    p = subprocess.Popen([FFMPEG, "-v", "error", "-i", src, *extra, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    try:
        while len(b := p.stdout.read(w * h * 3)) == w * h * 3:
            yield torch.from_numpy(np.frombuffer(b, np.uint8).reshape(h, w, 3).copy()).to(device()).permute(2, 0, 1)[None].float() / 255
    finally:
        p.stdout.close()
        p.wait()


def _step(x, a, b):
    x = ((x - a) / (b - a)).clamp(0, 1)
    return x * x * (3 - 2 * x)


def _box(x, r):
    return TF.avg_pool2d(TF.pad(x, (r, r, r, r), mode="replicate"), 2 * r + 1, 1)


def _snap(mask, gray, r=6, eps=2e-4):
    """Guided filter: move the soft mask edge onto the edge in the picture (fur)."""
    mi, mp = _box(gray, r), _box(mask, r)
    a = (_box(gray * mask, r) - mi * mp) / (_box(gray * gray, r) - mi * mi + eps)
    return (_box(a, r) * gray + _box(mp - a * mi, r)).clamp(0, 1)


def _seen(out, labels, score):
    return [k for k, (l, s) in enumerate(zip(out["labels"].tolist(), out["scores"].tolist())) if l in labels and s >= score]


@torch.no_grad()
def scan(det, src, w, h, fps):
    """Times (s) at which a dog or cat is clearly visible, sampled 4 times a second."""
    hits = []
    for n, x in enumerate(_frames(src, w, h, ("-vf", "fps=4"))):
        out = det([x[0]])[0]
        if any(float((out["masks"][k] > 0.5).float().mean()) > 0.01 for k in _seen(out, PETS, 0.85)):
            hits.append(n / 4)
    return hits if len(hits) >= 2 else []


@torch.no_grad()
def add(src, alpha, w, h, fps, log=None, progress=None):
    """Join animals to the matte file `alpha` (replaced in place). Returns True when it changed."""
    det, load_seg = _models()
    try:
        hits = scan(det, src, w, h, fps)
        if not hits:
            return False
        near = lambda t: any(abs(t - q) <= 0.6 for q in hits)
        seg = load_seg()
        mean = torch.tensor([.485, .456, .406]).to(device())[None, :, None, None]
        std = torch.tensor([.229, .224, .225]).to(device())[None, :, None, None]
        size = (round(h * 520 / min(w, h)), round(w * 520 / min(w, h)))
        tmp = alpha + ".pets.mkv"
        dec = subprocess.Popen([FFMPEG, "-v", "error", "-i", alpha, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "gray", "-"], stdout=subprocess.PIPE)
        enc = subprocess.Popen([FFMPEG, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
                                "-c:v", "ffv1", "-level", "3", tmp], stdin=subprocess.PIPE)
        prev, count, total = None, 0, max(hits) + 0.6
        for n, x in enumerate(_frames(src, w, h)):
            b = dec.stdout.read(w * h)
            if len(b) < w * h:
                break
            t = n / fps
            if not near(t):
                prev = None
                enc.stdin.write(b)
                continue
            person = torch.from_numpy(np.frombuffer(b, np.uint8).reshape(1, 1, h, w).copy()).to(device()).float() / 255
            z = TF.interpolate(x, size=size, mode="bilinear", antialias=True)
            p = seg((z - mean) / std)["out"].softmax(1)
            soft = TF.interpolate(p[:, [8, 10, 12, 13, 17]].sum(1, keepdim=True), size=(h, w), mode="bilinear")
            out = det([x[0]])[0]
            for k in _seen(out, ANIMALS, 0.6):
                soft = torch.maximum(soft, _step(out["masks"][k][None], 0.45, 0.95))
            # a little memory hides frame-to-frame flicker without a visible trail at 60 fps
            prev = soft if prev is None else 0.6 * soft + 0.4 * prev
            pet = _step(_snap(_step(prev, 0.3, 0.7), x.mean(1, keepdim=True)), 0.25, 0.9)
            a = torch.maximum(person, pet)
            if float(pet.mean()) > 0.005:
                count += 1
                # seams between the two: close narrow gaps, then everything the solid shape encloses (a hand or microphone
                # held in front of the animal); the sides and the bottom of the picture count as closed
                k = 2 * round(min(w, h) / 90) + 1
                a = torch.maximum(a, -TF.max_pool2d(-TF.max_pool2d(a, k, 1, k // 2), k, 1, k // 2))
                s = TF.interpolate(a, scale_factor=0.5, mode="area")[0, 0].cpu().numpy() > 0.92
                box = np.pad(s, ((0, 1), (1, 1)), constant_values=True)
                hole = binary_fill_holes(box)[:-1, 1:-1] & ~s
                if hole.any():
                    f = TF.interpolate(torch.from_numpy(hole).to(device()).float()[None, None], size=(h, w), mode="bilinear")
                    a = torch.maximum(a, _box(TF.max_pool2d(f, 5, 1, 2), 1))
            enc.stdin.write((a[0, 0].clamp(0, 1) * 255).byte().cpu().numpy().tobytes())
            if progress and n % 60 == 0:
                progress(min(1.0, t / total))
        dec.stdout.close()
        dec.wait()
        enc.stdin.close()
        if enc.wait() != 0:
            raise RuntimeError("animal matte encoder failed")
        os.replace(tmp, alpha)
        if log:
            log(f"animal in the clip: added to the matte in {count} frames ({hits[0]:.1f}-{hits[-1]:.1f} s)")
        return True
    finally:
        torch.cuda.empty_cache()
