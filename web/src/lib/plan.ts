import { parseOutfit } from "./wardrobe.ts";
import { parseAccessories, type Accessory } from "./accessories.ts";
import { isLayout, type Layout } from "./framed.ts";
import { applyStyle, isStyle, type VideoStyle } from "./videoStyle.ts";
import { introOf, photoCue, type Intro, type PhotoCue } from "./cameraRoll.ts";
import type { Concept } from "./hooks";
import { spokenNumbers } from "./spokenNumbers.ts";
import type { Credit } from "./brandGallery.ts";
export type SegStatus = "draft" | "queued" | "running" | "succeeded" | "failed";
export interface Brand {
  id: string;
  name: string;
  rev: number;
  images: {
    id: string;
    description: string;
    credit?: Credit;
  }[];
}
export interface Segment {
  model?: ClipModel;
  sentSettings?: PlanSettings;
  layout?: Layout;
  photoCue?: PhotoCue;
  customBackdrop?: boolean;
  fits?: {
    n: number;
    topic: string;
  };
  background?: string | null;
  checkSpeech?: boolean;
  retryCap?: number;
  retrySource?: string;
  correction?: string;
  review?: string;
  speechWarning?: string;
  previousAsset?: string;
  id: string;
  text: string;
  dur: number;
  status: SegStatus;
  gen: string | null;
  attempt: number;
  price: number | null;
  error: string | null;
  asset: string | null;
  sent_at: number | null;
  done_at: number | null;
  placed: boolean;
  filled: boolean;
}
export interface PlanSettings {
  model: string;
  resolution: "480p" | "720p" | "1080p";
  aspect: "9:16" | "16:9" | "1:1" | "3:4" | "4:3";
  sound: boolean;
  maxSec: number;
  wps: number;
}
export interface PlanPreview {
  project: string;
  rev: number;
  job?: string;
  ready?: boolean;
  error?: string;
  lease?: number;
  attempts?: number;
}
export interface PlanData {
  style?: VideoStyle;
  intro?: Intro | null;
  previews?: PlanPreview[];
  brandId?: string | null;
  retake?: {
    project: string;
    scene: string;
    clip: string;
    videoPrompt: string;
    photos: string[];
  };
  hooks?: {
    folder: string;
    source: string | null;
    cuts: {
      id: string;
      project: string;
      name: string;
      delivery: string;
    }[];
  };
  hookDraft?: {
    items: Concept[];
    full: boolean;
  };
  hookAlts?: HookAlt[];
  script: string;
  prompt: string;
  avatar: string | null;
  outfit?: import("./wardrobe.ts").Outfit | null;
  accessories?: Accessory[];
  personaId: number | null;
  avatarId: string | null;
  from: string | null;
  settings: PlanSettings;
  segments: Segment[];
}
export interface HookAlt {
  id: string;
  name: string;
  text: string;
  note?: string;
  at: number;
  by: string;
}
export type PlanStatus = "draft" | "generating" | "assembling" | "done" | "attention";
export interface Plan {
  id: string;
  name: string;
  rev: number;
  status: PlanStatus;
  project_id: string | null;
  data: PlanData;
  created_by: string;
  updated_by: string;
  created_at: number;
  updated_at: number;
}
export const MODELS = ["muse-video-2", "wan-4-preview", "wan-4-prime"] as const;
export type ClipModel = (typeof MODELS)[number];
export const isClipModel = (model: unknown): model is ClipModel => MODELS.some((m) => m === model);
export function clipSettings(st: PlanSettings, clip: Pick<Segment, "model" | "sentSettings">): PlanSettings {
  return (
    clip.sentSettings ?? (clip.model && clip.model !== st.model ? normalizeSettings({ ...st, model: clip.model }) : st)
  );
}
export interface ModelLimits {
  resolutions: readonly PlanSettings["resolution"][];
  quality: PlanSettings["resolution"];
  min: number;
  max: number;
  soundSwitch: boolean;
}
const WAN: ModelLimits = {
  resolutions: ["480p", "720p", "1080p"],
  quality: "480p",
  min: 2,
  max: 45,
  soundSwitch: true,
};
const LIMITS: Record<string, ModelLimits> = {
  "muse-video-2": { resolutions: ["720p"], quality: "720p", min: 4, max: 30, soundSwitch: false },
};
export const modelLimits = (model: string): ModelLimits => LIMITS[model] ?? WAN;
export const clampDur = (dur: number, st: Pick<PlanSettings, "model">) => {
  const m = modelLimits(st.model);
  return Math.max(m.min, Math.min(m.max, Math.round(dur)));
};
export const DEFAULT_PROMPT =
  "talking head video of this person, lots of hand motions, head shot style. script\n{script}";
