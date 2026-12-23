import { photoCue, type PhotoCue } from "./cameraRoll.ts";
import { ENTERS, type Enter } from "./enter";
import { normalizeAdjust, speakerSettings, type Adjust } from "./adjust";
import { normalizeFramed, type Card, type Frame, type Layout, type Solo } from "./framed";
export type Format = "9:16" | "1:1" | "4:5" | "16:9";
export type Side = "right" | "left" | "center";
export type Mask = "clean" | "phone" | "sloppy";
export type Motion = "none" | "handheld" | "shaky";
export type CapStyle = "box" | "dark" | "outline" | "none";
export type Room = "off" | "room" | "strong";
export type CapFont = "tiktok" | "igsans" | "ig" | "sf" | "sf-bold" | "sf-heavy";
export const CAP_FONTS: CapFont[] = ["tiktok", "igsans", "ig", "sf", "sf-bold", "sf-heavy"];
export interface Caption {
  text: string;
  s: number;
  e: number;
}
export type Ease = "drag" | "smooth" | "jump";
export interface Key {
  t: number;
  x: number;
  y: number;
  h: number;
  r?: number;
  ease: Ease;
}
export type TextStyle = "box" | "dark" | "outline";
export interface TextItem {
  id: string;
  text: string;
  x: number;
  y: number;
  s: number;
  e: number | null;
  size: number;
  style: TextStyle;
  font: CapFont | null;
  rot: number;
}
export const newText = (over: Partial<TextItem> = {}): TextItem => ({
  id: rid(6),
  text: "Your text",
  x: 0.5,
  y: 0.25,
  s: 0,
  e: null,
  size: 72,
  style: "box",
  font: null,
  rot: 0,
  ...over,
});
export interface SlidePose {
  at: number;
  x: number;
  y: number;
  width: number;
}
export interface Scene {
  slide?: SlidePose;
  photoCue?: PhotoCue;
  motionSeed?: number;
  layout?: Layout;
  solo?: Solo;
  frame?: Frame;
  card?: Card;
  id: string;
  mirror?: boolean;
  clip: string | null;
  dur: number;
  background: string | null;
  side: Side | null;
  height: number | null;
  nudge: {
    x: number;
    y: number;
  };
  rot: number;
  bg: {
    x: number;
    y: number;
    zoom: number;
  };
  speakerAdjust?: Adjust;
  adjust: Adjust;
  trim: {
    start: number;
    end: number | null;
  };
  speed: number;
  crop: {
    l: number;
    t: number;
    r: number;
    b: number;
  };
  captions: Caption[] | null;
  capPos: {
    x: number;
    y: number;
  } | null;
  keys: Key[];
  texts: TextItem[];
  enter: Enter;
}
export type MetaPreset = "off";
export type ExportSize = "max" | "small";
export interface Style {
  rife: boolean;
  size: ExportSize;
  meta: MetaPreset;
  mask: Mask;
  motion: Motion;
  transition: "drag" | "cut";
  bgColor: string;
  person: {
    height: number;
    side: Side;
  };
  captions: {
    on: boolean;
    style: CapStyle;
    x: number;
    y: number;
    size: number;
    font: CapFont;
    maxWords: number;
    maxChars: number;
    lines: number;
    radius: number;
    spacing: number;
  };
  audio: {
    room: Room;
    loudness: number;
    music: string | null;
    musicVolume: number;
    musicStart: number;
    pitch: "keep" | "follow";
    roomSize: number | null;
    roomWet: number | null;
    roomSeed: number;
    eqTilt: number;
    pitchShift: number;
    sfx: Sfx;
  };
}
export const ROOM_PRESETS: Record<"room" | "strong", [number, number]> = { room: [0.45, 0.45], strong: [0.6, 0.8] };
export type SfxKind = "whoosh" | "pop" | "riser" | "hit";
export const SFX_KINDS: SfxKind[] = ["whoosh", "pop", "riser", "hit"];
export interface Sfx {
  on: boolean;
  volume: number;
  seed: number;
  kinds: SfxKind[];
}
export interface Spec {
  slideshow?: true;
  format: Format;
  fps: 30 | 60;
  style: Style;
  scenes: Scene[];
}
export const FORMATS: Record<Format, [number, number]> = {
  "9:16": [1080, 1920],
  "1:1": [1080, 1080],
  "4:5": [1080, 1350],
  "16:9": [1920, 1080],
};
export const DEFAULT_STYLE: Style = {
  rife: true,
  meta: "off",
  size: "max",
  mask: "phone",
  motion: "handheld",
  transition: "drag",
  bgColor: "#000000",
  person: { height: 0.575, side: "right" },
  captions: {
    on: true,
    style: "box",
    x: 0.5,
    y: 0.5,
    size: 58,
    font: "tiktok",
    maxWords: 4,
    maxChars: 20,
    lines: 1,
    radius: 13,
    spacing: 1.07,
  },
  audio: {
    room: "room",
    loudness: -14,
    music: null,
    musicVolume: -17,
    musicStart: 0,
    pitch: "keep",
    roomSize: null,
    roomWet: null,
    roomSeed: 5,
    eqTilt: 0,
    pitchShift: 0,
    sfx: { on: false, volume: -12, seed: 1, kinds: ["whoosh", "pop", "riser"] },
  },
};
const pick = <T extends string>(v: unknown, opts: readonly T[], d: T): T =>
  (opts as readonly string[]).includes(v as string) ? (v as T) : d;
