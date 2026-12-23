#!/usr/bin/env python3
"""Green Screen render node.

Polls the Green Screen server (GS_URL) for jobs, one at a time:
  prepare  an uploaded asset: probe, thumbnails; videos also RIFE 60 fps, person matte, cutout frame, transcript
  render   a project: every scene composed, joined, room sound, uploaded as out/<job>.mp4

Without the server:  ./run.sh local SPEC.json OUT.mp4 [--preview]
  (scene "clip"/"background"/style.audio.music are local file paths there)
"""
import hashlib
import json
import os
import platform
import shutil
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import compose  # noqa: E402
import pipeline  # noqa: E402
import settings  # noqa: E402
from media import media_info  # noqa: E402

BASE = os.environ.get("GS_URL", "").rstrip("/")
TOKEN_FILE = os.environ.get("GS_WORKER_TOKEN_FILE", os.path.join(settings.CONFIG, "worker.token"))
NAME = os.environ.get("GS_WORKER_NAME", platform.node() or "render-node")
PART = 50 * 1024 * 1024


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


# ---------------- HTTP ----------------
def token():
    with open(TOKEN_FILE) as fh:
        return fh.read().strip()


def call(method, path, body=None, data=None, headers=None, timeout=120):
    h = {"Authorization": f"Bearer {token()}", "User-Agent": f"greenscreen-worker/{NAME}"}
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {path}: {e.code} {e.read()[:300].decode('utf-8', 'replace')}") from None
    return json.loads(raw) if raw[:1] in (b"{", b"[") else raw


def fetch(key, dest):
    req = urllib.request.Request(f"{BASE}/media/{key}", headers={"Authorization": f"Bearer {token()}", "User-Agent": "greenscreen-worker"})
    with urllib.request.urlopen(req, timeout=600) as r, open(dest, "wb") as fh:
        shutil.copyfileobj(r, fh, 1024 * 1024)


def upload(path, key, ctype):
    size = os.path.getsize(path)
    if size <= 90 * 1024 * 1024:
        with open(path, "rb") as fh:
            call("PUT", f"/api/worker/files?key={urllib.parse.quote(key)}", data=fh,
                 headers={"Content-Type": ctype, "Content-Length": str(size)}, timeout=900)
        return key
    up = call("POST", "/api/uploads", {"key": key, "type": ctype})
    parts = []
    with open(path, "rb") as fh:
        n = 1
        while True:
            chunk = fh.read(PART)
            if not chunk:
                break
            r = call("PUT", f"/api/uploads/{up['upload_id']}/{n}?key={urllib.parse.quote(key)}", data=chunk,
                     headers={"Content-Type": "application/octet-stream"}, timeout=900)
            parts.append({"part": n, "etag": r["etag"]})
            n += 1
    call("POST", f"/api/uploads/{up['upload_id']}/complete", {"key": key, "parts": parts})
    return key



# ---------------- jobs ----------------
class Cancelled(Exception):
    pass


class Reporter:
    def __init__(self, job_id):
        self.id, self.last = job_id, 0.0

    def __call__(self, frac, msg=""):
        now = time.time()
        if now - self.last < 3 and frac < 1:
            return
        self.last = now
        try:
            r = call("POST", f"/api/worker/jobs/{self.id}/progress", {"progress": round(max(0.0, min(1.0, frac)), 3), "message": msg})
        except Exception as e:  # progress is best effort
            log(f"progress failed: {e}")
            return
        if isinstance(r, dict) and r.get("cancelled"):
            raise Cancelled("cancelled")


def do_prepare(job):
    a = job["asset"]
    rep = Reporter(job["id"])
    upd = pipeline.prepare(a, fetch, upload, log, rep, rife_on=job.get("params", {}).get("rife", True))
    return {"asset": upd}


