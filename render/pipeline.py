"""Asset preparation and the per-clip cache on the render node.

Cache layout (GS_CACHE/<asset id>/):
  src.<ext>          the uploaded file (re-downloaded from R2 when missing)
  v60_<variant>.mp4  constant 60 fps clip: variant "rife" (RIFE) or "plain" (frames repeated)
  alpha_<variant>.mkv  person matte for that clip (ffv1 gray)
  play_<variant>.mp4   small editor playback file: picture on top, matte below (H.264, 30 fps, with sound)
The cache is only a speed-up: everything is rebuilt from the source in R2.
"""
import json
import os
import shutil

import torch
from PIL import Image, ImageOps

import matte
import pets
import rife
import settings
import transcribe
from media import FFMPEG, loudness, media_info, run

CACHE = settings.CACHE
FPS = 60

try:  # HEIC/HEIF photos from iPhones
    from pillow_heif import register_heif_opener
    register_heif_opener()
except ImportError:
    pass


def adir(asset_id):
    d = os.path.join(CACHE, asset_id)
    os.makedirs(d, exist_ok=True)
    return d


def src_path(asset, fetch):
    """Local copy of the uploaded file; `fetch(key, dest)` downloads from R2."""
    ext = os.path.splitext(asset["key"])[1] or ".bin"
    p = os.path.join(adir(asset["id"]), "src" + ext)
    if not os.path.exists(p) or os.path.getsize(p) != int(asset.get("size") or os.path.getsize(p)):
        fetch(asset["key"], p + ".part")
        os.replace(p + ".part", p)
    return p


def prepare(asset, fetch, upload, log, progress, rife_on=True):
    """Probe, thumbnails, and for videos: 60 fps clip, matte, cutout frame, transcript. Returns the asset update."""
    src = src_path(asset, fetch)
    d = adir(asset["id"])
    info = media_info(src)
    upd = {"kind": info["kind"], "meta": {k: v for k, v in info.items() if k != "kind"}}
    if info["kind"] == "image":
        im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
        norm = os.path.join(d, "image.jpg")
        im.thumbnail((3840, 3840))
        im.save(norm, quality=93)
        upd["meta"].update({"w": im.width, "h": im.height})
        th = im.copy()
        th.thumbnail((480, 480))
        tp = os.path.join(d, "thumb.jpg")
        th.save(tp, quality=85)
        upd["meta"]["image_key"] = upload(norm, f"der/{asset['id']}/image.jpg", "image/jpeg")
        upd["meta"]["thumb_key"] = upload(tp, f"der/{asset['id']}/thumb.jpg", "image/jpeg")
        return upd
    if info["kind"] == "audio":
        return upd
    # video
    tp = os.path.join(d, "thumb.jpg")
    run([FFMPEG, "-v", "error", "-y", "-ss", f"{min(1.0, info['duration'] / 3):.2f}", "-i", src, "-frames:v", "1",
         "-vf", "scale=480:480:force_original_aspect_ratio=decrease", tp])
    upd["meta"]["thumb_key"] = upload(tp, f"der/{asset['id']}/thumb.jpg", "image/jpeg")
    progress(0.05, "transcribing")
    words, lang = transcribe.words(src)
    upd["meta"].update({"words": words, "language": lang})
    if info.get("audio"):
        upd["meta"]["lufs"] = loudness(src)
    v = ensure_variant(asset, info, src, "rife" if rife_on else "plain", log, progress)
    upd["meta"]["variants"] = {v["name"]: {"frames": v["frames"], "repaired": v.get("repaired", 0)}}
    if v.get("cutout"):
        upd["meta"]["cutout_key"] = upload(v["cutout"], f"der/{asset['id']}/cutout.png", "image/png")
        upd["meta"]["bbox"] = v.get("bbox")
    progress(0.97, "editor playback file")
    upd["meta"]["play_key"] = upload(play_file(asset, v, log), f"der/{asset['id']}/play.mp4", "video/mp4")
    return upd


def play_file(asset, v, log, width=432):
    """Picture over matte, stacked, so the editor can show the moving cutout in the browser (any browser plays H.264)."""
    p = os.path.join(adir(asset["id"]), f"play_{v['name']}.mp4")
    if os.path.exists(p):
        return p
    w = width
    h = int(round(w * v["h"] / v["w"] / 2)) * 2
    fc = (f"[0:v]scale={w}:{h}:flags=bicubic,fps=30,format=yuv420p[c];"
          f"[1:v]scale={w}:{h}:flags=bicubic,fps=30,format=gray,format=yuv420p[a];[c][a]vstack[v]")
    run([FFMPEG, "-v", "error", "-y", "-i", v["clip"], "-i", v["alpha"], "-filter_complex", fc, "-map", "[v]", "-map", "0:a?",
         "-c:v", "libx264", "-crf", "23", "-preset", "fast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
         "-movflags", "+faststart", "-shortest", p + ".tmp.mp4"], log)
    os.replace(p + ".tmp.mp4", p)
    return p


