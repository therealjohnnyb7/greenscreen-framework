"""Paths and device shared by the render node. Every value can be set with an environment variable (see README.md)."""
import os


def _path(name, *default):
    return os.path.expanduser(os.environ.get(name) or os.path.join(*default))


CONFIG = _path("GS_CONFIG", "~", ".config", "greenscreen")
DATA = _path("GS_DATA", "~", ".local", "share", "greenscreen")
CACHE = _path("GS_CACHE", "~", ".cache", "greenscreen")
CACHE_GB = float(os.environ.get("GS_CACHE_GB") or 40)

FONTS = _path("GS_FONTS", DATA, "fonts")
SFX = _path("GS_SFX", DATA, "sfx")
MODELS = os.path.join(DATA, "models")
RIFE_MODEL = _path("GS_RIFE_MODEL", MODELS, "rife_v4.26.safetensors")
SSCD_MODEL = _path("GS_SSCD_MODEL", MODELS, "sscd_disc_mixup.torchscript.pt")


def device():
    """torch device name: GS_DEVICE, else cuda when there is one, else cpu."""
    import torch
    return os.environ.get("GS_DEVICE") or ("cuda" if torch.cuda.is_available() else "cpu")
