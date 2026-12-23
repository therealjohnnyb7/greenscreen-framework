import { FORMATS, type Scene, type Spec, type Style, type TextItem } from "./spec";
import type { Asset } from "./asset";
import { stateAt, type KState } from "./keys";
import { coverSize, frameOf, zoomAt } from "./framed";
export interface Geo {
  W: number;
  H: number;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  vw: number;
  vh: number;
}
export function personGeo(spec: Spec, sc: Scene, clip: Asset | null, st?: KState | null): Geo {
  const [W, H] = FORMATS[spec.format];
  const k = W / 1080;
  const sw = clip?.meta.w || 480,
    sh = clip?.meta.h || 854;
  const height = st ? st.h : (sc.height ?? spec.style.person.height);
  const nudge = st ? { x: st.x, y: st.y } : sc.nudge;
  const h = Math.round((H * height) / 2) * 2;
  const w = Math.round((h * sw) / sh / 2) * 2;
  const side = sc.side ?? spec.style.person.side;
  const edge = 30 * k;
  const x = (side === "left" ? -edge : side === "center" ? (W - w) / 2 : W - w + edge) + nudge.x * W;
  const y = H - h + 30 * k + nudge.y * H;
  const c = sc.crop;
  return { W, H, x, y, w, h, vx: x + c.l * w, vy: y + c.t * h, vw: w * (1 - c.l - c.r), vh: h * (1 - c.t - c.b) };
}
export const baseState = (spec: Spec, sc: Scene): KState => ({
  x: sc.nudge.x,
  y: sc.nudge.y,
  h: sc.height ?? spec.style.person.height,
  r: sc.rot,
});
export function keyState(spec: Spec, sc: Scene, t: number) {
  if (!sc.keys.length) return null;
  const [W, H] = FORMATS[spec.format];
  return stateAt(baseState(spec, sc), sc.keys, t, W, H);
}
export const geoAt = (spec: Spec, sc: Scene, clip: Asset | null, t: number) =>
  personGeo(spec, sc, clip, keyState(spec, sc, t));
export interface Pose {
  g: Geo;
  st: KState;
  cx: number;
  cy: number;
  rot: number;
}
export function poseAt(spec: Spec, sc: Scene, clip: Asset | null, t: number): Pose {
  const ks = keyState(spec, sc, t);
  const st = ks ?? baseState(spec, sc);
  const g = personGeo(spec, sc, clip, st);
  return {
    g,
    st,
    cx: g.vx + g.vw / 2,
    cy: g.vy + g.vh / 2 - (ks ? ks.lift : 0),
    rot: (st.r * Math.PI) / 180 + (ks ? ks.tilt : 0),
  };
}
export function posePt(p: Pose, u: number, v: number): [number, number] {
  const c = Math.cos(p.rot),
    s = Math.sin(p.rot);
  return [p.cx + u * c - v * s, p.cy + u * s + v * c];
}
export function poseLocal(p: Pose, x: number, y: number): [number, number] {
  const c = Math.cos(p.rot),
    s = Math.sin(p.rot),
    dx = x - p.cx,
    dy = y - p.cy;
  return [dx * c + dy * s, -dx * s + dy * c];
}
export const ROT_KNOB = 30,
  HANDLE = 7;
export type Handle = "tl" | "tr" | "br" | "bl" | "rot";
export function knobV(p: Pose, px: number): number {
  const out = -p.g.vh / 2 - ROT_KNOB * px;
  return posePt(p, 0, out)[1] < HANDLE * 2 * px ? -p.g.vh / 2 + ROT_KNOB * px : out;
}
export const CORNERS: Record<Exclude<Handle, "rot">, [number, number]> = {
  tl: [-1, -1],
  tr: [1, -1],
  br: [1, 1],
  bl: [-1, 1],
};
const MOTIONS: Record<string, [number, number, number, number, number]> = {
  none: [0, 0, 8, 0, 0],
  handheld: [0.8, 0.8, 8, 0.0096, 0.0016],
  shaky: [1.0, 3.3, 15, 0.012, 0.006],
};
const DRAG_KEYS: [number, number][] = [
  [0, 0],
  [0.12, 0],
  [0.32, 0.55],
  [0.5, 0.6],
  [0.66, 1.08],
  [0.8, 0.96],
  [0.92, 1.0],
];
const hash = (t: number, k: number, rate: number) => {
  const v = Math.sin(Math.floor(t * rate) * k) * 43758.5453;
  return v - Math.floor(v);
};
export function motionAt(motion: string, k: number, seed: number, t: number) {
  const [wander, step, rate, tilt, tstep] = MOTIONS[motion] || MOTIONS.handheld;
  const seeded = seed >= 1000;
  const ph = seeded ? (seed % 628) / 100 : seed * 1.7,
    P = 2 * Math.PI;
  const tx = seeded ? (t * (85 + ((seed >>> 10) % 31))) / 100 : t;
  const ty = seeded ? (t * (85 + ((seed >>> 16) % 31))) / 100 : t;
  const tr = seeded ? (t * (85 + ((seed >>> 22) % 31))) / 100 : t;
  const dx =
    14 * wander * k * Math.sin(P * 0.37 * tx + ph) +
    8 * wander * k * Math.sin(P * 0.91 * tx + 1.3 + ph) +
    1.5 * step * k * (2 * hash(t, 12.9898 + seed, rate) - 1);
  const dy =
    10 * wander * k * Math.sin(P * 0.29 * ty + 0.7 + ph) +
    6 * wander * k * Math.sin(P * 1.13 * ty + 2.1 + ph) +
    1.2 * step * k * (2 * hash(t, 78.233 + seed, rate) - 1);
  const rot = tilt * Math.sin(P * 0.5 * tr + 0.4 + ph) + tstep * (2 * hash(t, 39.3468 + seed, rate) - 1);
  return { dx, dy, rot };
}
export function dragProgress(t: number) {
  const tq = Math.floor(t * 30) / 30;
  for (let i = 0; i + 1 < DRAG_KEYS.length; i++) {
    const [t0, v0] = DRAG_KEYS[i],
      [t1, v1] = DRAG_KEYS[i + 1];
    if (tq < t1) return v0 + ((v1 - v0) * (tq - t0)) / (t1 - t0);
  }
  return 1;
}
export function overscan(motion: string, W: number, H: number) {
  const [wander, step, , tilt, tstep] = MOTIONS[motion] || MOTIONS.handheld;
  const k = W / 1080,
    r = tilt + tstep;
  const mx = (22 * wander + 1.5 * step) * k,
    my = (16 * wander + 1.2 * step) * k;
  return 1 / (1 - 2 * Math.max((mx + (r * H) / 2) / W, (my + (r * W) / 2) / H));
}
export function frameView(spec: Spec, sc: Scene, clip: Asset | null, t: number) {
  const [W, H] = FORMATS[spec.format];
  const [w, h] = coverSize(clip?.meta.w || 480, clip?.meta.h || 854, W, H);
  const f = frameOf(sc),
    zoom = zoomAt(f, t);
  return {
    w,
    h,
    zoom,
    cx: w / 2 + (f.x - 0.5) * (w - W / zoom),
    cy: h / 2 + (f.y - 0.5) * (h - H / zoom),
    z: zoom * overscan(spec.style.motion, W, H),
  };
}
export const REDZONE = { top: 0.1, bottom: 0.15, right: 0.1 };
export const textCap = (cap: Style["captions"], it: TextItem): Style["captions"] => ({
  ...cap,
  style: it.style,
  size: it.size,
  font: it.font ?? cap.font,
  maxChars: 999,
  lines: 99,
});