def resolve_scenes(spec, assets, rep, rife_on):
    """Scene dicts for compose: local paths for clip, matte and background, clip facts and words."""
    out = []
    n = len(spec["scenes"])
    for i, sc in enumerate(spec["scenes"]):
        r = dict(sc)
        clip = assets.get(sc.get("clip") or "")
        if sc.get("clip") and not clip:
            raise RuntimeError(f"scene {i + 1}: the talking clip is gone")
        if clip:  # no clip = no person: background + captions only (compose.scene_still)
            src = pipeline.src_path(clip, fetch)
            info = media_info(src)
            if info["kind"] != "video":
                raise RuntimeError(f"scene {i + 1}: the clip is not a video")
            base = i / max(1, n)
            v = pipeline.ensure_variant(clip, info, src, "rife" if rife_on else "plain", log,
                                        lambda f, m="", base=base: rep(0.6 * (base + f / n), f"scene {i + 1}: {m}"))
            r.update({"clip_path": v["clip"], "alpha_path": v["alpha"], "clip_w": v["w"], "clip_h": v["h"],
                      "clip_duration": v["duration"], "clip_audio": v.get("audio", False), "words": (clip.get("meta") or {}).get("words") or []})
        bg = assets.get(sc.get("background") or "")
        if bg:
            meta = bg.get("meta") or {}
            if bg.get("kind") == "image" and meta.get("image_key"):
                p = os.path.join(pipeline.adir(bg["id"]), "image.jpg")
                if not os.path.exists(p):
                    fetch(meta["image_key"], p)
                r.update({"bg_path": p, "bg_kind": "image"})
            else:
                r.update({"bg_path": pipeline.src_path(bg, fetch), "bg_kind": bg.get("kind", "image")})
        out.append(r)
    return out




def do_render(job):
    spec, assets = job["project"]["spec"], job["assets"]
    quality = job.get("quality", "final")
    rep = Reporter(job["id"])
    style = compose.merged_style(spec)
    scenes = resolve_scenes(spec, assets, rep, style.get("rife", True))
    music = None
    mid = (style.get("audio") or {}).get("music")
    if mid and assets.get(mid):
        music = pipeline.src_path(assets[mid], fetch)
    work = os.path.join(pipeline.CACHE, f"job-{job['id']}")
    shutil.rmtree(work, ignore_errors=True)
    out = os.path.join(work, "out.mp4")
    try:
        start = .6
        if spec.get("slideshow"):
            import slides
            photos, archive, scenes = slides.prepare(scenes, spec, work, rep)
            spec = {**spec, "format": "9:16", "fps": 30, "style": {**style, "size": "max"}}
            start = .7
        info = compose.render(spec, scenes, work, out, quality, music, log,
                              lambda f, m="": rep(start + (.95-start) * f, m))
        if spec.get("slideshow") and quality == "final":
            info["slide_keys"] = []
            for n, photo in enumerate(photos, 1):
                rep(.95 + .015*n/len(photos), f"uploading slide {n}/{len(photos)}")
                info["slide_keys"].append(upload(photo, f"out/{job['id']}/{n:02}.jpg", "image/jpeg"))
            info["slides_zip"] = upload(archive, f"out/{job['id']}/slides.zip", "application/zip")
        rep(0.97, "uploading")
        poster = os.path.join(work, "poster.jpg")
        seek = "0" if spec.get("slideshow") else f"{min(1, info['duration'] / 2):.2f}"
        pipeline.run([pipeline.FFMPEG, "-v", "error", "-y", "-ss", seek, "-i", out, "-frames:v", "1", "-vf", "scale=360:-2", poster])
        key = upload(out, f"out/{job['id']}.mp4", "video/mp4")
        pkey = upload(poster, f"out/{job['id']}.jpg", "image/jpeg")
        info.update({"output_key": key, "poster_key": pkey, "size": os.path.getsize(out)})
        return {"result": info}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def loop():
    if not BASE:
        sys.exit("error: set GS_URL to the address of your Green Screen server, e.g. https://greenscreen.example.com")
    if not os.path.exists(TOKEN_FILE):
        sys.exit(f"error: no worker token (gsw_...) in {TOKEN_FILE}")
    has_sf = all(os.path.isfile(os.path.join(settings.FONTS, compose.FONT_FILES[key]))
                 for key in ("sf", "sf-bold", "sf-heavy"))
    log(f"worker {NAME} polling {BASE}")
    idle = 0
    while True:
        try:
            r = call("POST", "/api/worker/claim", {"worker": NAME, "slides": True, "sf": has_sf})
        except Exception as e:
            log(f"claim failed: {e}")
            time.sleep(15)
            continue
        job = r.get("job") if isinstance(r, dict) else None
        if not job:
            idle += 1
            time.sleep(3 if idle < 100 else 6)
            continue
        idle = 0
        t0 = time.time()
        log(f"job {job['id']} {job['kind']}")
        try:
            res = do_prepare(job) if job["kind"] == "prepare" else do_render(job)
            call("POST", f"/api/worker/jobs/{job['id']}/done", {"ok": True, **res, "seconds": round(time.time() - t0, 1)})
            log(f"job {job['id']} done in {time.time() - t0:.0f}s")
        except Exception as e:
            traceback.print_exc()
            try:
                call("POST", f"/api/worker/jobs/{job['id']}/done", {"ok": False, "error": str(e)[:1500]})
            except Exception as e2:
                log(f"could not report failure: {e2}")
        try:
            pipeline.prune()
        except Exception:
            pass


