"""Check this machine before it renders: ffmpeg, Python packages, device, models, fonts, server settings.
Usage: ./run.sh doctor    (exit code 1 when something required is missing)"""
import importlib
import os
import re
import shutil
import subprocess
import sys

import settings
from media import FFMPEG, FFPROBE

FILTERS = ("rubberband", "loudnorm", "ebur128", "gblur", "lut1d", "perspective", "rgbashift", "alphamerge", "anoisesrc")
ENCODERS = ("libx264", "ffv1", "aac")
failed = False


def report(ok, text, fix="", required=True):
    global failed
    failed |= required and not ok
    print(f"[{'ok' if ok else 'MISSING' if required else 'optional'}] {text}" + (f": {fix}" if fix and not ok else ""))


def output(*cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout


def main():
    report(sys.version_info >= (3, 12), f"Python {sys.version.split()[0]}", "use 3.12 or newer")
    report(bool(shutil.which(FFPROBE)), "ffprobe", "install ffmpeg or set GS_FFPROBE")
    if shutil.which(FFMPEG):
        version = output(FFMPEG, "-version").split("\n")[0]
        major = re.search(r"version n?(\d+)\.", version)
        report(not major or int(major[1]) >= 7, version[:60], "version 7 or newer is needed")
        names = set(re.findall(r"^\s*\S+\s+(\w+)\s", output(FFMPEG, "-hide_banner", "-filters"), re.M))
        for f in FILTERS:
            if f not in names:
                report(False, f"ffmpeg filter {f}", "use an ffmpeg build that has it")
        names = set(re.findall(r"^\s*\S+\s+(\w+)\s", output(FFMPEG, "-hide_banner", "-encoders"), re.M))
        for e in ENCODERS:
            if e not in names:
                report(False, f"ffmpeg encoder {e}", "use an ffmpeg build that has it")
    else:
        report(False, "ffmpeg", "install version 7 or newer, or set GS_FFMPEG")
    for name in ("numpy", "scipy", "PIL", "torch", "torchvision", "safetensors", "faster_whisper"):
        try:
            importlib.import_module(name)
        except Exception as e:
            report(False, f"Python package {name}", str(e)[:200])
    try:
        dev = settings.device()
        report(dev != "cpu", f"device {dev}", "it works, but preparing a clip is very slow without an NVIDIA GPU", required=False)
    except ImportError:
        pass
    report(os.path.exists(settings.RIFE_MODEL), "RIFE model", f"{settings.RIFE_MODEL} (without it frames are repeated, not interpolated)", required=False)
    import compose
    have = [k for k, f in compose.FONT_FILES.items() if os.path.exists(os.path.join(settings.FONTS, f))]
    report(bool(have), f"caption fonts {', '.join(have)}", f"put them in {settings.FONTS} (without them Pillow's own font is used)", required=False)
    report(os.path.exists(os.path.join(settings.SFX, "sfx.json")), "sound effect samples", "sounds are synthesised instead", required=False)
    report(bool(os.environ.get("GS_URL")), "GS_URL", "needed for the worker, not for local renders", required=False)
    import worker
    report(os.path.exists(worker.TOKEN_FILE), "worker token", f"{worker.TOKEN_FILE} (needed for the worker, not for local renders)", required=False)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