def ensure_variant(asset, info, src, name, log, progress):
    """60 fps clip + matte for `name` ("rife" | "plain"), built once and cached."""
    if name == "rife" and not rife.available():
        log(f"no RIFE model in {settings.RIFE_MODEL}: frames are repeated, not interpolated")
        name = "plain"
    d = adir(asset["id"])
    clip = os.path.join(d, f"v60_{name}.mp4")
    alpha = os.path.join(d, f"alpha_{name}.mkv")
    facts_p = os.path.join(d, f"v60_{name}.json")
    if os.path.exists(clip) and os.path.exists(alpha) and os.path.exists(facts_p):
        with open(facts_p) as fh:
            facts = json.load(fh)
        if facts.get("pets") != pets.VERSION:  # matte from before pets.py
            add_pets(facts, d, log, progress)
        return facts
    w, h = info["w"] - info["w"] % 2, info["h"] - info["h"] % 2
    facts = {"name": name, "clip": clip, "alpha": alpha, "w": w, "h": h}
    tmp = clip + ".tmp.mp4"
    if name == "rife" and info["fps"] < 50:
        progress(0.15, "RIFE 60 fps")
        r = rife.interpolate(src, tmp, w, h, info["fps"], FPS, info.get("audio", False), log=log,
                             progress=lambda f: progress(0.15 + 0.35 * f, "RIFE 60 fps"))
        facts.update(r)
    else:
        progress(0.15, "60 fps")
        run([FFMPEG, "-v", "error", "-y", "-i", src, "-vf", f"scale={w}:{h},fps={FPS}", "-c:v", "libx264", "-crf", "14", "-preset", "fast",
             "-pix_fmt", "yuv420p", *(["-c:a", "aac", "-b:a", "192k", "-ar", "48000"] if info.get("audio") else ["-an"]), tmp], log)
    os.replace(tmp, clip)
    vi = media_info(clip)
    frames = int(round(vi["duration"] * FPS))
    progress(0.55, "cutting out the person")
    cut = os.path.join(d, f"cutout_{name}.png")
    atmp = alpha + ".tmp.mkv"
    mres = matte.matte(clip, atmp, w, h, FPS, cutout_png=cut, cutout_at=min(1.0, vi["duration"] / 3),
                       progress=lambda f: progress(0.55 + 0.4 * f, "cutting out the person"), total=frames)
    os.replace(atmp, alpha)
    facts.update({"frames": mres["frames"], "bbox": mres["bbox"], "cutout": cut, "duration": vi["duration"], "audio": vi.get("audio", False)})
    add_pets(facts, d, log, progress)
    return facts


def add_pets(facts, d, log, progress):
    """Join a dog or cat to the matte (pets.py), once per clip; saves the facts."""
    progress(0.95, "looking for animals")
    try:
        changed = pets.add(facts["clip"], facts["alpha"], facts["w"], facts["h"], FPS, log=log, progress=lambda f: progress(0.95, "cutting out the animal"))
    except (OSError, torch.cuda.OutOfMemoryError) as e:  # weights not downloaded, GPU full: keep the person matte, try again next time
        log(f"animals skipped: {e}")
        return
    if changed:
        play = os.path.join(d, f"play_{facts['name']}.mp4")
        if os.path.exists(play):
            os.remove(play)
    facts["pets"] = pets.VERSION
    with open(os.path.join(d, f"v60_{facts['name']}.json"), "w") as fh:
        json.dump(facts, fh)


def prune(max_gb=settings.CACHE_GB):
    """Drop the least recently used asset folders when the cache is over `max_gb`."""
    if not os.path.isdir(CACHE):
        return
    dirs = []
    total = 0
    for n in os.listdir(CACHE):
        p = os.path.join(CACHE, n)
        if not os.path.isdir(p) or n.startswith("job"):
            continue
        size = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(p) for f in fs)
        dirs.append((os.path.getmtime(p), size, p))
        total += size
    for _, size, p in sorted(dirs):
        if total < max_gb * 1e9:
            break
        shutil.rmtree(p, ignore_errors=True)
        total -= size
