import { FORMATS, type Format, type Scene } from "./spec";
export function planLayout(format: Format, scene?: Scene) {
  const [w, h] = FORMATS[format];
  const scale = w / h;
  const bottom = 0.85 - 0.04 * scale;
  const y = bottom - 1 - (30 / 1080) * scale;
  const pose = (height: number, x: number) => {
    const h = Math.min(height, bottom - 0.1 - 0.04 * scale, 0.65);
    const margin = 0.045 + h / 2;
    return { h, x: Math.max(margin - 0.5, Math.min(0.4 - margin, x)), y };
  };
  const base = pose(scene?.height ?? 0.575, scene?.nudge.x ?? -0.05);
  return {
    side: "center" as const,
    height: base.h,
    nudge: { x: base.x, y },
    keys: (scene?.keys ?? []).map((k) => ({ ...k, ...pose(k.h, k.x) })),
    capPos: { x: 0.45, y: 0.72 },
  };
}
