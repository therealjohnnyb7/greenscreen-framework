import type { Scene, Spec } from "./spec";
export type Layout = "mix" | "full" | "photo" | "card";
export type Framed = Exclude<Layout, "mix">;
export const LAYOUTS: Layout[] = ["mix", "full", "photo", "card"];
export interface Solo {
  s: number;
  e: number;
}
export const LAYOUT_LABEL: Record<Layout | "green", string> = {
  green: "Green screen",
  mix: "Green screen + face",
  full: "Full frame",
  photo: "Full photo",
  card: "Photo card",
};
export interface ZoomCut {
  t: number;
  zoom: number;
}
export interface Frame {
  x: number;
  y: number;
  zoom: number;
  cuts: ZoomCut[];
}
export interface Card {
  x: number;
  y: number;
  w: number;
  h: number;
  s: number;
  e: number | null;
}
export const DEFAULT_FRAME: Frame = { x: 0.5, y: 0.35, zoom: 1, cuts: [] };
export const DEFAULT_CARD: Card = { x: 0.45, y: 0.755, w: 0.62, h: 0.19, s: 0, e: null };
export const CARD_RADIUS = 36,
  CARD_FADE = 0.12,
  PUSH = 0.05;
export const isLayout = (v: unknown): v is Layout => LAYOUTS.includes(v as Layout);
const num = (v: unknown, d: number, lo: number, hi: number) => {
  const n = Number(v);
  return v != null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const r3 = (n: number) => Math.round(n * 1000) / 1000;
export function normalizeFramed(x: any): Pick<Scene, "layout" | "frame" | "card" | "solo"> {
  const out: Pick<Scene, "layout" | "frame" | "card" | "solo"> = {};
  if (x.solo && typeof x.solo === "object") {
    const s = r3(num(x.solo.s, 0, 0, 36000)),
      e = r3(num(x.solo.e, 0, 0, 36000));
    if (e > s) out.solo = { s, e };
  }
  if (isLayout(x.layout)) out.layout = x.layout;
  if (x.frame && typeof x.frame === "object")
    out.frame = {
      x: r3(num(x.frame.x, 0.5, 0, 1)),
      y: r3(num(x.frame.y, 0.35, 0, 1)),
      zoom: r3(num(x.frame.zoom, 1, 1, 3)),
      cuts: (Array.isArray(x.frame.cuts) ? x.frame.cuts : [])
        .slice(0, 60)
        .filter((c: any) => c && Number.isFinite(Number(c.t)))
        .map((c: any) => ({ t: r3(num(c.t, 0, 0, 36000)), zoom: r3(num(c.zoom, 1, 1, 3)) }))
        .sort((a: ZoomCut, b: ZoomCut) => a.t - b.t),
    };
  if (x.card && typeof x.card === "object") {
    const s = r3(num(x.card.s, 0, 0, 36000)),
      e = x.card.e == null || x.card.e === "" ? null : r3(num(x.card.e, 0, 0, 36000));
    out.card = {
      x: r3(num(x.card.x, DEFAULT_CARD.x, 0, 1)),
      y: r3(num(x.card.y, DEFAULT_CARD.y, 0, 1)),
      w: r3(num(x.card.w, DEFAULT_CARD.w, 0.15, 1)),
      h: r3(num(x.card.h, DEFAULT_CARD.h, 0.08, 0.9)),
      s,
      e: e != null && e > s ? e : null,
    };
  }
  return out;
}
export function layoutOf(sc: Pick<Scene, "layout" | "clip" | "background" | "photoCue">): Framed | null {
  if (!sc.layout || sc.layout === "mix" || !sc.clip) return null;
  return sc.layout === "card" && (!sc.background || sc.photoCue) ? "full" : sc.layout;
}
export const frameOf = (sc: Pick<Scene, "frame">) => sc.frame ?? DEFAULT_FRAME;
export const cardOf = (sc: Pick<Scene, "card">) => sc.card ?? DEFAULT_CARD;
export const zoomAt = (f: Frame, t: number) => f.cuts.reduce((z, c) => (t >= c.t ? c.zoom : z), f.zoom);
export function soloOf(sc: Pick<Scene, "layout" | "clip" | "solo">, dur: number): Solo | null {
  if (sc.layout !== "mix" || !sc.clip) return null;
  const s = Math.min(dur, sc.solo?.s ?? 0),
    e = Math.min(dur, sc.solo?.e ?? s + Math.min(3.5, dur * 0.5));
  return e - s > 0.05 ? { s, e } : null;
}
export function layoutAt(sc: Scene, t: number, dur: number): Framed | null {
  const kind = layoutOf(sc),
    solo = kind ? null : soloOf(sc, dur);
  return solo && t >= solo.s && t < solo.e ? "full" : kind;
}
export function pickSolo(
  sc: Scene,
  clip:
    | {
        words: {
          w: string;
          s: number;
          e: number;
        }[];
      }
    | null
    | undefined,
  dur: number,
): Solo {
  const len = Math.min(3.5, dur * 0.5);
  const ws = (clip?.words ?? [])
    .map((w) => ({ w: w.w, s: (w.s - sc.trim.start) / sc.speed }))
    .filter((w) => w.s >= 0 && w.s < dur);
  let e = len,
    score = Infinity;
  ws.forEach((b, i) => {
    if (!i || b.s < Math.min(3, len) - 0.01 || b.s > Math.max(4, len) || b.s > dur - 0.6) return;
    const p = ws[i - 1].w,
      v = (/[.!?]$/.test(p) ? 0 : /[,;:]$/.test(p) ? 0.3 : 1) + Math.abs(b.s - len) * 0.3;
    if (v < score) {
      score = v;
      e = b.s;
    }
  });
  return { s: 0, e: r3(e) };
}
export function varySolo(
  sc: Scene,
  clip: {
    words?: {
      w: string;
      s: number;
    }[];
  },
  dur: number,
  seed: number,
  previous: Solo[],
): Solo {
  const s = Math.min(sc.photoCue?.seconds ?? 0, Math.max(0, dur - 0.5));
  const available = dur - s;
  const min = Math.min(2, Math.max(0.5, available * 0.3), available / 2);
  const max = Math.min(5, available * 0.7);
  const used = new Set(previous.map((o) => Math.round((o.e - o.s) * 10)));
  const original = soloOf(sc, dur);
  if (original) used.add(Math.round((original.e - original.s) * 10));
  const words = clip.words ?? [];
  let best = Infinity,
    end = s + min;
  for (let i = 0; i < 13; i++) {
    const target = s + min + ((max - min) * (((seed + i) * 5) % 13)) / 12;
    let e = target,
      distance = 0.16;
    for (const [j, word] of words.entries()) {
      if (!j) continue;
      const t = (word.s - sc.trim.start) / sc.speed;
      if (t < s + min || t > s + max) continue;
      const score = Math.abs(t - target) + (/[.!?,;:]$/.test(words[j - 1].w) ? 0 : 0.06);
      if (score < distance) {
        distance = score;
        e = t;
      }
    }
    for (const candidate of [e, target]) {
      const seconds = Math.round((candidate - s) * 10);
      if (!used.has(seconds)) return { s: r3(s), e: r3(candidate) };
      const repeats = previous.filter((o) => Math.round((o.e - o.s) * 10) === seconds).length;
      if (repeats < best) {
        best = repeats;
        end = candidate;
      }
    }
  }
  return { s: r3(s), e: r3(end) };
}
export const LAYOUT_CAP: Record<
  Framed,
  {
    x: number;
    y: number;
  }
> = { full: { x: 0.45, y: 0.7 }, photo: { x: 0.45, y: 0.7 }, card: { x: 0.45, y: 0.61 } };
export function withLayout(sc: Scene, layout: Layout | null | undefined): Scene {
  const { layout: _, ...rest } = sc;
  if (!layout) return rest;
  if (layout === "mix")
    return { ...rest, layout, capPos: sc.capPos && sc.capPos.y >= 0.65 ? sc.capPos : { ...LAYOUT_CAP.full } };
  return { ...rest, layout, capPos: { ...LAYOUT_CAP[layout] } };
}
export function coverSize(sw: number, sh: number, W: number, H: number): [number, number] {
  const s = Math.max(W / sw, H / sh);
  return [Math.max(W, Math.round((sw * s) / 2) * 2), Math.max(H, Math.round((sh * s) / 2) * 2)];
}
export const cardBox = (sc: Pick<Scene, "card">, W: number, H: number) => {
  const c = cardOf(sc),
    w = Math.max(16, Math.round((W * c.w) / 2) * 2),
    h = Math.max(16, Math.round((H * c.h) / 2) * 2);
  return { x: c.x * W - w / 2, y: c.y * H - h / 2, w, h };
};
export const pushAt = (spec: Pick<Spec, "style">, t: number, dur: number) =>
  spec.style.motion === "none" ? 1 : 1 + PUSH * Math.min(1, Math.max(0, t) / Math.max(0.1, dur));
