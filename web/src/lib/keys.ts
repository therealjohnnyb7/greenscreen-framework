import type { Ease, Key } from "./spec";
export const DUR: Record<Ease, number> = { drag: 0.92, smooth: 0.6, jump: 0 };
const DRAG_KEYS: [number, number][] = [
  [0, 0],
  [0.12, 0],
  [0.32, 0.55],
  [0.5, 0.6],
  [0.66, 1.08],
  [0.8, 0.96],
  [0.92, 1.0],
];
export function dragCurve(u: number) {
  const tq = Math.floor(u * 30) / 30;
  for (let i = 0; i + 1 < DRAG_KEYS.length; i++) {
    const [t0, v0] = DRAG_KEYS[i],
      [t1, v1] = DRAG_KEYS[i + 1];
    if (tq < t1) return v0 + ((v1 - v0) * (tq - t0)) / (t1 - t0);
  }
  return 1;
}
export interface KState {
  x: number;
  y: number;
  h: number;
  r: number;
}
interface Seg {
  s: number;
  e: number;
  ease: Ease;
  a: KState;
  b: KState;
}
export function segments(base: KState, keys: Key[]): Seg[] {
  const segs: Seg[] = [];
  let prev: KState = base,
    prevT = 0;
  for (const k of [...keys].sort((p, q) => p.t - q.t)) {
    const b: KState = { x: k.x, y: k.y, h: k.h, r: k.r ?? prev.r };
    segs.push({ s: Math.max(prevT, k.t - DUR[k.ease]), e: k.t, ease: k.ease, a: prev, b });
    prev = b;
    prevT = k.t;
  }
  return segs;
}
function progress(g: Seg, t: number) {
  const { s, e } = g;
  if (g.ease === "jump" || e - s < 1e-3) return t >= e ? 1 : 0;
  if (t < s) return 0;
  if (t >= e) return 1;
  if (g.ease === "smooth") {
    const u = Math.min(1, (t - s) / (e - s));
    return u * u * (3 - 2 * u);
  }
  return dragCurve(((t - s) * DUR.drag) / (e - s));
}
export function stateAt(
  base: KState,
  keys: Key[],
  t: number,
  W: number,
  H: number,
): KState & {
  lift: number;
  tilt: number;
} {
  const out = { ...base, lift: 0, tilt: 0 };
  const k = W / 1080;
  for (const g of segments(base, keys)) {
    const p = progress(g, t);
    out.x += (g.b.x - g.a.x) * p;
    out.y += (g.b.y - g.a.y) * p;
    out.h += (g.b.h - g.a.h) * p;
    out.r += (g.b.r - g.a.r) * p;
    if (g.ease === "drag") {
      const f = Math.min(1, Math.hypot((g.b.x - g.a.x) * W, (g.b.y - g.a.y) * H) / (270 * k));
      const sgn = g.b.x >= g.a.x ? 1 : -1,
        sw = Math.sin(Math.PI * Math.min(p, 1));
      out.lift += 55 * k * f * sw;
      out.tilt += 0.035 * f * sgn * sw;
    }
  }
  return out;
}
export function upsertKey(keys: Key[], t: number, st: KState, snap = 0.1): Key[] {
  const r = (n: number) => Math.round(n * 1000) / 1000;
  const i = keys.findIndex((k) => Math.abs(k.t - t) <= snap);
  const rot = Math.round(st.r * 10) / 10;
  if (i >= 0) return keys.map((k, j) => (j === i ? { ...k, x: r(st.x), y: r(st.y), h: r(st.h), r: rot } : k));
  return [...keys, { t: r(t), x: r(st.x), y: r(st.y), h: r(st.h), r: rot, ease: "drag" as Ease }].sort(
    (a, b) => a.t - b.t,
  );
}
