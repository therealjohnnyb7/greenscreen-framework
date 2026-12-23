import type { Mask } from "./spec";
function layer(width: number, height: number) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c.getContext("2d")!;
}
function stillMask(pic: HTMLCanvasElement, look: "phone" | "sloppy", at: number) {
  const { width: w, height: h } = pic;
  const [scale, noise, sigma, threshold, gain] = look === "sloppy" ? [0.046, 50, 2, 45, 2] : [0.075, 28, 3, 55, 2.4];
  const mask = layer(w, h);
  let seed = Math.round(at * 1000);
  const trace = [
    [0, 0],
    [480, 0],
    [480, 397],
    [459, 512],
    [466, 580],
    [450, 663],
    [462, 713],
    [437, 780],
    [361, 793],
    [325, 810],
    [222, 804],
    [135, 830],
    [79, 805],
    [23, 801],
    [12, 731],
    [24, 635],
    [8, 553],
    [16, 491],
    [0, 407],
  ];
  mask.save();
  mask.beginPath();
  for (const [x, y] of trace) mask.lineTo(seed % 2 ? w - x : x, y);
  mask.clip();
  mask.drawImage(pic, 0, 0);
  mask.restore();
  const cols = Math.round(w * scale),
    rows = Math.round(h * scale);
  const grid = layer(cols, rows);
  grid.imageSmoothingQuality = "high";
  grid.drawImage(mask.canvas, 0, 0, cols, rows);
  const cells = grid.getImageData(0, 0, cols, rows);
  for (let i = 3; i < cells.data.length; i += 4) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    cells.data[i] += ((seed >>> 16) % (2 * noise + 1)) - noise;
  }
  grid.putImageData(cells, 0, 0);
  mask.clearRect(0, 0, w, h);
  mask.filter = `blur(${sigma}px)`;
  mask.drawImage(grid.canvas, 0, 0, w, h);
  const matte = mask.getImageData(0, 0, w, h);
  for (let i = 3; i < matte.data.length; i += 4) matte.data[i] = (matte.data[i] - threshold) * gain;
  mask.putImageData(matte, 0, 0);
  return mask.canvas;
}
export function slidePortrait(pic: HTMLImageElement | HTMLCanvasElement, look: Mask, at: number) {
  const p = layer(480, 854);
  const scale = Math.max(480 / pic.width, 854 / pic.height);
  const w = pic.width * scale,
    h = pic.height * scale;
  p.drawImage(pic, (480 - w) / 2, (854 - h) / 2, w, h);
  if (look !== "clean") {
    const matte = stillMask(p.canvas, look, at);
    p.globalCompositeOperation = "destination-in";
    p.drawImage(matte, 0, 0);
  }
  const panel = layer(504, 878);
  panel.drawImage(p.canvas, 12, 12);
  return panel.canvas;
}