const num = (v: unknown, d: number, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const idOk = (v: unknown) => (typeof v === "string" && /^[a-z0-9_-]{4,40}$/i.test(v) ? v : null);
export const rid = (n = 10) => {
  const a = "abcdefghijklmnopqrstuvwxyz0123456789";
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map((x) => a[x % 36]).join("");
};
function normCrop(c: any): Scene["crop"] {
  const v = (k: string) => Math.round(num(c?.[k], 0, 0, 0.45) * 1000) / 1000;
  return { l: v("l"), t: v("t"), r: v("r"), b: v("b") };
}
export function normalizeScene(x: any): Scene {
  x = x && typeof x === "object" ? x : {};
  const caps = Array.isArray(x.captions)
    ? x.captions
        .slice(0, 400)
        .map((c: any) => ({
          text: String(c?.text ?? "").slice(0, 200),
          s: num(c?.s, 0, 0, 36000),
          e: num(c?.e, 0, 0, 36000),
        }))
    : null;
  const end = x.trim?.end == null || x.trim?.end === "" ? null : num(x.trim.end, 0, 0, 36000);
  return {
    id: typeof x.id === "string" && /^[a-z0-9]{4,20}$/.test(x.id) ? x.id : rid(8),
    ...(Number.isSafeInteger(x.motionSeed) && x.motionSeed >= 1000 && x.motionSeed <= 0xffffffff
      ? { motionSeed: x.motionSeed }
      : {}),
    ...(x.slide && typeof x.slide === "object"
      ? {
          slide: {
            at: num(x.slide.at, 0, 0, 36000),
            x: num(x.slide.x, 0.48, 0, 1),
            y: num(x.slide.y, 0.56, 0, 1),
            width: num(x.slide.width, 0.42, 0.12, 0.72),
          },
        }
      : {}),
    ...normalizeFramed(x),
    clip: idOk(x.clip),
    ...(x.mirror === true ? { mirror: true } : {}),
    dur: Math.round(num(x.dur, 3, 0.5, 60) * 100) / 100,
    background: idOk(x.background),
    ...photoCue(x.photoCue, x.background),
    side: x.side == null ? null : pick(x.side, ["right", "left", "center"] as const, "right"),
    height: x.height == null ? null : num(x.height, 0.575, 0.1, 1.5),
    nudge: { x: num(x.nudge?.x, 0, -1, 1), y: num(x.nudge?.y, 0, -1, 1) },
    rot: Math.round(num(x.rot, 0, -30, 30) * 10) / 10,
    bg: { x: num(x.bg?.x, 0.5, 0, 1), y: num(x.bg?.y, 0.5, 0, 1), zoom: num(x.bg?.zoom, 1, 0.1, 4) },
    adjust: normalizeAdjust(x.adjust),
    ...speakerSettings(x.speakerAdjust),
    trim: { start: num(x.trim?.start, 0, 0, 36000), end },
    speed: Math.round(num(x.speed, 1, 0.5, 2) * 100) / 100,
    crop: normCrop(x.crop),
    enter: pick(x.enter, ENTERS, "none"),
    keys: (Array.isArray(x.keys) ? x.keys : [])
      .slice(0, 60)
      .filter((k: any) => k && Number.isFinite(Number(k.t)))
      .map((k: any) => ({
        t: Math.round(num(k.t, 0, 0, 36000) * 1000) / 1000,
        x: Math.round(num(k.x, 0, -1, 1) * 1000) / 1000,
        y: Math.round(num(k.y, 0, -1, 1) * 1000) / 1000,
        h: Math.round(num(k.h, 0.575, 0.1, 1.5) * 1000) / 1000,
        ...(k.r == null || !Number.isFinite(Number(k.r)) ? {} : { r: Math.round(num(k.r, 0, -30, 30) * 10) / 10 }),
        ease: pick(k.ease, ["drag", "smooth", "jump"] as const, "drag"),
      }))
      .sort((a: Key, b: Key) => a.t - b.t),
    texts: (Array.isArray(x.texts) ? x.texts : [])
      .slice(0, 20)
      .filter((t: any) => t && typeof t === "object")
      .map((t: any): TextItem => {
        const s = Math.round(num(t.s, 0, 0, 3600) * 100) / 100;
        const e = t.e == null || t.e === "" ? null : Math.round(num(t.e, s + 1, 0, 3600) * 100) / 100;
        return {
          id: typeof t.id === "string" && /^[a-z0-9]{3,20}$/.test(t.id) ? t.id : rid(6),
          text: String(t.text ?? "").slice(0, 300),
          x: Math.round(num(t.x, 0.5, 0, 1) * 1000) / 1000,
          y: Math.round(num(t.y, 0.25, 0, 1) * 1000) / 1000,
          s,
          e: e != null && e > s ? e : null,
          size: Math.round(num(t.size, 72, 16, 240)),
          style: pick(t.style, ["box", "dark", "outline"] as const, "box"),
          font: t.font == null ? null : pick(t.font, CAP_FONTS, "tiktok"),
          rot: Math.round(num(t.rot, 0, -45, 45) * 10) / 10,
        };
      }),
    capPos:
      x.capPos && typeof x.capPos === "object"
        ? { x: num(x.capPos.x, 0.5, 0.05, 0.95), y: num(x.capPos.y, 0.5, 0.05, 0.95) }
        : null,
    captions: caps,
  };
}
export function normalizeSpec(x: any): Spec {
  x = x && typeof x === "object" ? x : {};
  const s = x.style || {};
  const d = DEFAULT_STYLE;
  const c = s.captions || {};
  const a = s.audio || {};
  return {
    ...(x.slideshow === true ? { slideshow: true as const } : {}),
    format: x.slideshow === true ? "4:5" : pick(x.format, ["9:16", "1:1", "4:5", "16:9"] as const, "9:16"),
    fps: Number(x.fps) === 30 ? 30 : 60,
    style: {
      rife: s.rife === undefined ? d.rife : !!s.rife,
      meta: "off",
      size: pick(s.size, ["max", "small"] as const, d.size),
      mask: pick(s.mask, ["clean", "phone", "sloppy"] as const, d.mask),
      motion: pick(s.motion, ["none", "handheld", "shaky"] as const, d.motion),
      transition: pick(s.transition, ["drag", "cut"] as const, d.transition),
      bgColor: typeof s.bgColor === "string" && /^#[0-9a-f]{6}$/i.test(s.bgColor) ? s.bgColor : d.bgColor,
      person: {
        height: num(s.person?.height, d.person.height, 0.1, 1.5),
        side: pick(s.person?.side, ["right", "left", "center"] as const, d.person.side),
      },
      captions: {
        on: c.on === undefined ? d.captions.on : !!c.on,
        style: pick(c.style, ["box", "dark", "outline", "none"] as const, d.captions.style),
        x: num(c.x, d.captions.x, 0.05, 0.95),
        y: num(c.y, d.captions.y, 0.05, 0.95),
        size: num(c.size, d.captions.size, 20, 160),
        font: pick(c.font, CAP_FONTS, d.captions.font),
        maxWords: Math.round(num(c.maxWords, d.captions.maxWords, 1, 12)),
        maxChars: Math.round(num(c.maxChars, d.captions.maxChars, 6, 60)),
        lines: Math.round(num(c.lines, d.captions.lines, 1, 3)),
        radius: Math.round(num(c.radius, d.captions.radius, 0, 80)),
        spacing: Math.round(num(c.spacing, d.captions.spacing, 0.9, 1.8) * 100) / 100,
      },
      audio: {
        room: pick(a.room, ["off", "room", "strong"] as const, d.audio.room),
        loudness: num(a.loudness, d.audio.loudness, -30, -8),
        music: idOk(a.music),
        musicVolume: num(a.musicVolume, d.audio.musicVolume, -40, 0),
        musicStart: Math.round(num(a.musicStart, 0, 0, 3600) * 10) / 10,
        pitch: pick(a.pitch, ["keep", "follow"] as const, d.audio.pitch),
        roomSize: a.roomSize == null ? null : Math.round(num(a.roomSize, 0.45, 0.2, 1.2) * 100) / 100,
        roomWet: a.roomWet == null ? null : Math.round(num(a.roomWet, 0.45, 0, 1.2) * 100) / 100,
        roomSeed: Math.round(num(a.roomSeed, d.audio.roomSeed, 0, 1e6)),
        eqTilt: Math.round(num(a.eqTilt, 0, -6, 6) * 10) / 10,
        pitchShift: Math.round(num(a.pitchShift, 0, -2, 2) * 10) / 10,
        sfx: {
          on: !!a.sfx?.on,
          volume: Math.round(num(a.sfx?.volume, d.audio.sfx.volume, -40, 0)),
          seed: Math.round(num(a.sfx?.seed, d.audio.sfx.seed, 0, 1e6)),
          kinds: Array.isArray(a.sfx?.kinds)
            ? SFX_KINDS.filter((k) => a.sfx.kinds.includes(k))
            : [...d.audio.sfx.kinds],
        },
      },
    },
    scenes: (Array.isArray(x.scenes) ? x.scenes : []).slice(0, 50).map(normalizeScene),
  };
}
export function wrapRows(text: string, maxChars: number, maxLines: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    const rows: string[] = [];
    for (const w of para.split(/\s+/).filter(Boolean)) {
      if (rows.length && (rows[rows.length - 1].length + 1 + w.length <= maxChars || rows.length >= maxLines))
        rows[rows.length - 1] += " " + w;
      else rows.push(w);
    }
    out.push(...rows);
  }
  return out;
}
export function retrim(sc: Scene, start: number, end: number | null): Scene {
  const d = (start - sc.trim.start) / sc.speed;
  const len = end == null ? Infinity : (end - start) / sc.speed;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const captions =
    sc.captions &&
    sc.captions
      .map((c) => ({ ...c, s: r2(Math.max(0, c.s - d)), e: r2(Math.min(len, c.e - d)) }))
      .filter((c) => c.e > c.s);
  const keys = sc.keys.map((k) => ({ ...k, t: r2(k.t - d) })).filter((k) => k.t >= 0 && k.t <= len);
  return { ...sc, trim: { start: r2(start), end: end == null ? null : r2(end) }, captions, keys };
}
export function respeed(sc: Scene, speed: number): Scene {
  const sp = Math.round(Math.min(2, Math.max(0.5, speed)) * 100) / 100;
  const f = sc.speed / sp;
  if (f === 1) return sc;
  const r2 = (n: number) => Math.round(n * f * 100) / 100;
  return {
    ...sc,
    speed: sp,
    captions: sc.captions && sc.captions.map((c) => ({ ...c, s: r2(c.s), e: r2(c.e) })),
    keys: sc.keys.map((k) => ({ ...k, t: Math.round(k.t * f * 1000) / 1000 })),
    texts: sc.texts.map((t) => ({ ...t, s: r2(t.s), e: t.e == null ? null : r2(t.e) })),
  };
}
export interface Timing {
  starts: number[];
  durs: number[];
  total: number;
}
export function timing(s: Spec, clipDur: (id: string | null) => number): Timing {
  const starts: number[] = [],
    durs: number[] = [];
  let t = 0;
  for (const sc of s.scenes) {
    const full = clipDur(sc.clip);
    const d =
      s.slideshow || !sc.clip
        ? sc.dur
        : Math.max(0, Math.min(sc.trim.end ?? full, full || Infinity) - sc.trim.start) / sc.speed;
    starts.push(t);
    durs.push(d);
    t += d;
  }
  return { starts, durs, total: t };
}
export function sceneAt(tm: Timing, t: number): number {
  for (let i = 0; i < tm.durs.length; i++) if (t < tm.starts[i] + tm.durs[i]) return i;
  return tm.durs.length - 1;
}
export const CAP_MIDDLE = { x: 0.5, y: 0.5 };
export const capPos = (_s: Spec, sc: Scene) => sc.capPos ?? CAP_MIDDLE;
export const newSpec = (): Spec => normalizeSpec({ scenes: [] });
export const newScene = (clip: string | null = null, background: string | null = null): Scene =>
  normalizeScene({ clip, background });