def local(spec_path, out, preview=False):
    """Render a spec whose asset references are local paths (test harness)."""
    with open(spec_path) as fh:
        spec = json.load(fh)
    assets = {}

    def local_asset(path):
        if not path:
            return None
        aid = "local-" + hashlib.sha1(os.path.abspath(path).encode()).hexdigest()[:12]
        info = media_info(path)
        a = {"id": aid, "key": "x" + os.path.splitext(path)[1], "size": os.path.getsize(path), "kind": info["kind"], "meta": info}
        d = pipeline.adir(aid)
        dst = os.path.join(d, "src" + os.path.splitext(path)[1])
        if not os.path.exists(dst):
            shutil.copy(path, dst)
        if info["kind"] == "video":
            import transcribe
            wj = os.path.join(d, "words.json")
            if not os.path.exists(wj):
                with open(wj, "w") as fh:
                    json.dump(transcribe.words(path)[0], fh)
            with open(wj) as fh:
                a["meta"]["words"] = json.load(fh)
        assets[aid] = a
        return aid

    for sc in spec["scenes"]:
        sc["clip"] = local_asset(sc.get("clip"))
        sc["background"] = local_asset(sc.get("background"))
    mus = (spec.get("style") or {}).get("audio", {}).get("music")
    if mus:
        spec["style"]["audio"]["music"] = local_asset(mus)

    def nofetch(key, dest):
        raise RuntimeError("local mode: file missing from cache")

    global fetch
    fetch = nofetch
    style = compose.merged_style(spec)
    scenes = resolve_scenes(spec, assets, lambda f, m="": log(f"{f:.0%} {m}"), style.get("rife", True))
    music = pipeline.src_path(assets[style["audio"]["music"]], fetch) if style["audio"].get("music") else None
    work = os.path.join(pipeline.CACHE, "job-local")
    shutil.rmtree(work, ignore_errors=True)
    if spec.get("slideshow"):
        import slides
        _, archive, scenes = slides.prepare(scenes, spec, work, lambda f, m: log(m))
        spec = {**spec, "format": "9:16", "fps": 30, "style": {**style, "size": "max"}}
        if not preview:
            shutil.copyfile(archive, os.path.splitext(out)[0] + ".zip")
    info = compose.render(spec, scenes, work, out, "preview" if preview else "final", music, log, lambda f, m="": log(f"render {f:.0%} {m}"))
    print(json.dumps({k: v for k, v in info.items() if k != "captions"}))


if __name__ == "__main__":
    if len(sys.argv) >= 4 and sys.argv[1] == "local":
        local(sys.argv[2], sys.argv[3], "--preview" in sys.argv)
    else:
        loop()