export const DEFAULT_SETTINGS: PlanSettings = {
  model: "muse-video-2",
  resolution: "720p",
  aspect: "9:16",
  sound: true,
  maxSec: 15,
  wps: 3.5,
};
const pick = <T extends string>(v: unknown, opts: readonly T[], d: T): T =>
  (opts as readonly string[]).includes(v as string) ? (v as T) : d;
const num = (v: unknown, d: number, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const sid = () => {
  const a = "abcdefghijklmnopqrstuvwxyz0123456789";
  return [...crypto.getRandomValues(new Uint8Array(8))].map((x) => a[x % 36]).join("");
};
const tokens = (s: string) => s.match(/(?:\{[^{}]*\}|[^\s{]|\{(?![^{}]*\}))+/g) || [];
const spoken = (t: string) => /[\p{L}\p{N}]/u.test(t.replace(/\{[^{}]*\}/g, ""));
export const words = (s: string) => tokens(spokenNumbers(s)).filter(spoken).length;
export const autoDur = (text: string, st: PlanSettings) =>
  Math.max(3, modelLimits(st.model).min, Math.min(st.maxSec, Math.ceil(words(text) / st.wps + 1)));
export function buildPrompt(prompt: string, text: string) {
  text = spokenNumbers(text);
  return prompt.includes("{script}") ? prompt.split("{script}").join(text) : `${prompt}\n${text}`;
}
export function splitScript(script: string, st: PlanSettings): string[] {
  const max = Math.max(4, Math.floor((st.maxSec - 1) * st.wps));
  const paras = spokenNumbers(script)
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const keep = paras.length > 1 ? Math.floor(st.maxSec * st.wps * 1.5) : max;
  const out: string[] = [];
  for (const para of paras) {
    if (words(para) <= keep) {
      out.push(para);
      continue;
    }
    const pieces: string[] = [];
    const sents: string[][] = [[]];
    for (const t of tokens(para)) {
      sents[sents.length - 1].push(t);
      if (/[.!?…]["'”’)\]]*$/.test(t.replace(/\{[^{}]*\}/g, ""))) sents.push([]);
    }
    for (const sent of sents) {
      if (!sent.length) continue;
      const s = sent.join(" ");
      if (words(s) <= max) {
        pieces.push(s);
        continue;
      }
      let cur: string[] = [];
      let n = 0;
      for (const w of sent) {
        cur.push(w);
        if (spoken(w)) n++;
        if (n >= max || (n >= max * 0.6 && /[,;:]$/.test(w))) {
          pieces.push(cur.join(" "));
          cur = [];
          n = 0;
        }
      }
      if (cur.length) pieces.push(cur.join(" "));
    }
    let cur = "";
    for (const p of pieces) {
      if (cur && words(cur) + words(p) > max) {
        out.push(cur);
        cur = p;
      } else cur = cur ? `${cur} ${p}` : p;
    }
    if (cur) out.push(cur);
  }
  return out;
}
export function newSegment(text: string, st: PlanSettings): Segment {
  return {
    id: sid(),
    text: spokenNumbers(text),
    dur: autoDur(text, st),
    status: "draft",
    gen: null,
    attempt: 0,
    price: null,
    error: null,
    asset: null,
    sent_at: null,
    done_at: null,
    placed: false,
    filled: false,
  };
}
export function normalizeSettings(x: any): PlanSettings {
  x = x && typeof x === "object" ? x : {};
  const d = DEFAULT_SETTINGS;
  const model = typeof x.model === "string" && /^[a-z0-9][a-z0-9.\-]{1,60}$/.test(x.model) ? x.model : d.model;
  const m = modelLimits(model);
  return {
    model,
    resolution: pick(x.resolution, m.resolutions, m.quality),
    aspect: pick(x.aspect, ["9:16", "16:9", "1:1", "3:4", "4:3"] as const, d.aspect),
    sound: !m.soundSwitch || (x.sound === undefined ? d.sound : !!x.sound),
    maxSec: Math.round(num(x.maxSec, d.maxSec, 4, m.max)),
    wps: Math.round(num(x.wps, d.wps, 1, 5) * 10) / 10,
  };
}
export const splitPlan = (script: string, st: PlanSettings, style?: VideoStyle): Segment[] =>
  applyStyle(
    style,
    splitScript(script, st).map((t) => newSegment(t, st)),
  );
export const MUSE_DEFAULT_AT = Date.UTC(2026, 11, 21, 21, 6, 16);
export function carrySettings(st: PlanSettings, madeAt: number): PlanSettings {
  if (madeAt >= MUSE_DEFAULT_AT || !st.sound) return st;
  return normalizeSettings({ ...st, model: DEFAULT_SETTINGS.model, resolution: DEFAULT_SETTINGS.resolution });
}
export function changeSettings(d: PlanData, ch: Partial<PlanSettings>): PlanData {
  const switched = !!ch.model && ch.model !== d.settings.model;
  const forced = switched && modelLimits(d.settings.model).resolutions.length === 1;
  const settings = normalizeSettings({
    ...d.settings,
    ...(forced ? { resolution: modelLimits(ch.model!).quality } : {}),
    ...ch,
  });
  const segments = d.segments.map((s) => {
    if (s.status !== "draft" && s.status !== "failed") return s;
    const before = clipSettings(d.settings, s);
    const after = clipSettings(settings, s);
    const auto =
      s.status === "draft" &&
      !d.hooks &&
      (ch.maxSec || ch.wps || (before.model !== after.model && s.dur === autoDur(s.text, before)));
    const dur = auto ? autoDur(s.text, after) : clampDur(s.dur, after);
    return dur === s.dur ? s : { ...s, dur };
  });
  return { ...d, settings, segments };
}
export function normalizeSegment(x: any, st: PlanSettings): Segment {
  x = x && typeof x === "object" ? x : {};
  const text = String(x.text ?? "").slice(0, 4000);
  const status = pick(x.status, ["draft", "queued", "running", "succeeded", "failed"] as const, "draft");
  const model = isClipModel(x.model) ? x.model : undefined;
  const effective = clipSettings(st, { model });
  const dur = Math.round(num(x.dur, autoDur(text, effective), 2, 45));
  return {
    id: typeof x.id === "string" && /^[a-z0-9]{4,20}$/.test(x.id) ? x.id : sid(),
    text,
    ...(model ? { model } : {}),
    ...(x.sentSettings && status !== "draft" && status !== "failed"
      ? { sentSettings: normalizeSettings(x.sentSettings) }
      : {}),
    dur: status === "draft" || status === "failed" ? clampDur(dur, effective) : dur,
    status,
    gen: typeof x.gen === "string" ? x.gen : null,
    attempt: Math.round(num(x.attempt, 0, 0, 1000)),
    price: x.price == null ? null : num(x.price, 0, 0, 1000),
    error: x.error ? String(x.error).slice(0, 500) : null,
    asset: typeof x.asset === "string" ? x.asset : null,
    sent_at: x.sent_at ? Number(x.sent_at) : null,
    done_at: x.done_at ? Number(x.done_at) : null,
    background: typeof x.background === "string" && /^a[a-z0-9]{11}$/.test(x.background) ? x.background : null,
    ...photoCue(x.photoCue, x.background),
    ...(Number.isInteger(x.fits?.n) && x.background
      ? { fits: { n: x.fits.n, topic: String(x.fits.topic ?? "").slice(0, 80) } }
      : {}),
    ...(isLayout(x.layout) ? { layout: x.layout } : {}),
    ...(x.customBackdrop || (x.chat && x.background) ? { customBackdrop: true } : {}),
    checkSpeech: x.checkSpeech,
    retryCap: x.retryCap,
    retrySource: x.retrySource,
    correction: x.correction,
    review: x.review,
    speechWarning: x.speechWarning,
    previousAsset: x.previousAsset,
    placed: !!x.placed,
    filled: !!x.filled,
  };
}
export function normalizeHookAlts(x: any): HookAlt[] {
  return (Array.isArray(x) ? x : []).slice(0, 20).flatMap((a: any) => {
    const text = typeof a?.text === "string" ? a.text.trim().slice(0, 1000) : "";
    if (!text) return [];
    return [
      {
        id: typeof a.id === "string" && /^[a-z0-9]{4,20}$/.test(a.id) ? a.id : sid(),
        name:
          String(a.name ?? "")
            .trim()
            .slice(0, 80) || "Alternative",
        text,
        ...(typeof a.note === "string" && a.note.trim() ? { note: a.note.trim().slice(0, 300) } : {}),
        at: Number.isFinite(Number(a.at)) && Number(a.at) > 0 ? Number(a.at) : Date.now(),
        by: String(a.by ?? "").slice(0, 60),
      },
    ];
  });
}
export function normalizePlanData(x: any): PlanData {
  x = x && typeof x === "object" ? x : {};
  const settings = normalizeSettings(x.settings);
  const intro = introOf(x.intro);
  return {
    ...(intro ? { intro } : {}),
    ...(isStyle(x.style) ? { style: x.style } : {}),
    brandId: typeof x.brandId === "string" && /^b[a-z0-9]{9}$/.test(x.brandId) ? x.brandId : null,
    ...(Array.isArray(x.previews) && x.previews.length ? { previews: x.previews } : {}),
    ...(x.retake ? { retake: x.retake } : {}),
    ...(Array.isArray(x.hooks?.cuts) ? { hooks: x.hooks } : {}),
    ...(Array.isArray(x.hookDraft?.items) ? { hookDraft: x.hookDraft } : {}),
    ...(Array.isArray(x.hookAlts) && x.hookAlts.length ? { hookAlts: normalizeHookAlts(x.hookAlts) } : {}),
    script: String(x.script ?? "").slice(0, 40000),
    prompt: typeof x.prompt === "string" && x.prompt.trim() ? x.prompt.slice(0, 19000) : DEFAULT_PROMPT,
    ...(x.outfit && (x.personaId || x.avatarId) ? { outfit: parseOutfit(x.outfit) } : {}),
    ...(x.accessories?.length ? { accessories: parseAccessories(x.accessories) } : {}),
    personaId: Number.isSafeInteger(x.personaId) && x.personaId > 0 ? x.personaId : null,
    avatar: !x.personaId && typeof x.avatar === "string" && /^a[a-z0-9]{11}$/.test(x.avatar) ? x.avatar : null,
    avatarId: !x.personaId && typeof x.avatarId === "string" && /^v[a-z0-9]{11}$/.test(x.avatarId) ? x.avatarId : null,
    from: typeof x.from === "string" && /^p[a-z0-9]{9}$/.test(x.from) ? x.from : null,
    settings,
    segments: (Array.isArray(x.segments) ? x.segments : []).slice(0, 60).map((s: any) => normalizeSegment(s, settings)),
  };
}
export const formatFor = (a: PlanSettings["aspect"]) =>
  a === "16:9" || a === "4:3" ? "16:9" : a === "1:1" ? "1:1" : a === "3:4" ? "4:5" : "9:16";
export const FAST = 4;
export const pace = (s: Pick<Segment, "text" | "dur">) => words(s.text) / Math.max(1, s.dur - 1);
export const inFlight = (s: Segment) => s.status === "queued" || s.status === "running";
export function sceneIdFor(planId: string, segId: string) {
  let h1 = 0x811c9dc5,
    h2 = 0x01000193;
  for (const c of `${planId}:${segId}`) {
    const k = c.charCodeAt(0);
    h1 = Math.imul(h1 ^ k, 16777619) >>> 0;
    h2 = Math.imul(h2 + k, 2654435761) >>> 0;
  }
  return "q" + (h1.toString(36) + h2.toString(36)).padEnd(11, "0").slice(0, 11);
}
export function needsTranscriptReview(s: Pick<Segment, "status" | "asset" | "review" | "error" | "speechWarning">) {
  if (s.status === "succeeded") return !!s.asset && !!s.speechWarning;
  if (s.status !== "failed" || !s.asset) return false;
  return (
    s.review === "Transcript review" ||
    /Speech differs from the script|No spoken script|No speech detected|Unusable speech timings/.test(s.error || "")
  );
}
export interface Waiting {
  n: number;
  state: "draft" | "queued" | "making" | "preparing" | "review" | "failed";
}
export function mergeFills<
  T extends {
    scenes: {
      id: string;
      clip: string | null;
      trim: {
        start: number;
        end: number | null;
      };
    }[];
  },
>(local: T, server: T, ids: Iterable<string>): T {
  const want = new Set(ids);
  const got = new Map(server.scenes.filter((x) => want.has(x.id) && x.clip).map((x) => [x.id, x]));
  let changed = false;
  const scenes = local.scenes.map((x) => {
    const g = got.get(x.id);
    if (!g || x.clip) return x;
    changed = true;
    return { ...x, clip: g.clip, trim: g.trim };
  });
  return changed ? { ...local, scenes } : local;
}
export function newPlanSpec(data: Pick<PlanData, "prompt" | "settings">) {
  const style = /\bmic(rophone)?s?\b/i.test(data.prompt || "") ? { audio: { room: "off" } } : {};
  return { format: formatFor(data.settings.aspect), style, scenes: [] };
}
export function segmentPrompt(data: PlanData, seg: Segment, videoPrompt = "") {
  const delivery = data.hooks?.cuts.find((c) => c.id === seg.id)?.delivery;
  const prompt = buildPrompt(delivery ? delivery + "\n" + data.prompt : data.prompt, seg.correction || seg.text);
  return videoPrompt.trim() ? videoPrompt.trim() + "\n" + prompt : prompt;
}
