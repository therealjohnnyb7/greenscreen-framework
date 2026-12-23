"""Run with the render node's Python environment from the render directory."""
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageChops, ImageDraw

import compose
import slides


class SlideExportTest(unittest.TestCase):
    def test_sloppy_mask_is_fixed_per_still_and_never_extends_the_matte(self):
        alpha = Image.new("L", (480, 854))
        draw = ImageDraw.Draw(alpha)
        draw.ellipse((54, 60, 420, 523), fill=255)
        draw.rectangle((0, 435, 479, 853), fill=255)
        mask = slides.still_mask(alpha, "sloppy", 1.25)
        self.assertEqual(mask.tobytes(), slides.still_mask(alpha, "sloppy", 1.25).tobytes())
        self.assertNotEqual(mask.tobytes(), slides.still_mask(alpha, "sloppy", 1.43).tobytes())
        self.assertIsNone(ImageChops.subtract(mask, alpha).getbbox())
        self.assertEqual(mask.getpixel((240, 260)), 255)
        bottom = [mask.crop((x, 0, x + 1, 854)).getbbox()[3] for x in (100, 240, 380)]
        self.assertGreater(max(bottom) - min(bottom), 8)
        self.assertLess(max(bottom), 854)
        self.assertEqual(slides.still_mask(alpha, "clean", 1.25).tobytes(), alpha.tobytes())

    def test_no_sticker_or_shadow_in_the_saved_pose(self):
        with tempfile.TemporaryDirectory() as work:
            sc = {"clip_path": "rgb", "alpha_path": "alpha", "clip_duration": 3,
                  "slide": {"at": 1, "x": .5, "y": .5, "width": 504 / 1080},
                  "bg": {"zoom": 1, "x": .5, "y": .5}, "texts": [], "dur": 4}
            alpha = Image.new("L", (480, 854))
            ImageDraw.Draw(alpha).rectangle((100, 80, 380, 795), fill=255)
            style = {"mask": "sloppy", "bgColor": "#008000"}
            with patch.object(slides, "frame", side_effect=[Image.new("RGB", alpha.size, "red"), alpha]):
                _, movie = slides.scene(sc, style, work, 1)
            with Image.open(movie["bg_path"]) as frame:
                # Check the lossless crop right up to the silhouette, before JPEG compression.
                self.assertEqual(frame.getpixel((540, 960)), (255, 0, 0))
                self.assertEqual(frame.getpixel((399, 960)), frame.getpixel((10, 960)))
                self.assertEqual(frame.crop((0, 285, 1080, 1635)).getextrema()[2], (0, 0))

    def test_paired_frames_preserve_order_crop_and_hold(self):
        with tempfile.TemporaryDirectory() as work:
            scenes = []
            for index, color in enumerate(("red", "blue"), 1):
                path = Path(work) / f"{index}.png"
                Image.new("RGB", (800, 450), color).save(path)
                scenes.append({"bg_path": str(path), "bg_kind": "image", "dur": index + .5,
                               "bg": {"zoom": 1.1, "x": .3, "y": .7}, "texts": []})
            photos, archive, movie = slides.prepare(scenes, {"style": compose.DEFAULT_STYLE}, work, lambda *_: None)
            self.assertEqual([frame["dur"] for frame in movie], [1.5, 2.5])
            with zipfile.ZipFile(archive) as bundle:
                self.assertEqual(bundle.namelist(), ["slide-01.jpg", "slide-02.jpg"])
                for i, path in enumerate(photos):
                    self.assertEqual(bundle.read(bundle.namelist()[i]), Path(path).read_bytes())
                    with Image.open(path) as card, Image.open(movie[i]["bg_path"]) as vertical:
                        self.assertEqual(card.size, (1080, 1350))
                        self.assertEqual(vertical.size, (1080, 1920))
                        self.assertGreater(card.getpixel((540, 675))[2 * i], 200)
                        center = vertical.crop((0, 285, 1080, 1635))
                        diff = ImageChops.difference(card, center)
                        self.assertLessEqual(max(high for _, high in diff.getextrema()), 3)

    def test_refuses_partial_or_oversized_carousels(self):
        for n in (0, 1, 11):
            with self.assertRaisesRegex(ValueError, "2–10"):
                slides.prepare([{}] * n, {}, "", lambda *_: None)


if __name__ == "__main__":
    unittest.main()
