import type { Asset } from "./api";
import { fitLayout } from "./fitLayout";
import { FAMILY } from "./preview";
import type { Cut, Sample } from "./variations";
export async function inspectBackground(asset: Asset): Promise<Sample | undefined> {
  const url = asset.thumb || asset.image;
  if (!url) return;
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0, 32, 32);
  const bytes = ctx.getImageData(0, 0, 32, 32).data;
  let light = 0,
    color = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    const r = bytes[i],
      g = bytes[i + 1],
      b = bytes[i + 2];
    light += (0.21 * r + 0.72 * g + 0.07 * b) / 255;
    color += (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  }
  return { light: light / 1024, color: color / 1024 };
}
export async function loadType() {
  await Promise.all(
    ["tiktok", "igsans", "ig"].map(async (key) => {
      const [weight, family] = FAMILY[key];
      await document.fonts.load(weight + " 48px " + family);
    }),
  );
}
export function fitType(cut: Cut, assets: Map<string, Asset>) {
  const ctx = document.createElement("canvas").getContext("2d")!;
  fitLayout(cut, assets, (font, px, row) => {
    const [weight, family] = FAMILY[font];
    ctx.font = weight + " " + px + "px " + family;
    return ctx.measureText(row).width;
  });
}
