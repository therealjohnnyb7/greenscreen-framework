import type { Asset } from "./api";
import { timing, type Spec, type Scene } from "./spec";
async function strip(scene: Scene, url: string, seconds: number) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 8000);
  const wait = (event: string) =>
    new Promise<void>((resolve, reject) => {
      function done(e: Event) {
        video.removeEventListener(event, done);
        video.removeEventListener("error", done);
        abort.signal.removeEventListener("abort", done);
        if (e.type === event) resolve();
        else reject();
      }
      video.addEventListener(event, done);
      video.addEventListener("error", done);
      abort.signal.addEventListener("abort", done);
    });
  try {
    const ready = wait("loadedmetadata");
    video.src = url;
    await ready;
    const canvas = document.createElement("canvas");
    const w = 160,
      h = 240;
    canvas.width = w * 4;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    const scale = Math.min(w / video.videoWidth, h / video.videoHeight);
    const width = video.videoWidth * scale,
      height = video.videoHeight * scale;
    for (const [i, f] of [0.1, 0.35, 0.6, 0.85].entries()) {
      const seek = wait("seeked");
      video.currentTime = scene.trim.start + seconds * scene.speed * f;
      await seek;
      ctx.drawImage(video, i * w + (w - width) / 2, (h - height) / 2, width, height);
    }
    return canvas.toDataURL("image/jpeg", 0.76).split(",")[1];
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    video.removeAttribute("src");
    video.load();
  }
}
const cache = new WeakMap<Spec, (string | null)[]>();
export async function reactionFrames(spec: Spec, assets: Map<string, Asset>) {
  const cached = cache.get(spec);
  if (cached) return cached;
  const { durs } = timing(spec, (id) => assets.get(id || "")?.meta.duration || 0);
  const result: (string | null)[] = [];
  for (let start = 0; start < Math.min(spec.scenes.length, 16); start += 3) {
    await Promise.all(
      spec.scenes.slice(start, Math.min(start + 3, 16)).map(async (scene, j) => {
        const i = start + j,
          url = assets.get(scene.clip || "")?.play;
        result[i] = url && durs[i] ? await strip(scene, url, durs[i]) : null;
      }),
    );
  }
  cache.set(spec, result);
  return result;
}