export function specAssets(s: Spec): string[] {
  const ids = new Set<string>();
  for (const sc of s.scenes) {
    if (sc.clip) ids.add(sc.clip);
    if (sc.background) ids.add(sc.background);
  }
  if (s.style.audio.music) ids.add(s.style.audio.music);
  return [...ids];
}
const TAIL = /^(-|\.)[\p{L}\p{N}]|^['’](all|s|re|ve|ll|d|m|t)(?![\p{L}\p{N}])/iu;
export function gluedWords<
  T extends {
    w: string;
    e: number;
  },
>(words: T[]): T[] {
  const out: T[] = [];
  for (const w of words) {
    const p = out.at(-1);
    if (p && TAIL.test(w.w) && /[\p{L}\p{N}]$/u.test(p.w)) out[out.length - 1] = { ...p, w: p.w + w.w, e: w.e };
    else out.push(w);
  }
  return out;
}
export function autoCaptions(
  words: {
    w: string;
    s: number;
    e: number;
  }[],
  start: number,
  end: number | null,
  maxWords = 4,
  maxChars = 20,
  rows = 1,
  speed = 1,
): Caption[] {
  const ws = gluedWords(words.filter((w) => w.s >= start - 0.05 && (end == null || w.s < end)));
  const lines: Caption[] = [];
  let cur: typeof ws = [];
  const flush = () => {
    lines.push({
      text: cur.map((x) => x.w.replace(/[.,;:]$/, "")).join(" "),
      s: (cur[0].s - start) / speed,
      e: (cur[cur.length - 1].e - start) / speed,
    });
    cur = [];
  };
  for (const w of ws) {
    if (cur.length && wrapRows([...cur, w].map((x) => x.w).join(" "), maxChars, 99).length > rows) flush();
    cur.push(w);
    if (/[,.?!;:]$/.test(w.w) || cur.length >= maxWords) flush();
  }
  if (cur.length) flush();
  lines.forEach((c, i) => {
    const nxt = i + 1 < lines.length ? lines[i + 1].s : null;
    c.e = nxt != null && nxt - c.e < 0.6 ? nxt : c.e + 0.35;
    c.s = Math.round(Math.max(0, c.s) * 100) / 100;
    c.e = Math.round(c.e * 100) / 100;
  });
  return lines;
}
