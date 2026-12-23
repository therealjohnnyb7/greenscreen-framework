"""The worker against a small fake server, and the parts that must work without fonts, models or a server."""
import json
import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

import compose
import media
import pipeline
import rife
import worker


class FakeServer(BaseHTTPRequestHandler):
    seen = {}
    tokens = set()
    files = {}

    def log_message(self, *args):
        pass

    def reply(self, body):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def handle_any(self):
        self.tokens.add(self.headers["authorization"])
        self.seen[f"{self.command} {self.path}"] = self.rfile.read(int(self.headers.get("content-length") or 0))
        self.reply(self.files[self.path] if self.path in self.files else {"ok": True})

    do_GET = do_POST = do_PUT = handle_any


class WorkerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeServer)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        FakeServer.seen, FakeServer.tokens, FakeServer.files = {}, set(), {}
        token = os.path.join(self.dir, "token")
        with open(token, "w") as fh:
            fh.write("gsw_test")
        for target, name, value in ((worker, "BASE", f"http://127.0.0.1:{self.server.server_port}"), (worker, "TOKEN_FILE", token),
                                    (pipeline, "CACHE", os.path.join(self.dir, "cache"))):
            p = patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)

    def test_renders_a_scene_without_a_person_and_uploads_it(self):
        photo = os.path.join(self.dir, "photo.png")
        media.run([media.FFMPEG, "-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x240", "-frames:v", "1", photo])
        with open(photo, "rb") as fh:
            FakeServer.files["/media/src/photo.png"] = fh.read()
        asset = {"id": "photo", "key": "src/photo.png", "size": os.path.getsize(photo), "kind": "image", "meta": {}}
        spec = {"format": "9:16", "scenes": [{"id": "s1", "background": "photo", "dur": 1, "texts": [],
                                              "captions": [{"text": "Your caption", "s": 0, "e": 1}]}]}
        result = worker.do_render({"id": "job1", "quality": "preview", "project": {"spec": spec}, "assets": {"photo": asset}})["result"]
        self.assertEqual((result["width"], result["height"], result["output_key"]), (540, 960, "out/job1.mp4"))
        out = os.path.join(self.dir, "out.mp4")
        with open(out, "wb") as fh:
            fh.write(FakeServer.seen["PUT /api/worker/files?key=out/job1.mp4"])
        info = media.media_info(out)
        self.assertEqual((info["w"], info["h"], info["audio"]), (540, 960, True))
        self.assertAlmostEqual(info["duration"], 1, delta=0.1)
        self.assertIn("PUT /api/worker/files?key=out/job1.jpg", FakeServer.seen)
        self.assertEqual(FakeServer.tokens, {"Bearer gsw_test"})
        self.assertFalse(os.path.exists(os.path.join(pipeline.CACHE, "job-job1")))

    def test_worker_refuses_to_start_without_a_server(self):
        with patch.object(worker, "BASE", ""), self.assertRaisesRegex(SystemExit, "GS_URL"):
            worker.loop()

    def test_captions_work_without_installed_fonts(self):
        with patch.object(compose, "FONTS", self.dir):
            path = compose.caption_png("Your caption", {"size": 58}, 1080, os.path.join(self.dir, "caption.png"))
        self.assertGreater(os.path.getsize(path), 500)

    def test_frames_are_repeated_without_the_rife_model(self):
        clip = os.path.join(self.dir, "clip.mp4")
        media.run([media.FFMPEG, "-v", "error", "-f", "lavfi", "-i", "testsrc=s=128x128:r=24:d=0.5", clip])
        with patch.object(rife, "available", return_value=False), patch.object(pipeline, "add_pets"), \
                patch.object(pipeline.matte, "matte", side_effect=lambda src, out, *a, **k: open(out, "w").close() or {"frames": 30, "bbox": None}):
            facts = pipeline.ensure_variant({"id": "clip"}, media.media_info(clip), clip, "rife", lambda m: None, lambda *a: None)
        self.assertEqual(facts["name"], "plain")
        self.assertAlmostEqual(media.media_info(facts["clip"])["fps"], 60, delta=1)


if __name__ == "__main__":
    unittest.main()
