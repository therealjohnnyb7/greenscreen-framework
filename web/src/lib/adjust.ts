export interface Adjust {
  brightness: number;
  contrast: number;
  saturation: number;
  warmth: number;
  tint: number;
  highlights: number;
  shadows: number;
  blur: number;
  vignette: number;
}
export const ADJ_KEYS: (keyof Adjust)[] = [
  "brightness",
  "contrast",
  "saturation",
  "warmth",
  "tint",
  "highlights",
  "shadows",
  "blur",
  "vignette",
];
export const ADJ_RANGE: Record<keyof Adjust, [number, number]> = {
  brightness: [-100, 100],
  contrast: [-100, 100],
  saturation: [-100, 100],
  warmth: [-100, 100],
  tint: [-100, 100],
  highlights: [-100, 100],
  shadows: [-100, 100],
  blur: [0, 100],
  vignette: [0, 100],
};
export const NEUTRAL: Adjust = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
  blur: 0,
  vignette: 0,
};
export function normalizeAdjust(x: any): Adjust {
  const o = { ...NEUTRAL };
  for (const k of ADJ_KEYS) {
    const n = Number(x?.[k]);
    if (Number.isFinite(n)) o[k] = Math.round(Math.min(ADJ_RANGE[k][1], Math.max(ADJ_RANGE[k][0], n)));
  }
  return o;
}
export const isNeutral = (a: Adjust) => ADJ_KEYS.every((k) => !a[k]);
export function speakerSettings(x: unknown): {
  speakerAdjust?: Adjust;
} {
  const a = { ...normalizeAdjust(x), blur: 0, vignette: 0 };
  return isNeutral(a) ? {} : { speakerAdjust: a };
}
export const adjustKey = (a: Adjust) => ADJ_KEYS.map((k) => a[k]).join(",");
export function curve(a: Adjust, ch: number, v: number): number {
  const W = a.warmth / 100,
    T = a.tint / 100,
    B = a.brightness / 100,
    C = a.contrast / 100;
  const Hh = a.highlights / 100,
    S = a.shadows / 100;
  const gain = ch === 0 ? 1 + 0.1 * W : ch === 2 ? 1 - 0.1 * W : 1 - 0.08 * T;
  let x = Math.max(0, v * gain);
  x = Math.pow(x, Math.pow(2, -0.8 * B));
  x = (x - 0.5) * Math.pow(2, 0.9 * C) + 0.5;
  x = x + 0.25 * Hh * x * x;
  const y = 1 - Math.min(1, Math.max(0, x));
  x = x + 0.25 * S * y * y;
  return Math.min(1, Math.max(0, x));
}
export function luts(a: Adjust): Uint8ClampedArray[] {
  return [0, 1, 2].map((ch) => {
    const t = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) t[i] = Math.round(curve(a, ch, i / 255) * 255);
    return t;
  });
}
export function satMatrix(a: Adjust): number[][] {
  const s = 1 + a.saturation / 100,
    w = [0.2126, 0.7152, 0.0722];
  return [0, 1, 2].map((r) => [0, 1, 2].map((c) => w[c] * (1 - s) + (r === c ? s : 0)));
}
export const blurSigma = (a: Adjust) => a.blur * 0.3;
export function vignetteAlpha(a: Adjust, nx: number, ny: number): number {
  if (!a.vignette) return 0;
  const d = Math.sqrt(nx * nx + ny * ny) / Math.SQRT2;
  const t = Math.min(1, Math.max(0, (d - 0.3) / 0.7));
  return (a.vignette / 100) * 0.85 * t * t * (3 - 2 * t);
}
export function applyColor(px: Uint8ClampedArray, a: Adjust) {
  const [lr, lg, lb] = luts(a),
    m = satMatrix(a),
    sat = a.saturation !== 0;
  for (let i = 0; i < px.length; i += 4) {
    const r = lr[px[i]],
      g = lg[px[i + 1]],
      b = lb[px[i + 2]];
    if (sat) {
      px[i] = m[0][0] * r + m[0][1] * g + m[0][2] * b;
      px[i + 1] = m[1][0] * r + m[1][1] * g + m[1][2] * b;
      px[i + 2] = m[2][0] * r + m[2][1] * g + m[2][2] * b;
    } else {
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
    }
  }
}
