#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
venv="${GS_VENV:-$here/.venv}"
models="${GS_DATA:-$HOME/.local/share/greenscreen}/models"
"${PYTHON:-python3}" -c 'import sys; sys.exit(sys.version_info < (3, 12))' || { echo "Python 3.12 or newer is needed: set PYTHON=/path/to/python3.12" >&2; exit 1; }
[[ -x "$venv/bin/python" ]] || "${PYTHON:-python3}" -m venv "$venv"
"$venv/bin/python" -m pip install -r "$here/requirements.txt"
if [[ "$(uname -s)-$(uname -m)" == Linux-x86_64 && "${GS_DEVICE:-}" != cpu ]]; then
  "$venv/bin/python" -m pip install -r "$here/requirements-cuda.txt"
fi
"$venv/bin/python" - "$models/rife_v4.26.safetensors" <<'PY'
import hashlib, os, sys, urllib.request
dest = sys.argv[1]
url = "https://huggingface.co/Comfy-Org/Frame-Interpolation/resolve/main/frame_interpolation/rife_v4.26.safetensors"
want = "151874592c877740e5db11522f4514df569eeafb0a0fcb2696f16e9e8d317c94"
if not os.path.exists(dest):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    urllib.request.urlretrieve(url, dest + ".part")
    with open(dest + ".part", "rb") as fh:
        if hashlib.sha256(fh.read()).hexdigest() != want:
            sys.exit("the RIFE model download does not match its checksum")
    os.replace(dest + ".part", dest)
print("RIFE model:", dest)
PY
mkdir -p "${GS_DATA:-$HOME/.local/share/greenscreen}/fonts"
"$here/run.sh" doctor
