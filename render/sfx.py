"""Sound effects made in code (no samples, no licences): whoosh, pop, riser, hit.

Every sound takes a numpy random generator, so another seed gives another variant (pitch, length, colour, envelope).
All sounds are mono float64 at 48 kHz with peak 1.0. track() places them on a timeline for compose.finish_audio().
"""
import json
import math
import os
import wave

import numpy as np

import settings

SR = 48000
KINDS = ("whoosh", "pop", "riser", "hit")


def _svf_bandpass(x, fc, q):
    """Band-pass with a cutoff that moves per sample (state-variable filter, trapezoidal)."""
    g = np.tan(np.pi * np.clip(fc, 20, SR * 0.45) / SR)
    k = 1.0 / q
    a1 = 1.0 / (1.0 + g * (g + k))
    a2 = g * a1
    a3 = g * a2
    out = np.empty_like(x)
    ic1 = ic2 = 0.0
    for n in range(len(x)):
        v3 = x[n] - ic2
        v1 = a1[n] * ic1 + a2[n] * v3
        v2 = ic2 + a2[n] * ic1 + a3[n] * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        out[n] = v1
    return out


def _norm(y):
    p = np.max(np.abs(y)) if len(y) else 0
    return y / p if p > 0 else y


def whoosh(rng):
    """Air rushing past: noise through a band-pass that sweeps up then down; loudest at `peak` share of its length."""
    dur = rng.uniform(0.35, 0.7)
    n = int(SR * dur)
    t = np.linspace(0, 1, n)
    peak = rng.uniform(0.55, 0.75)
    lo, hi = rng.uniform(250, 600), rng.uniform(2500, 6500)
    sweep = np.where(t < peak, t / peak, 1 - (t - peak) / (1 - peak))
    fc = lo * (hi / lo) ** sweep
    noise = rng.standard_normal(n)
    if rng.random() < 0.5:  # pink-ish: darker whoosh
        noise = np.cumsum(noise) * 0.02 + noise * 0.3
    y = _svf_bandpass(noise, fc, rng.uniform(0.8, 1.6))
    env = np.where(t < peak, (t / peak) ** rng.uniform(1.6, 2.6), np.exp(-(t - peak) / (1 - peak) * rng.uniform(3, 6)))
    return _norm(y * env), peak * dur


def pop(rng):
    """Bubble pop / UI click: a short sine with a fast pitch drop and a tiny click."""
    dur = rng.uniform(0.06, 0.12)
    n = int(SR * dur)
    t = np.arange(n) / SR
    f0, f1 = rng.uniform(700, 1400), rng.uniform(180, 400)
    f = f1 + (f0 - f1) * np.exp(-t / rng.uniform(0.008, 0.02))
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / rng.uniform(0.018, 0.035))
    click = rng.standard_normal(n) * np.exp(-t / 0.0015) * rng.uniform(0.15, 0.4)
    return _norm(y + click), 0.0


def riser(rng):
    """Tension into the payoff: noise sweeping up plus a rising tone; ends at its peak."""
    dur = rng.uniform(1.1, 2.0)
    n = int(SR * dur)
    t = np.linspace(0, 1, n)
    fc = rng.uniform(250, 500) * (rng.uniform(5000, 9000) / 400) ** (t ** rng.uniform(1.2, 2.0))
    y = _svf_bandpass(rng.standard_normal(n), fc, rng.uniform(1.0, 2.5))
    f = rng.uniform(150, 260) * 2 ** (t * rng.uniform(1.2, 2.2))
    tone = np.sin(2 * np.pi * np.cumsum(f) / SR) * rng.uniform(0.1, 0.35)
    env = t ** rng.uniform(1.8, 3.0)
    env[-int(SR * 0.012):] *= np.linspace(1, 0, int(SR * 0.012))
    return _norm((y + tone) * env), dur


def hit(rng):
    """Low cinematic thump: a sine falling in pitch with a noise transient."""
    dur = rng.uniform(0.35, 0.7)
    n = int(SR * dur)
    t = np.arange(n) / SR
    f0, f1 = rng.uniform(90, 140), rng.uniform(38, 55)
    f = f1 + (f0 - f1) * np.exp(-t / rng.uniform(0.04, 0.09))
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / rng.uniform(0.12, 0.25))
    snap = _svf_bandpass(rng.standard_normal(n), np.full(n, rng.uniform(1500, 3500)), 0.7) * np.exp(-t / 0.01) * 0.5
    return _norm(body + snap), 0.0


MAKERS = {"whoosh": whoosh, "pop": pop, "riser": riser, "hit": hit}
# level of each kind against the sfx volume (a riser is long and loud, a pop is short)
GAIN = {"whoosh": 1.0, "pop": 0.7, "riser": 0.8, "hit": 1.0}

