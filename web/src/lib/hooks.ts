import { normalizeScene, retrim, timing, type Scene, type Spec } from "./spec";
import { stateAt } from "./keys";
export interface Creative {
  name: string;
  formula: string;
  delivery: string;
  backdrop: string;
  scene: Scene;
  example: string;
}
export interface HookStyle extends Creative {
  id: string;
}
export interface Concept extends Creative {
  selected: boolean;
  text: string;
}
export function creative(x: any): Creative {
  const field = (k: string) =>
    String(x?.[k] ?? "")
      .trim()
      .slice(0, 1200);
  return {
    name: field("name").slice(0, 80),
    formula: field("formula"),
    delivery: field("delivery"),
    backdrop: field("backdrop"),
    example: field("example"),
    scene: normalizeScene({
      ...x?.scene,
      clip: null,
      trim: null,
      captions: null,
      speed: 1,
      dur: Math.min(15, Math.max(3, Math.round(Number(x?.scene?.dur) || 5))),
    }),
  };
}
const spoken = (text: string) =>
  text
    .replace(/\{[^}]*\}/g, " ")
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
export function hookTarget(opening: unknown, maxSeconds: unknown, wps = 3.5) {
  const text = String(opening ?? "").trim();
  const words = spoken(text);
  if (words < 3) return null;
  const sentences = Math.max(
    1,
    text
      .replace(/\{[^}]*\}/g, " ")
      .split(/[.!?…]+(?:\s|$)/)
      .filter((x) => /[\p{L}\p{N}]/u.test(x)).length,
  );
  const limit = Math.floor((Math.max(3, Number(maxSeconds) || 15) - 1) * wps);
  const most = Math.max(6, Math.min(Math.ceil(words * 1.25), limit));
  if (limit < Math.ceil(words * 1.25)) {
    const top = Math.max(6, Math.floor(limit * 0.9));
    return { words, sentences, least: Math.min(top, Math.max(3, Math.floor(limit * 0.7))), most: top, limit };
  }
  const least = Math.min(most, Math.max(3, Math.floor(words * 0.75)));
  return { words, sentences, least, most, limit };
}
export const tidy = (text: string) =>
  text
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/[,;:]+(?=[.!?])/g, "")
    .replace(/([.!?])[,;:]+/g, "$1")
    .replace(/,{2,}/g, ",")
    .replace(/^[\s,;:.]+/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
const STOP = new Set(
  "a an the and or but so of to in on at for with from by is are was were be been it its it's this that these those they them their there here i i'm i've me my you you're your we our he she his her not no just very really what how why who when do does did don't have every each some any more most than then also only into over has had will would can could if as up out about all one".split(
    " ",
  ),
);
const tokens = (t: string) =>
  t
    .replace(/\{[^}]*\}/g, " ")
    .toLowerCase()
    .replace(/[’]/g, "'")
    .match(/[\p{L}\p{N}']+/gu) ?? [];
const grams = (t: string, n: number) => {
  const w = tokens(t);
  return new Set(w.slice(0, Math.max(0, w.length - n + 1)).map((_, i) => w.slice(i, i + n).join(" ")));
};
const sentencesOf = (t: string) =>
  t
    .replace(/\{[^}]*\}/g, " ")
    .split(/(?<=[.!?…])\s+/)
    .map((x) => x.trim())
    .filter((x) => /[\p{L}\p{N}]/u.test(x));
const stem = (w: string) => w.replace(/(?:ing|ed|es|s)$/, "");
const shares = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x));
const numbers = (t: string) =>
  new Set(
    tokens(t).filter(
      (w) =>
        /\d/.test(w) ||
        /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|percent|half|dozen)$/.test(
          w,
        ),
    ),
  );
