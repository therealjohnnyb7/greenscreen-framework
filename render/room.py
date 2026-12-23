"""Small-room sound: convolve the voice with a synthetic room impulse response (early reflections + decaying tail).

ffmpeg 6.1's afir gave silence here, so this is plain numpy/scipy. Presets:
"room" (rt60 0.45 s, wet 0.45) is the default; "strong" is a bigger room.
"""
import numpy as np
from scipy.signal import butter, fftconvolve, sosfilt

PRESETS = {"room": (0.45, 0.45), "strong": (0.6, 0.8)}
SR = 48000


def impulse(rt60, seed=5):
    rng = np.random.default_rng(seed)
    n = int(SR * rt60 * 1.2)
    t = np.arange(n) / SR
    ir = np.zeros(n)
    for d, g in [(3.5, .55), (7, .45), (9.5, .4), (13, .35), (17, .3), (21, .27), (26, .22), (31, .2), (38, .16), (45, .13)]:
        ir[int(d * SR / 1000)] += g * rng.choice([-1, 1])
    tail = rng.standard_normal(n) * np.exp(-6.9 * t / rt60) * (t > 0.008)
    lo = sosfilt(butter(2, 3500, "low", fs=SR, output="sos"), tail)
    keep_hi = np.exp(-t / (rt60 * 0.35))
    ir += (lo * (1 - keep_hi) + tail * keep_hi) * 0.35
    return sosfilt(butter(2, [120, 7000], "band", fs=SR, output="sos"), ir)


def apply(x, preset, rt60=None, wet=None, seed=5):
    """x: mono float32 at 48 kHz. Returns dry + wet (wet at the dry loudness times the preset amount), peak 0.9.
    rt60 / wet override the preset (None = the preset's); seed changes the shape of the reflections."""
    if preset not in PRESETS or len(x) == 0:
        return x
    p_rt60, p_wet = PRESETS[preset]
    rt60 = float(rt60) if rt60 is not None else p_rt60
    wet_gain = float(wet) if wet is not None else p_wet
    x = x.astype(np.float64)
    wet = fftconvolve(x, impulse(rt60, int(seed)))[: len(x)]
    e = np.mean(wet ** 2)
    if e > 0:
        wet *= np.sqrt(np.mean(x ** 2) / e)
    y = x + wet_gain * wet
    peak = np.max(np.abs(y))
    if peak > 0:
        y *= 0.9 / peak
    return y.astype(np.float32)
