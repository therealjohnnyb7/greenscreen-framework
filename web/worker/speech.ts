import { spokenNumbers } from "../src/lib/spokenNumbers.ts";
import { modelLimits, words, type Segment, type PlanSettings } from "../src/lib/plan.ts";
type Word = {
  w: string;
  s: number;
  e: number;
};
const tokens = (text: string) =>
  spokenNumbers(text.normalize("NFKC"))
    .toLowerCase()
    .replace(/\b(gate)(keep)\b/g, "$1 $2")
    .replace(/\b(make)(up)\b/g, "$1 $2")
    .replace(/['’]/g, "")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
function optionalAnd(prev?: string, next?: string) {
  return (
    /^(hundred|thousand|million|billion|trillion)$/.test(prev ?? "") &&
    /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)$/.test(
      next ?? "",
    )
  );
}
const VOWEL = /[aeiouy]/;
export function soundsSame(t: string, word: string) {
  if (t.length < 6 || t.length !== word.length) return false;
  let diff = -1;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === word[i]) continue;
    if (diff >= 0) return false;
    diff = i;
  }
  return diff >= 0 && VOWEL.test(t[diff]) && VOWEL.test(word[diff]);
}
export function reviewSpeech(text: string, raw: unknown, duration: number) {
  const expected = tokens(text.replace(/\{[^{}]*\}/g, " ")).filter(
    (t, i, all) => t !== "and" || !optionalAnd(all[i - 1], all[i + 1]),
  );
  const heard: Word[] = Array.isArray(raw) ? raw : [];
  const fail = (reason: string) => ({ error: reason, trim: null });
  if (!expected.length) return fail("No spoken script. Check the directions.");
  if (!heard.length) return fail("No speech detected.");
  if (
    heard.some(
      (w, i) =>
        !w ||
        typeof w.w !== "string" ||
        !Number.isFinite(w.s) ||
        !Number.isFinite(w.e) ||
        w.s < 0 ||
        w.e < w.s ||
        w.s > duration ||
        (i && w.s < heard[i - 1].s),
    )
  )
    return fail("Unusable speech timings.");
  const exact = matchWords(expected, heard, duration);
  if (exact) return exact;
  const corrected: Word[] = [];
  for (let i = 0; i < heard.length; i++) {
    const word = heard[i],
      next = heard[i + 1];
    const compound = word.w + (next?.w ?? "");
    const scripted = text.split(/\s+/).find((t) => t.toLowerCase() === compound.toLowerCase() && /^[A-Z]{5,}$/.test(t));
    if (scripted && next && next.s - word.e < 0.25 && next.e >= word.e) {
      corrected.push({ w: scripted, s: word.s, e: next.e });
      i++;
    } else corrected.push(word);
  }
  const fixed = corrected.length < heard.length && matchWords(expected, corrected, duration);
  return fixed ? { ...fixed, captionWords: corrected } : mismatch(heard);
}
function matchWords(expected: string[], heard: Word[], duration: number) {
  const actual = heard
    .flatMap((w, i) => tokens(w.w).map((t) => ({ t, i })))
    .filter(({ t }, i, all) => t !== "and" || !optionalAnd(all[i - 1]?.t, all[i + 1]?.t));
  for (let j = 0; j + expected.length <= actual.length; j++) {
    if (
      !expected.every((t, k) => {
        const word = actual[j + k].t;
        if (t === word || soundsSame(t, word)) return true;
        return expected[k + 1] === "girl" && ((t === "ya" && word === "your") || (t === "your" && word === "ya"));
      })
    )
      continue;
    const a = actual[j].i,
      b = actual[j + expected.length - 1].i;
    if (actual[j - 1]?.i === a || actual[j + expected.length]?.i === b) continue;
    const first = heard[a],
      last = heard[b],
      prev = heard[a - 1],
      next = heard[b + 1];
    if ((prev && prev.e > first.s) || (next && next.s < last.e) || last.e <= first.s || last.e > duration + 0.1)
      continue;
    const start = prev ? Math.max(prev.e, first.s - 0.15) : first.s > 0.6 ? first.s - 0.25 : 0;
    const end = next ? Math.min(next.s, last.e + 0.15) : last.e + 0.4 < duration - 0.2 ? last.e + 0.4 : null;
    return { trim: { start, end }, error: null, removed: a + heard.length - b - 1 };
  }
  return null;
}
function mismatch(heard: Word[]) {
  return {
    trim: null,
    error:
      "Speech differs from the script. Heard “" +
      heard
        .map((w) => w.w)
        .join(" ")
        .slice(0, 320) +
      "”",
  };
}
export function repair(s: Segment, settings: PlanSettings) {
  const original = s.text
    .replace(/\{[^{}]*\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const line = original
    .replace(/^(?:(?:speaker|narrator|scene|voiceover|hook)\s*\d*\s*:\s*)+/i, "")
    .replace(/\[(?:pause|smiles?|laughs?|whispers?|sighs?)\]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const dur = Math.max(3, modelLimits(settings.model).min, Math.ceil(words(line) / settings.wps + 0.35));
  if (!tokens(line).length || /[{}]/.test(line) || dur > settings.maxSec) return null;
  const diagnosis =
    dur < s.dur ? "Shortened excess time" : dur > s.dur ? "Allowed more speaking time" : "Clarified delivery";
  return {
    dur,
    line,
    diagnosis: original === line ? diagnosis : "Removed delivery cues. " + diagnosis,
    instruction:
      "Say exactly this line once: " +
      JSON.stringify(line) +
      ". Do not speak directions, repeat words or improvise. Stay silent after the last word.",
  };
}
