"""How alike are two videos, through the lenses platforms use for duplicates.

  picture: vPDQ (Meta's video PDQ rule: PDQ hash per second, frames match at Hamming distance <= 31, quality >= 50;
           a video matches at >= 80 % of its frames) and SSCD (Meta's copy-detection model; frame pair cosine >= 0.75
           counts as a copy; mirrored frames are tried too).
  audio:   Chromaprint (AcoustID), tried with the second video sped up or slowed down (time only, and time + pitch) by up
           to 6 %, and with its pitch alone moved by up to 3 semitones (x speed 0.94..1.06), so neither a speed change
           nor a voice pitch shift hides a match.
  words:   the speech, transcribed (faster-whisper): share of 3-word runs the two videos have in common (of the shorter
           one), and the hook (words in the first 3 s) as a word-sequence match. Same script = same video to a reader.

Grade: each signal maps to 0 at its "different video" level and 1 at its "copy" level, times its weight; the video's
grade is the highest of these over every pair it is in (one strong match is enough). FLAG at >= 0.8. The levels and
weights are a starting guess: they are not proven against reach.

Usage:
  ./run.sh similar A.mp4 B.mp4 [C.mp4 ...] [--against OLD.mp4 ...]
  -> one JSON line per pair (new x new, new x old), then one per new video: {video, grade, result PASS|FLAG, signal, vs}
Extra tools (README.md, "Similarity check"): pdqhash, fpcalc (Chromaprint), the SSCD model.
"""
import hashlib
import itertools
import re
from difflib import SequenceMatcher
import json
import os
import subprocess
import sys
from collections import Counter

import numpy as np
from scipy.ndimage import maximum_filter
from scipy.signal import stft

import settings
from media import FFMPEG

FPCALC = os.environ.get("GS_FPCALC", "fpcalc")
CACHE = os.path.join(settings.CACHE, "similar")
FACTORS = [round(0.94 + 0.01 * i, 2) for i in range(13)]  # 0.94 .. 1.06
PITCH = [(st / 2, t) for st in range(-6, 7) if st for t in (0.94, 0.97, 1.0, 1.03, 1.06)]  # -3..3 semitones x speed (cuts can be 3 st, 6 % apart)
HOOK_S = 3.0
VERSION = "v4"  # features cache: bump when features() changes
SR = 11025


def _key(path):
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()[:16]


def frames(path, fps=1, size=512):
    """RGB frames at `fps`, longest side `size` (PPM stream: each image carries its own size)."""
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", path, "-vf", f"fps={fps},scale={size}:{size}:force_original_aspect_ratio=decrease",
                          "-f", "image2pipe", "-c:v", "ppm", "-"], capture_output=True, check=True).stdout
    out, i = [], 0
    while i < len(raw):
        parts, j = [], i
        while len(parts) < 4:  # P6, width, height, maxval
            while raw[j:j + 1].isspace():
                j += 1
            k = j
            while not raw[k:k + 1].isspace():
                k += 1
            parts.append(raw[j:k]); j = k
        j += 1
        w, h = int(parts[1]), int(parts[2])
        out.append(np.frombuffer(raw[j:j + w * h * 3], np.uint8).reshape(h, w, 3))
        i = j + w * h * 3
    return np.stack(out)


def pdq(fr):
    """PDQ hash + quality per frame, with its 8 dihedral variants (mirror / rotations), as Meta's matchers use them."""
    import pdqhash
    out = []
    for f in fr:
        hs, q = pdqhash.compute_dihedral(np.ascontiguousarray(f))
        out.append((np.stack([np.packbits(np.asarray(h).astype(np.uint8)) for h in hs]), q))
    return out


_model = None


def sscd(fr):
    global _model
    import torch
    import torch.nn.functional as F
    dev = settings.device()
    if _model is None:
        _model = torch.jit.load(settings.SSCD_MODEL, map_location=dev).eval()
    mean = torch.tensor([0.485, 0.456, 0.406], device=dev).view(1, 3, 1, 1)
    std = torch.tensor([0.229, 0.224, 0.225], device=dev).view(1, 3, 1, 1)
    outs = {}
    for flip in (False, True):
        x = torch.from_numpy(np.ascontiguousarray(fr[:, :, ::-1] if flip else fr)).to(dev).permute(0, 3, 1, 2).float() / 255
        h, w = x.shape[2:]
        s = 288 / min(h, w)
        x = F.interpolate(x, size=(round(h * s), round(w * s)), mode="bilinear", antialias=True, align_corners=False)
        with torch.no_grad():
            d = torch.cat([_model((x[i:i + 32] - mean) / std) for i in range(0, len(x), 32)])
        outs[flip] = F.normalize(d, dim=1).cpu().numpy()
    return outs