# ---------------- sample library (optional: a copy of web/public/sfx in GS_SFX) ----------------
# Pools: cut = scene change, whip/flash/glitch/zoom/shake/blur = scene change into that transition, pop = a text
# appears, riser = into the last scene, hit = video start. Must match web/src/lib/sfx.ts (POOLS order, choose()).
POOLS = ["cut", "whip", "flash", "glitch", "zoom", "shake", "blur", "pop", "riser", "hit"]
SYNTH = {"cut": "whoosh", "whip": "whoosh", "blur": "whoosh", "flash": "pop", "glitch": "pop", "pop": "pop",
         "zoom": "hit", "shake": "hit", "hit": "hit", "riser": "riser"}
SFX_DIR = settings.SFX
_lib = None


def library():
    """{"sounds": {name: {file, anchor, end?}}, "pools": {...}, "gain": {...}} or None (then sounds are synthesised)."""
    global _lib
    if _lib is None:
        try:
            with open(os.path.join(SFX_DIR, "sfx.json")) as fh:
                _lib = json.load(fh)
        except OSError:
            _lib = {}
    return _lib or None


def choose(seed, j, pool, names):
    """Same integer rule as sfx.ts choose(): which sample, its speed (pitch) 0.95-1.05 and gain 0.8-1.0."""
    h = (int(seed) * 31 + j * 17 + POOLS.index(pool) * 7) % 1000003
    return names[h % len(names)], 0.95 + ((h // 7) % 11) * 0.01, 0.8 + ((h // 77) % 5) * 0.05


_samples = {}


def sample(name, lib):
    if name not in _samples:
        meta = lib["sounds"][name]
        with wave.open(os.path.join(SFX_DIR, meta["file"])) as w:
            x = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float64) / 32768
        if meta.get("end"):  # end on the hit: cut there with a 25 ms fade
            n = int(meta["end"] * SR)
            x = x[:n].copy()
            f = min(len(x), int(0.025 * SR))
            x[len(x) - f:] *= np.linspace(1, 0, f)
        _samples[name] = (_norm(x), float(meta["anchor"]))
    return _samples[name]


def events(scene_durs, scene_texts, kinds, scene_enters=None):
    """(time s, pool) list. Scene changes (kind whoosh) get the pool of the incoming scene's transition (cut when none),
    a text that appears gets a pop, the last scene (3 or more scenes) a riser that peaks where it starts, the video
    start a hit. Pops near a scene change or another pop are skipped."""
    out, starts, t = [], [], 0.0
    for d in scene_durs:
        starts.append(t)
        t += d
    enters = list(scene_enters or [])
    if "hit" in kinds:
        out.append((0.0, "hit"))
    cuts = starts[1:]
    if "whoosh" in kinds:
        for i, c in enumerate(cuts, 1):
            e = enters[i] if i < len(enters) else "none"
            out.append((c, e if e in POOLS else "cut"))
    if "riser" in kinds and len(starts) >= 3:
        out.append((starts[-1], "riser"))
    if "pop" in kinds:
        for i, texts in enumerate(scene_texts):
            for item in texts or []:
                if not str(item.get("text", "")).strip():
                    continue
                at = starts[i] + float(item.get("s") or 0)
                if at < t and all(abs(at - c) > 0.2 for c in cuts) and all(abs(at - e[0]) > 0.15 for e in out if e[1] == "pop"):
                    out.append((at, "pop"))
    return sorted(out)


def track(total, evs, seed, volume_db):
    """Mono float32 track `total` seconds long with each event's sound placed so its anchor lands on the event time.
    Uses the sample library when it is installed, otherwise the synthesised sounds above."""
    y = np.zeros(int(SR * total) + 1)
    gain = 10 ** (float(volume_db) / 20)
    lib = library()
    for j, (at, pool) in enumerate(evs):
        if lib and lib.get("pools", {}).get(pool):
            name, rate, g = choose(seed, j, pool, lib["pools"][pool])
            x, anchor = sample(name, lib)
            if rate != 1:  # speed (and pitch) change by resampling
                n = max(2, int(len(x) / rate))
                x = np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x)
                anchor /= rate
            s, g = x, g * float(lib.get("gain", {}).get(pool, 1.0))
        else:
            kind = SYNTH.get(pool, pool)
            rng = np.random.default_rng([int(seed), j, KINDS.index(kind)])
            s, anchor = MAKERS[kind](rng)
            g = GAIN[kind] * rng.uniform(0.8, 1.0)
        start = int(round((at - anchor) * SR))
        a, b = max(0, start), min(len(y), start + len(s))
        if b > a:
            y[a:b] += s[a - start:b - start] * g * gain
    return y.astype(np.float32)