const PRONOUN = /^(they|them|it|its|it's|this|these|those|that|he|she|his|her)\b/i;
const EXPERIENCE =
  /\b(i|we)\s+(?:(?:have|had|'ve|once|actually|used to|literally)\s+)?(worked|work|spent|tested|tried|bought|ate|saw|was|were|grew|ran|managed|used|visited|learned|found)\b|\bi'm (?:a|an)\b|\b(?:neither|nor) (?:have|did|do|am) i\b|\bmyself included\b|\bi (?:never|always|once)\b|\bi've (?:been|seen|done|had|watched)\b|\bmy (?:job|boss|manager|years|shift|store|wife|husband|kids?)\b/i;
const DETERMINER = new Set("the a an this that these those your my our their his her its".split(" "));
const VERBISH =
  /^(?:get|gets|got|know|knows|check|say|says|said|see|sees|saw|go|goes|went|do|does|did|make|makes|made|take|takes|took|think|mean|guess|swear|promise|bet|love|hate|want|need|tell|told|try|ask|pay|buy|miss|win|lose|stop|wait|watch|look|listen|read|happen|happens|matter|matters|work|works|cost|costs|trust|send|follow|save|skip)$/i;
const PLURAL_PRONOUN = /^(?:they|them|these|those|their)$/i;
export function bodyReferent(opening: unknown, body: unknown) {
  const b = String(body ?? "").trim();
  const m = b.match(PRONOUN);
  if (!m) return null;
  const last = sentencesOf(String(opening ?? ""))
    .slice(-1)
    .join(" ")
    .replace(/\{[^}]*\}/g, " ");
  if (/[,;:—–]/.test(last.replace(/[.!?…]+$/, ""))) return null;
  const all = last.match(/[\p{L}\p{N}'’]+/gu) ?? [];
  let i = 0;
  while (i < all.length && DETERMINER.has(all[i].toLowerCase())) i++;
  const words = all.slice(i);
  if (!words.length || words.length > 4) return null;
  if (words.some((w) => STOP.has(w.toLowerCase().replace(/’/g, "'")) || (w.length < 3 && !/\d/.test(w)))) return null;
  const head = words[words.length - 1].toLowerCase();
  if (/ly$/.test(head) || VERBISH.test(head) || VERBISH.test(words[0]) || /(?:ed|ing)$/.test(head)) return null;
  const plural = /[^s]s$/.test(head);
  if (PLURAL_PRONOUN.test(m[1]) !== plural) return null;
  return { pronoun: b.split(/\s+/)[0], words };
}
const PAST_I =
  /\b(?:i|we)\s+(?:\w+ed|spent|saw|ran|ate|bought|found|grew|knew|learned|made|met|paid|sat|stood|taught|thought|took|went|got|had|was|were)\b/i;
const FIRST = /\b(?:i|me|my|i'm|i've|i'd|we|our)\b/i;
export function keepCues(text: string, opening: string) {
  const norm = (c: string) => c.toLowerCase().replace(/\s+/g, " ").trim();
  const allowed = (String(opening).match(/\{[^}]*\}/g) ?? []).map(norm);
  const kinds = new Set(allowed);
  let left = allowed.length;
  return tidy(
    text
      .replace(/\s*[([][a-z]+(?: [a-z]+)?[)\]]\s*/g, " ")
      .replace(/\s*\{[^}]*\}\s*/g, (m) => (kinds.has(norm(m)) && left-- > 0 ? ` ${m.trim()} ` : " ")),
  );
}
export function hookIssues(
  texts: string[],
  ctx: {
    opening: string;
    body?: string;
    most?: number;
    story?: string;
  },
) {
  const opening = String(ctx.opening || ""),
    body = String(ctx.body || "");
  const source = opening + " " + body + " " + (ctx.story || "");
  const original = sentencesOf(opening).map((x) => tokens(x).join(" "));
  const all = sentencesOf(opening);
  const origLast = all.length > 1 ? grams(all[all.length - 1], 5) : new Set<string>();
  const body4 = grams(
    body
      .split(/(?<=[.!?])\s+/)
      .slice(0, 3)
      .join(" "),
    4,
  );
  const orig3 = grams(opening, 3);
  const openWords = new Set(tokens(opening).map(stem));
  const bodyLines = sentencesOf(body).map((x) =>
    [
      ...new Set(
        tokens(x)
          .filter((w) => w.length > 2 && !STOP.has(w))
          .map(stem),
      ),
    ].filter((w) => !openWords.has(w)),
  );
  const bodyWords = bodyLines[0] ?? [];
  const giveaway = Math.min(3, Math.max(2, Math.ceil(bodyWords.length / 2)));
  const ref = bodyReferent(opening, body);
  const firstBody = ref?.pronoun ?? "";
  const referent = ref?.words ?? [];
  const sourceNumbers = numbers(source);
  const sourceFirst = EXPERIENCE.test(source);
  const voice = (t: string) => t.replace(/\b(?:let me|trust me|show me|hear me out|believe me|thank me later)\b/gi, "");
  const sourceI = FIRST.test(voice(source));
  const contrast =
    /\b(?:it'?s|it is|that'?s|this is|i'?m) not\b|\bisn'?t (?:about|the)\b|\bnot (?:the|about|what)\b[^.?!]*[.?!,—-]\s*it'?s\b/i;
  const origContrast = contrast.test(opening);
  const lasts = texts.map((t) => tokens(sentencesOf(t).slice(-1).join(" ")).join(" "));
  return texts.map((text, i) => {
    const out: string[] = [];
    const n = spoken(text);
    if (ctx.most && n > ctx.most) out.push(`has ${n} words, more than the clip can hold (${ctx.most})`);
    const mine = sentencesOf(text);
    const copied = mine.filter((s) => original.includes(tokens(s).join(" ")) && tokens(s).length > 3);
    if (copied.length) out.push(`copies the original sentence "${copied[0]}"`);
    const echo = shares(grams(mine.slice(-2).join(" "), 5), origLast);
    if (!copied.length && echo.length) out.push(`reuses the original ending ("${echo[0]}")`);
    const lifted = shares(grams(text, 5), grams(opening, 5));
    if (!copied.length && !echo.length && lifted.length) out.push(`reuses the original's words ("${lifted[0]}")`);
    const t3 = grams(text, 3);
    if (t3.size >= 6 && shares(t3, orig3).length / t3.size > 0.4)
      out.push("rewords the original instead of a new angle");
    const reveal = shares(grams(text, 4), body4);
    const said = new Set(tokens(text).map(stem));
    const reworded =
      bodyLines.map((l) => l.filter((w) => said.has(w))).find((r, k) => r.length >= (k ? 3 : giveaway)) ?? [];
    if (reveal.length) out.push(`repeats what the body says ("${reveal[0]}")`);
    else if (reworded.length) out.push(`gives away what the body says (${reworded.join(", ")})`);
    for (let j = 0; j < i; j++) {
      if (lasts[i] && lasts[i] === lasts[j]) out.push(`ends with the same sentence as item ${j + 1}`);
      else if (shares(grams(text, 5), grams(texts[j], 5)).length > 1) out.push(`shares phrases with item ${j + 1}`);
    }
    if (
      referent.length &&
      !tokens(text).some((w) => w.replace(/'s$/, "") === referent[referent.length - 1].toLowerCase())
    )
      out.push(
        `never names "${referent.join(" ")}" (same number), so "${firstBody}" at the start of the body has nothing to refer to`,
      );
    const added = [...numbers(text)].filter((w) => !sourceNumbers.has(w));
    if (added.length) out.push(`adds a number the source never states ("${added[0]}")`);
    if ((!sourceFirst && EXPERIENCE.test(text)) || (!sourceI && PAST_I.test(text)))
      out.push("invents a personal experience the source never states");
    else if (!sourceI && FIRST.test(voice(text)))
      out.push("adds a first-person speaker (I / my) the original never uses");
    if (origContrast && contrast.test(text)) out.push(`reuses the original's "it's not X, it's Y" reveal`);
    return out;
  });
}
export const hookSeconds = (text: string, wps = 3.5) => Math.ceil(spoken(text) / wps + 1);
export function retime(scene: Scene, dur: number) {
  const f = dur / scene.dur;
  return normalizeScene({
    ...scene,
    dur,
    keys: scene.keys.map((k) => ({ ...k, t: k.t * f })),
    texts: scene.texts.map((t) => ({ ...t, s: t.s * f, e: t.e == null ? null : t.e * f })),
  });
}
export function bodyAfter(spec: Spec, seconds: number, duration: (id: string | null) => number) {
  const clock = timing(spec, duration);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > clock.total + 0.01)
    throw Error("Choose a cut within the timeline");
  const scenes: Scene[] = [];
  spec.scenes.forEach((s, i) => {
    const d = seconds - clock.starts[i];
    if (d <= 0.001) {
      scenes.push(s);
      return;
    }
    if (d >= clock.durs[i] - 0.001) return;
    const pose = stateAt({ ...s.nudge, h: s.height ?? spec.style.person.height, r: s.rot }, s.keys, d, 1080, 1920);
    const tail = retrim(s, s.trim.start + d * s.speed, s.trim.end);
    scenes.push({
      ...tail,
      ...(!s.clip ? { dur: clock.durs[i] - d, trim: s.trim } : {}),
      height: pose.h,
      nudge: { x: pose.x, y: pose.y },
      rot: pose.r,
      texts: s.texts
        .filter((t) => t.e == null || t.e > d)
        .map((t) => ({ ...t, s: Math.max(0, t.s - d), e: t.e == null ? null : t.e - d })),
    });
  });
  return scenes;
}
