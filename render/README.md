# Render node

A Python process that polls the Green Screen server over HTTP(S), prepares uploads and renders MP4s. It opens no ports. Several nodes can poll the same server.

## Requirements

- Linux x86_64 with Python 3.12 or newer. WSL2 and macOS 14 or newer (Apple silicon, CPU) should work but are untested.
- FFmpeg 7 or newer with ffprobe, libx264 and librubberband on PATH. For a separate build set GS_FFMPEG and GS_FFPROBE.
- An NVIDIA GPU with 8 GB of memory is recommended. The CPU works but is slow: a 2-second clip of 270 x 480 pixels took about 50 seconds to prepare on a 16-thread laptop. Larger clips take longer.
- About 10 GB of disk for Python packages and models, plus up to 40 GB of cache.

## Install

```sh
./render/setup.sh
./render/run.sh doctor
./render/run.sh test
```

`setup.sh` makes `render/.venv`, installs the packages and downloads the RIFE model with a checksum. Select another Python with `PYTHON=python3.12`. Set `GS_DEVICE=cpu` to skip the extra CUDA libraries for faster-whisper. `doctor` lists what is missing. Items marked optional have a fallback.

These downloads happen the first time a video is prepared:

| Model | Purpose | Source |
|---|---|---|
| Robust Video Matting, ResNet-50 | cut out the person | torch.hub, `PeterL1n/RobustVideoMatting` |
| faster-whisper medium | captions | Hugging Face |
| Mask R-CNN and DeepLabV3 | keep cats and dogs in the cutout | torchvision |

## Run

```sh
export GS_URL=https://greenscreen.example.com
./render/run.sh
```

The worker token (`gsw_...`) is read from `~/.config/greenscreen/worker.token`. Make one with `python3 web/tools/greenscreen.py token worker NAME` and put the printed line in the server secret WORKER_TOKENS.

To run it as a user service, put the settings in `~/.config/greenscreen/worker.env`, one `NAME=value` per line, without `export`, `~` or `$HOME`. Correct the ExecStart path in `greenscreen-worker.service`, then:

```sh
mkdir -p ~/.config/systemd/user
cp render/greenscreen-worker.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now greenscreen-worker
journalctl --user -u greenscreen-worker -f
```

To keep it running after you log out: `loginctl enable-linger`.

## Render without a server

```sh
./render/run.sh local spec.json out.mp4 --preview
```

Here `clip`, `background` and `style.audio.music` are file paths:

```json
{"format": "9:16", "scenes": [{"clip": "clip.mp4", "background": "photo.jpg", "side": "right"}]}
```

## Settings

| Variable | Default | Meaning |
|---|---|---|
| GS_URL | none, required | server address |
| GS_WORKER_TOKEN_FILE | `~/.config/greenscreen/worker.token` | token file |
| GS_WORKER_NAME | host name | name shown on jobs |
| GS_DEVICE | cuda if present, else cpu | torch device |
| GS_DATA | `~/.local/share/greenscreen` | folder with `fonts`, `models` and `sfx` |
| GS_FONTS, GS_SFX, GS_RIFE_MODEL, GS_SSCD_MODEL | inside GS_DATA | single overrides |
| GS_CONFIG | `~/.config/greenscreen` | folder with the worker token |
| GS_CACHE | `~/.cache/greenscreen` | prepared clips, safe to delete when the node is stopped |
| GS_CACHE_GB | 40 | cache limit |
| GS_WHISPER_MODEL | medium | faster-whisper model name |
| GS_MAX_FILE_MB | 88 | target limit for the size of long exports |
| GS_FFMPEG, GS_FFPROBE, GS_FPCALC | from PATH | programs |
| GS_VENV | `render/.venv` | Python environment |

## Fonts

No fonts are included. Put files with these exact names in GS_FONTS:

| Caption font | File | Where to get it |
|---|---|---|
| `tiktok` (default) | `TikTokSans-SemiBold.ttf` | [TikTok Sans](https://fonts.google.com/specimen/TikTok+Sans), open licence (OFL) |
| `ig` | `DMSans-SemiBold.ttf` | [DM Sans](https://fonts.google.com/specimen/DM+Sans), open licence (OFL) |
| `igsans` | `InstagramSans-Medium.ttf` | proprietary, only with your own licence |
| `sf`, `sf-bold`, `sf-heavy` | `SF-Pro-Text-Semibold.otf`, `SF-Pro-Display-Bold.otf`, `SF-Pro-Display-Heavy.otf` | proprietary, see Apple's terms |
| emoji at the start of a line | `NotoColorEmoji.ttf` | [Noto Emoji](https://github.com/googlefonts/noto-emoji), open licence (OFL) |

Jobs requesting SF wait for a node with all three SF files. Restart the node after installing them or choose another caption font and queue a new export.

Use the static SemiBold files, not the variable font. A missing font is replaced by another installed one, or by Pillow's own font, and the log says so. To use a different font, change FONT_FILES in `compose.py`.

## Sound effects

Set GS_SFX to a copy of `web/public/sfx` after the web build. Without it the node synthesises its own sounds.

## Similarity check

`run.sh similar A.mp4 B.mp4 [--against OLD.mp4]` scores how alike videos are. `greenscreen.py check` does the same for finished exports. The scores are estimates, not a platform's decision. It needs three extra parts:

1. `render/.venv/bin/python -m pip install -r render/requirements-similar.txt`
2. `fpcalc` from [Chromaprint](https://acoustid.org/chromaprint) on PATH, or GS_FPCALC.
3. The [SSCD model](https://github.com/facebookresearch/sscd-copy-detection) `sscd_disc_mixup.torchscript.pt` in `GS_DATA/models`.

## Third-party code and models

- `ifnet.py` is adapted from ComfyUI under GPL v3. See `GPL-3.0.txt`. Keep the notice if you share this folder.
- Robust Video Matting is GPL v3 and is downloaded, not included.
- Read the licence of every model and font before commercial use.
