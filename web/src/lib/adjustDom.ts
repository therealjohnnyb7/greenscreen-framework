import { adjustKey, applyColor, isNeutral, vignetteAlpha, type Adjust } from "./adjust";
const done = new Map<string, HTMLCanvasElement>();
export function adjustedImage(im: HTMLImageElement, a: Adjust, blurPx: number): HTMLCanvasElement {
  const key = `${im.src}|${adjustKey(a)}|${Math.round(blurPx * 10)}`;
  const hit = done.get(key);
  if (hit) return hit;
  const w = im.naturalWidth,
    h = im.naturalHeight;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true })!;
  x.drawImage(im, 0, 0);
  if (a.brightness || a.contrast || a.saturation || a.warmth || a.tint || a.highlights || a.shadows) {
    const d = x.getImageData(0, 0, w, h);
    applyColor(d.data, a);
    x.putImageData(d, 0, 0);
  }
  let out = c;
  if (blurPx > 0.05) {
    const o = document.createElement("canvas");
    o.width = w;
    o.height = h;
    const ox = o.getContext("2d")!;
    const pad = Math.ceil(blurPx * 3);
    ox.drawImage(c, -pad, -pad, w + 2 * pad, h + 2 * pad);
    ox.filter = `blur(${blurPx}px)`;
    ox.drawImage(c, 0, 0);
    ox.filter = "none";
    out = o;
  }
  if (done.size > 24) done.delete(done.keys().next().value!);
  done.set(key, out);
  return out;
}
let graded: HTMLCanvasElement | undefined;
export function speakerImage(im: CanvasImageSource, a?: Adjust): CanvasImageSource {
  if (!a || isNeutral(a)) return im;
  if (im instanceof HTMLImageElement) return adjustedImage(im, a, 0);
  if (!(im instanceof HTMLCanvasElement) || !im.width || !im.height) return im;
  const { width, height } = im;
  const out = (graded ??= document.createElement("canvas"));
  if (out.width !== width) out.width = width;
  if (out.height !== height) out.height = height;
  const pixels = im.getContext("2d")!.getImageData(0, 0, width, height);
  applyColor(pixels.data, a);
  out.getContext("2d")!.putImageData(pixels, 0, 0);
  return out;
}
const vigs = new Map<string, HTMLCanvasElement>();
export function vignetteCanvas(a: Adjust, aspect: number): HTMLCanvasElement {
  const w = 180,
    h = Math.max(1, Math.round(180 / aspect));
  const key = `${a.vignette}|${w}x${h}`;
  const hit = vigs.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d")!;
  const d = x.createImageData(w, h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const k = (j * w + i) * 4;
      d.data[k + 3] = Math.round(255 * vignetteAlpha(a, ((i + 0.5) / w) * 2 - 1, ((j + 0.5) / h) * 2 - 1));
    }
  x.putImageData(d, 0, 0);
  if (vigs.size > 12) vigs.delete(vigs.keys().next().value!);
  vigs.set(key, c);
  return c;
}