def audio(path, tempo=1.0, mode="time", semis=0.0):
    """Mono 11025 Hz samples, optionally changed in speed: mode time = atempo (same pitch), rate = time + pitch,
    pitch = pitch moved by `semis` semitones at speed `tempo` (rubberband, formants kept, like Vary's voice pitch)."""
    af = "aresample=11025"
    if mode == "pitch":
        af = f"rubberband=pitch={2 ** (semis / 12):.5f}:tempo={tempo:.4f}:formant=preserved," + af
    elif tempo != 1.0:
        af = f"atempo={tempo}," + af if mode == "time" else f"aresample=44100,asetrate={44100 * tempo},{af}"
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", path, "-vn", "-ac", "1", "-af", af, "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


def chroma(x):
    """Chromaprint raw fingerprint (uint32 per ~0.124 s) from samples."""
    import wave
    tmp = os.path.join(CACHE, f"fp{os.getpid()}.wav")
    with wave.open(tmp, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
    out = subprocess.run([FPCALC, "-raw", "-length", "0", tmp], capture_output=True, text=True, check=True).stdout
    os.remove(tmp)
    line = [ln for ln in out.splitlines() if ln.startswith("FINGERPRINT=")][0]
    return np.array([int(v) for v in line[12:].split(",") if v], dtype=np.int64).astype(np.uint32)


def chroma_sim(a, b):
    """Best 1 - bit error rate over time offsets (overlap of at least 10 s)."""
    best = 0.0
    for off in range(-len(b) + 80, len(a) - 80):
        a0, b0 = max(0, off), max(0, -off)
        n = min(len(a) - a0, len(b) - b0)
        if n < 80:
            continue
        x = np.bitwise_xor(a[a0:a0 + n], b[b0:b0 + n])
        ber = np.unpackbits(x.view(np.uint8)).mean()
        best = max(best, 1 - ber)
    return float(best)


def _audio_feat(job):
    path, mode, fac, semis = job
    return (mode, fac, semis), chroma(audio(path, fac, mode, semis))


def tokens(text):
    return re.findall(r"[a-z0-9']+", text.lower().replace("’", "'"))


def transcript(path):
    """Spoken words [(word, start s)] (faster-whisper, the same model as for captions)."""
    from transcribe import words
    ws, _ = words(path)
    return [(t, w["s"]) for w in ws for t in tokens(w["w"])]


def words_sim(a, b, n=3):
    """Share of n-word runs in common, of the shorter transcript (a new hook on the same body still scores high)."""
    sa = {tuple(w for w, _ in a[i:i + n]) for i in range(len(a) - n + 1)}
    sb = {tuple(w for w, _ in b[i:i + n]) for i in range(len(b) - n + 1)}
    return len(sa & sb) / min(len(sa), len(sb)) if sa and sb else 0.0


def hook_sim(a, b):
    """Word-sequence match of the hooks (words that start in the first HOOK_S seconds)."""
    ha = [w for w, t in a if t < HOOK_S]
    hb = [w for w, t in b if t < HOOK_S]
    return SequenceMatcher(None, ha, hb, autojunk=False).ratio() if ha and hb else 0.0


def features(path, pool=None):
    os.makedirs(CACHE, exist_ok=True)
    k = _key(path)
    cp = os.path.join(CACHE, f"{k}.{VERSION}.npz")
    if os.path.exists(cp):
        z = np.load(cp, allow_pickle=True)
        return z["f"].item()
    fr = frames(path)
    sc = sscd(fr)
    feat = {"pdq": pdq(fr), "sscd": sc[False], "sscd_flip": sc[True], "chroma": {}, "words": transcript(path)}
    jobs = [(path, mode, fac, 0.0) for mode in ("time", "rate") for fac in FACTORS if not (mode == "rate" and fac == 1.0)]
    jobs += [(path, "pitch", t, st) for st, t in PITCH]
    for key, ch in (pool.map(_audio_feat, jobs) if pool else map(_audio_feat, jobs)):
        feat["chroma"][key] = ch
    np.savez(cp, f=np.array(feat, dtype=object))
    return feat


def vpdq(a, b, dist=31, quality=50):
    """Meta vPDQ rule: share of A's (and B's) good frames with a frame of the other video within `dist` bits.
    B's frames are tried in all 8 dihedral variants. Also returns the median best distance (0 = same, ~128 = unrelated)."""
    A = np.array([h[0] for h, q in a if q >= quality])
    B = np.array([h for h, q in b if q >= quality])  # (n, 8, 32)
    if not len(A) or not len(B):
        return 0.0, 0.0, 128
    d = np.unpackbits(np.bitwise_xor(A[:, None, None, :], B[None, :, :, :]), axis=3).sum(3).min(2)
    return float((d.min(1) <= dist).mean()), float((d.min(0) <= dist).mean()), int(np.median(d.min(1)))


def compare(fa, fb):
    q, c, med = vpdq(fa["pdq"], fb["pdq"])
    s = np.maximum(fa["sscd"] @ fb["sscd"].T, fa["sscd"] @ fb["sscd_flip"].T)
    a1 = fa["chroma"][("time", 1.0, 0.0)]
    return {
        "vpdq_a_pct": round(100 * q, 1), "vpdq_b_pct": round(100 * c, 1), "pdq_median_dist": med,
        "sscd_mean": round(float(s.max(1).mean()), 3), "sscd_copy_pct": round(100 * float((s.max(1) >= 0.75).mean()), 1),
        "chroma_sim": round(max(chroma_sim(a1, v) for v in fb["chroma"].values()), 3),
        "words_sim": round(words_sim(fa["words"], fb["words"]), 3), "hook_sim": round(hook_sim(fa["words"], fb["words"]), 3),
    }


# Levels per signal: (different-video level, copy level, weight). Typical values: SSCD mean 0.90 for a re-upload, 0.70 for
# the same body with a new hook, 0.60 for another script; Chromaprint 0.91 for a re-upload, 0.60 for another script.
LEVELS = {
    "words_sim": (0.15, 0.60, 1.0),
    "hook_sim": (0.30, 0.80, 1.0),
    "chroma_sim": (0.62, 0.75, 0.9),
    "sscd_mean": (0.55, 0.70, 0.8),
}
FLAG = 0.8


def risk(r):
    """{signal: weighted 0..1.5 score}; 1 x weight = at the copy level."""
    return {k: round(w * min(1.5, max(0.0, (r[k] - lo) / (hi - lo))), 2) for k, (lo, hi, w) in LEVELS.items()}


def verdict(r):
    rk = risk(r)
    top = max(rk, key=rk.get)
    return ("FLAG" if rk[top] >= FLAG else "pass") + f" {rk[top]:.2f}" + (f" ({top})" if rk[top] else "")


if __name__ == "__main__":
    import multiprocessing as mp
    args = sys.argv[1:]
    refs = args[args.index("--against") + 1:] if "--against" in args else []
    paths = args[:args.index("--against")] if refs else args
    with mp.get_context("fork").Pool(min(8, os.cpu_count() or 2)) as pool:
        feats = {p: features(p, pool) for p in paths + refs}
    grade = {os.path.basename(p): (0.0, None, None) for p in paths}
    pairs = list(itertools.combinations(paths, 2)) + [(a, b) for a in paths for b in refs]
    for a, b in pairs:
        r = compare(feats[a], feats[b])
        rk = risk(r)
        top = max(rk, key=rk.get)
        print(json.dumps({"a": os.path.basename(a), "b": os.path.basename(b), **r, "risk": rk, "verdict": verdict(r)}), flush=True)
        for v in (a, b):
            n = os.path.basename(v)
            if n in grade and rk[top] > grade[n][0]:
                grade[n] = (rk[top], top, os.path.basename(b if v == a else a))
    for n, (g, sig, other) in grade.items():
        print(json.dumps({"video": n, "grade": round(g, 2), "result": "FLAG" if g >= FLAG else "PASS", "signal": sig, "vs": other}), flush=True)
