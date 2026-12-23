"""Small ffmpeg/ffprobe helpers shared by the render node."""
import json
import os
import re
import subprocess

FFMPEG = os.environ.get("GS_FFMPEG", "ffmpeg")
FFPROBE = os.environ.get("GS_FFPROBE", "ffprobe")


class StepError(RuntimeError):
    pass


def run(cmd, log=None, input_bytes=None):
    """Run a command; raise StepError with the tail of stderr when it fails."""
    if log:
        log(" ".join(str(c) for c in cmd)[:400])
    p = subprocess.run([str(c) for c in cmd], input=input_bytes, capture_output=True)
    if p.returncode != 0:
        tail = p.stderr.decode("utf-8", "replace").strip().splitlines()[-12:]
        raise StepError(f"{os.path.basename(str(cmd[0]))} failed ({p.returncode}): " + " | ".join(tail))
    return p.stdout


def probe(path):
    """Streams and format of a media file (ffprobe JSON)."""
    out = run([FFPROBE, "-v", "error", "-show_streams", "-show_format", "-of", "json", path])
    return json.loads(out or b"{}")


def media_info(path):
    """kind (video|image|audio), size of the first decoded frame (rotation applied), duration, real fps, audio flag."""
    info = probe(path)
    streams = info.get("streams", [])
    fmt = info.get("format", {})
    v = next((s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    dur = float(fmt.get("duration") or 0) or float((v or a or {}).get("duration") or 0)
    still_codecs = {"png", "mjpeg", "webp", "bmp", "tiff", "gif", "jpegls", "heif", "hevc_image", "av1_image"}
    fmt_name = fmt.get("format_name", "")
    is_image = v is not None and (fmt_name in ("image2", "png_pipe", "jpeg_pipe", "webp_pipe", "gif", "bmp_pipe", "tiff_pipe", "heif") or
                                  (v.get("codec_name") in still_codecs and dur < 0.2))
    if v is not None and fmt_name == "gif" and int(v.get("nb_frames") or 0) > 1:
        is_image = False
    if v is None and a is not None:
        return {"kind": "audio", "duration": round(dur, 3), "audio": True}
    if v is None:
        raise StepError("no video, image or audio stream in the file")
    w, h = int(v.get("width") or 0), int(v.get("height") or 0)
    rot = 0
    for sd in v.get("side_data_list", []) or []:
        if "rotation" in sd:
            rot = int(float(sd["rotation"]))
    rot = int(v.get("tags", {}).get("rotate", rot) or rot)
    if abs(rot) % 180 == 90:
        w, h = h, w
    if is_image:
        return {"kind": "image", "w": w, "h": h}
    # real frame rate: count packets (VFR files from AI tools say 60 fps but carry 24)
    n = 0
    try:
        out = run([FFPROBE, "-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", path])
        n = int(out.decode().strip().split(",")[0] or 0)
    except (StepError, ValueError):
        n = 0
    vdur = float(v.get("duration") or dur or 0)
    fps = n / vdur if n and vdur else eval_rate(v.get("avg_frame_rate")) or eval_rate(v.get("r_frame_rate")) or 30.0
    return {"kind": "video", "w": w, "h": h, "duration": round(dur, 3), "fps": round(fps, 3), "frames": n, "audio": a is not None}


VOICE_LUFS = -20.0  # every clip's voice is brought to this level before the scenes are joined (same number in roomAudio.ts)


def loudness(path, start=0.0, end=None):
    """Loudness of the sound in LUFS (speech only: pauses are gated out), or None for silence."""
    cut = ["-ss", f"{start:.3f}"] + (["-t", f"{end - start:.3f}"] if end else [])
    p = subprocess.run([FFMPEG, "-hide_banner", "-nostats", *cut, "-i", path, "-vn", "-af", "ebur128", "-f", "null", "-"], capture_output=True)
    m = re.findall(r"^\s*I:\s*(-?[\d.]+) LUFS", p.stderr.decode("utf-8", "replace"), re.M)
    return float(m[-1]) if m and float(m[-1]) > -55 else None


def voice_gain(lufs):
    """dB that brings a clip at `lufs` to VOICE_LUFS; bounded, so noise in a near-silent clip is not blown up."""
    return 0.0 if lufs is None else max(-14.0, min(14.0, VOICE_LUFS - lufs))


def eval_rate(r):
    try:
        a, b = str(r).split("/")
        return float(a) / float(b) if float(b) else 0.0
    except (ValueError, ZeroDivisionError):
        return 0.0
