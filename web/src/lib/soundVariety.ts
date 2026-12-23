import { respeed, ROOM_PRESETS, type SfxKind, type Spec } from "./spec";
import type { Enter } from "./enter";
export const MUSIC_PREFIX = "Music - ";
export type Track = {
  id: string;
  duration: number;
};
const pick = <T>(list: readonly T[], r = Math.random()) => list[Math.floor(r * list.length) % list.length];
const between = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
export function fingerprint(spec: Spec) {
  const a = spec.style.audio;
  const speed = spec.scenes.find((s) => s.clip)?.speed ?? 1;
  return [
    spec.style.motion,
    a.music,
    a.pitch,
    a.pitchShift,
    speed,
    a.sfx.on ? a.sfx.kinds.join("+") : "-",
    spec.scenes.map((s) => s.enter).join(","),
  ].join("|");
}
export function varyMotion(spec: Spec, previous: Spec[] = []): Spec {
  const mirror = previous.length % 2 === 1;
  return {
    ...spec,
    style: { ...spec.style, motion: "none" },
    scenes: spec.scenes.map((s) => ({
      ...s,
      mirror: !!s.clip && mirror,
      ...(s.photoCue?.recreated ? { photoCue: { ...s.photoCue, label: false } } : {}),
    })),
  };
}
export function varySpeed(spec: Spec, previous: Spec[] = []): Spec {
  const base = spec.scenes.find((s) => s.clip)?.speed ?? 1;
  const used = new Set(previous.map((p) => round((p.scenes.find((s) => s.clip)?.speed ?? 1) / base)));
  let f = 1;
  for (let n = 0; n < 50 && (Math.abs(f - 1) < 0.015 || (n < 40 && used.has(f))); n++) f = round(between(0.96, 1.06));
  if (Math.abs(f - 1) < 0.015) f = 1.04;
  return { ...spec, scenes: spec.scenes.map((sc) => (sc.clip ? respeed(sc, sc.speed * f) : sc)) };
}
export function varySound(
  spec: Spec,
  tracks: Track[],
  previous: Spec[] = [],
  total = 0,
  batch: Spec[] = previous,
): Spec {
  if (!tracks.length && !spec.style.audio.music) throw Error("Vary needs a ready music track in the library.");
  const used = new Set(batch.map((p) => p.style.audio.music));
  const taken = new Set(previous.map((p) => p.style.audio.music));
  const fresh = tracks.some((t) => t.id !== spec.style.audio.music && !used.has(t.id) && !taken.has(t.id));
  const avoid = fresh ? new Set([...used, ...taken]) : taken;
  const shifts = [spec.style.audio.pitchShift, ...previous.map((p) => p.style.audio.pitchShift)];
  const seen = new Set(previous.map(fingerprint));
  let out = spec;
  for (let attempt = 0; attempt < 20; attempt++) {
    out = once(spec, tracks, avoid, total, shifts);
    const a = out.style.audio;
    if (
      !seen.has(fingerprint(out)) &&
      !batch.some(
        (p) =>
          (a.music === p.style.audio.music && a.musicStart === p.style.audio.musicStart) ||
          p.scenes.map((s) => s.enter).join() === out.scenes.map((s) => s.enter).join(),
      )
    )
      break;
  }
  return out;
}
export function pickShift(previous: number[]) {
  const all = Array.from({ length: 10 }, (_, i) => round(0.6 + i * 0.1, 1)).flatMap((v) => [v, -v]);
  if (!previous.length) return pick(all);
  const gap = (v: number) => Math.min(...previous.map((p) => Math.abs(p - v)));
  const best = Math.max(...all.map(gap));
  return pick(all.filter((v) => gap(v) >= best - 1e-9));
}
function once(spec: Spec, tracks: Track[], taken: Set<string | null>, total: number, shifts: number[] = []): Spec {
  const a = spec.style.audio;
  const own = a.music && !tracks.some((t) => t.id === a.music);
  let music = a.music,
    start = a.musicStart,
    length = tracks.find((t) => t.id === a.music)?.duration ?? 0;
  if (!own && tracks.length) {
    const fresh = tracks.filter((t) => t.id !== a.music && !taken.has(t.id));
    const t = pick(
      fresh.length
        ? fresh
        : tracks.filter((x) => x.id !== a.music).length
          ? tracks.filter((x) => x.id !== a.music)
          : tracks,
    );
    music = t.id;
    length = t.duration;
  }
  if (music && length > total + 15) start = Math.round(between(5, length - total - 8));
  const room = a.room;
  const preset = room === "off" ? null : ROOM_PRESETS[room];
  const kinds: SfxKind[] = [];
  if (spec.scenes.length > 1) kinds.push("whoosh");
  if (Math.random() < 0.6) kinds.push("pop");
  if (Math.random() < 0.5 && spec.scenes.length >= 3) kinds.push("riser");
  if (Math.random() < 0.35) kinds.push("hit");
  const sfxOn = kinds.length > 0;
  const enters: Enter[] = [];
  for (const [i] of spec.scenes.entries()) {
    const prev = enters[i - 1];
    if (i === 0) enters.push("none");
    else enters.push(pick((["zoom", "whip", "shake", "flash", "blur", "glitch"] as const).filter((e) => e !== prev)));
  }
  return {
    ...spec,
    style: {
      ...spec.style,
      audio: {
        ...a,
        music,
        musicStart: music ? start : 0,
        musicVolume: music ? -17 : a.musicVolume,
        pitch: Math.random() < 0.5 ? "keep" : "follow",
        roomSize: preset ? round(Math.min(1.2, preset[0] * between(0.75, 1.5))) : a.roomSize,
        roomWet: preset ? round(Math.min(1.2, preset[1] * between(0.6, 1.5))) : a.roomWet,
        roomSeed: Math.floor(Math.random() * 1e6),
        eqTilt: round(between(-2, 2.5), 1),
        pitchShift: pickShift(shifts),
        sfx: {
          on: sfxOn,
          volume: Math.round(between(-14, -8)),
          seed: Math.floor(Math.random() * 1e6),
          kinds: sfxOn ? kinds : a.sfx.kinds,
        },
      },
    },
    scenes: spec.scenes.map((sc, i) => ({ ...sc, enter: enters[i] })),
  };
}
