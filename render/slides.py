"""One fixed composition per source scene. The vertical movie uses the exact
same foreground, extending the background above and below the feed crop."""
import io
import os
import zipfile

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

import compose
from media import FFMPEG, run

W, H = 1080, 1350


def frame(path, at=0, gray=False):
    data = run([FFMPEG, "-v", "error", "-ss", f"{at:.3f}", "-i", path, "-frames:v", "1",
                "-pix_fmt", "gray" if gray else "rgb24", "-f", "image2pipe", "-vcodec", "png", "-"])
    if not data:
        raise ValueError(f"No frame at {at:.2f}s. Pick an earlier still.")
    return Image.open(io.BytesIO(data)).convert("L" if gray else "RGB")


def still_mask(alpha, look, at):
    """Freeze the video mask's coarse, noisy edge at this still (see slideMask.ts)."""
    params = compose.MASKS.get(look)
    if not params:
        return alpha
    scale, noise, sigma, threshold, gain, _ = params
    # Where the recording stops at the frame, cut around the shoulders and
    # across the shirt by hand. Flip the trace between takes.
    points = [(0, 0), (480, 0), (480, 397), (459, 512), (466, 580), (450, 663),
              (462, 713), (437, 780), (361, 793), (325, 810), (222, 804), (135, 830),
              (79, 805), (23, 801), (12, 731), (24, 635), (8, 553), (16, 491), (0, 407)]
    seed = int(at * 1000 + .5)
    if seed % 2:
        points = [(480 - x, y) for x, y in points]
    shape = Image.new("L", alpha.size)
    ImageDraw.Draw(shape).polygon(points, fill=255)
    grid = ImageChops.darker(alpha, shape).resize(
        tuple(round(n * scale) for n in alpha.size), Image.Resampling.BOX)
    cells = bytearray(grid.tobytes())
    for i, value in enumerate(cells):
        seed = (1664525 * seed + 1013904223) & 0xffffffff
        cells[i] = max(0, min(255, value + (seed >> 16) % (2 * noise + 1) - noise))
    coarse = Image.frombytes("L", grid.size, bytes(cells)).resize(alpha.size, Image.Resampling.BILINEAR)
    coarse = coarse.filter(ImageFilter.GaussianBlur(sigma)).point(lambda n: (n - threshold) * gain)
    # The source wall must never show through at the edge of the hair.
    return ImageChops.multiply(alpha, coarse)


def presenter(sc, look="sloppy"):
    pose = sc["slide"]
    at = min(pose["at"], max(0, sc["clip_duration"] - .05))
    color = frame(sc["clip_path"], at)
    alpha = frame(sc["alpha_path"], at, True)
    portrait = ImageOps.fit(color, (480, 854), Image.Resampling.LANCZOS)
    mask = ImageOps.fit(alpha, portrait.size, Image.Resampling.LANCZOS)
    portrait.putalpha(still_mask(mask, look, at))
    # Keep the 504 x 878 layout box used by the editor and saved poses.
    portrait = ImageOps.expand(portrait, 12, (0, 0, 0, 0))
    w = round(W * pose["width"])
    return portrait.resize((w, round(w * portrait.height / portrait.width)), Image.Resampling.LANCZOS)


def scene(sc, style, folder, index):
    bg = sc["bg"]
    if sc.get("bg_path"):
        photo = frame(sc["bg_path"]) if sc["bg_kind"] == "video" else Image.open(sc["bg_path"]).convert("RGB")
    else:
        photo = Image.new("RGB", (W, H), style["bgColor"])
    zoom = max(1, bg["zoom"])
    def crop(height):
        size = (round(W*zoom), round(height*zoom))
        image = ImageOps.fit(photo, size, Image.Resampling.LANCZOS, centering=(bg["x"], bg["y"]))
        x, y = round((size[0]-W)*bg["x"]), round((size[1]-height)*bg["y"])
        return image.crop((x, y, x+W, y+height)).point(lambda n: int(n*.88))

    card = crop(H)
    if sc.get("clip_path"):
        person = presenter(sc, style.get("mask", "sloppy"))
        x = round(sc["slide"]["x"]*W-person.width/2)
        y = round(sc["slide"]["y"]*H-person.height/2)
        card.paste(person, (x, y), person)
    texts = list(sc["texts"])
    cue = sc.get("photoCue") or {}
    if cue.get("recreated") and cue.get("label") is not False:
        texts.append({"text": "Dramatization", "x": .5, "y": .058, "size": 38, "style": "dark"})
    for n, text in enumerate(texts):
        if not text["text"].strip():
            continue
        path = os.path.join(folder, f"line-{index}-{n}.png")
        compose.caption_png(text["text"], compose.text_cap(text, style["captions"]), W, path)
        label = Image.open(path)
        x, y = round(text["x"]*W-label.width/2), round(text["y"]*H-label.height/2)
        if min(x,y)<0 or x+label.width>W or y+label.height>H:
            raise ValueError(f"Slide {index}: move the text inside the frame or reduce its size.")
        card.paste(label, (x,y), label)
    slide = os.path.join(folder, f"slide-{index:02}.jpg")
    card.save(slide, quality=95, subsampling=0)
    full = crop(1920).filter(ImageFilter.GaussianBlur(38))
    full.paste(card, (0, (1920-H)//2))
    movie = os.path.join(folder, f"vertical-{index}.png")
    full.save(movie, compress_level=1)
    return slide, {"bg_path": movie, "bg_kind": "image", "dur": sc["dur"], "texts": [], "captions": []}


def prepare(scenes, spec, workdir, progress):
    if not 2 <= len(scenes) <= 10:
        raise ValueError("A slideshow needs 2–10 scenes.")
    os.makedirs(workdir, exist_ok=True)
    photos, vertical = [], []
    archive = os.path.join(workdir, "slides.zip")
    with zipfile.ZipFile(archive, "w") as bundle:
        for i, sc in enumerate(scenes, 1):
            progress(.6 + .1*(i-1)/len(scenes), f"slide {i}/{len(scenes)}")
            photo, video = scene(sc, spec["style"], workdir, i)
            bundle.write(photo, os.path.basename(photo))
            photos.append(photo)
            vertical.append(video)
    return photos, archive, vertical
