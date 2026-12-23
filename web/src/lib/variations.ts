import { autoCaptions, FORMATS, normalizeSpec, timing, type Scene, type Spec } from "./spec";
import { motionAt, poseAt, REDZONE } from "./geometry";
import type { Asset } from "./asset";
import { frameOf, layoutOf, varySolo } from "./framed";
import { looks, type Direction, type SceneDirection } from "./editDirection";
export { looks };
const bound = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
export type Sample = {
  light: number;
  color: number;
};
export type Cut = {
  direction: Direction;
  spec: Spec;
  moves: number;
  frames: number;
  durations: number[];
  lines: ReturnType<typeof autoCaptions>[];
};
function beats(sc: Scene, asset: Asset, duration: number, pace: number, d: SceneDirection) {
  const words = asset.words.map((w) => ({ t: (w.e - sc.trim.start) / sc.speed, w: w.w }));
  const moves: SceneDirection["moves"] = [];
  let last = 0,
    next = 0;
  while (duration - last > 6 || (next < d.moves.length && duration - last >= 3.65)) {
    if (moves.length === 60) throw Error("Split long talking clips into shorter scenes before varying them.");
    const low = last + 3,
      high = Math.min(duration - 0.6, last + 6);
    while (next < d.moves.length && d.moves[next].t < last + 1.5) next++;
    const request = d.moves[next];
    const move = request && request.t <= high + 0.65 ? request : null;
    if (!move && duration - last <= 6) break;
    if (move) next++;
    const goal = bound(move?.t ?? last + pace, low, high);
    let at = goal,
      score = 0;
    for (const word of words) {
      if (word.t < low || word.t > high) continue;
      const weight = (/[.,!?…:]$/.test(word.w) ? 0.55 : 0.23) - Math.abs(goal - word.t);
      if (weight > score) {
        at = word.t;
        score = weight;
      }
    }
    last = Math.round(at * 1000) / 1000;
    moves.push({ t: last, x: move?.x ?? 0.9 - (moves.at(-1)?.x ?? d.x), ease: move?.ease ?? "smooth" });
  }
  return moves;
}
export function clearSpeaker(spec: Spec, scene: Scene, clip: Asset, index: number, duration: number) {
  const [W, H] = FORMATS[spec.format];
  for (let frame = 0; frame <= Math.ceil(duration * spec.fps); frame++) {
    const t = Math.min(duration, frame / spec.fps);
    const p = poseAt(spec, scene, clip, t);
    const m = motionAt(spec.style.motion, W / 1080, scene.motionSeed ?? index, t);
    const c = Math.abs(Math.cos(p.rot + m.rot)),
      s = Math.abs(Math.sin(p.rot + m.rot));
    const dx = (c * p.g.vw + s * p.g.vh) / 2 + 9;
    const dy = (s * p.g.vw + c * p.g.vh) / 2 + 9;
    if (
      p.cx + m.dx - dx < 0 ||
      p.cx + m.dx + dx > W * (1 - REDZONE.right) ||
      p.cy + m.dy - dy < H * REDZONE.top ||
      p.cy + m.dy + dy > H * (1 - REDZONE.bottom)
    )
      return false;
  }
  return true;
}
function pathSamples(spec: Spec, sc: Scene, clip: Asset, duration: number) {
  const [W, H] = FORMATS[spec.format];
  const steps = Math.min(120, Math.ceil(duration * 4));
  return Array.from({ length: steps }, (_, i) => {
    const p = poseAt(spec, sc, clip, (i * duration) / steps);
    return { x: p.cx / W, y: p.cy / H, h: p.g.vh / H };
  });
}
type Path = ReturnType<typeof pathSamples>;
function similarity(a: Path, b: Path) {
  const distance = (i: number) =>
    Math.hypot((a[i].x - b[i].x) / 0.24, (a[i].y - b[i].y) / 0.18, (a[i].h - b[i].h) / 0.22);
  const same = a.reduce((sum, _, i) => sum + Math.max(0, 1 - distance(i)), 0) / a.length;
  return same + 0.6 * Math.max(0, 1 - distance(0));
}
export function describeCut(cut: Cut) {
  const round = (n: number) => Math.round(n * 100) / 100;
  return JSON.stringify({
    idea: cut.direction.title,
    order: cut.direction.order,
    scenes: cut.spec.scenes.map((s) => ({
      tilt: s.rot,
      open: [round(0.5 + s.nudge.x), s.height],
      moves: s.keys.map((k) => [k.t, round(0.5 + k.x), k.h, k.ease]),
    })),
  });
}
export function applyBackgrounds(spec: Spec, direction: Pick<Direction, "backgrounds" | "openingPhoto">) {
  for (const sc of spec.scenes) {
    if (sc.photoCue?.photoId) continue;
    const opening = sc.photoCue && direction.openingPhoto?.scene === sc.id ? direction.openingPhoto : undefined;
    const asset = direction.backgrounds?.[sc.id] ?? opening?.asset;
    if (!asset) continue;
    sc.background = asset;
    if (sc.photoCue) {
      sc.photoCue.asset = asset;
      if (opening) sc.photoCue.recreated = opening.recreated;
    }
  }
}
function backgroundZoom(sc: Scene, suggested: number, seed: number, previous: Pick<Cut, "spec">[]): number {
  const used = new Set(previous.map((c) => c.spec.scenes.find((s) => s.id === sc.id)?.bg.zoom));
  const bias = Math.round(((suggested - 1) / 0.35) * 2);
  const minimum = layoutOf(sc) === "card" ? 105 : 85;
  const size = (n: number) => {
    const band = (n * 5) % 13;
    return (minimum + Math.round(((153 - minimum) * band) / 12) + bias) / 100;
  };
  for (let i = 0; i < 13; i++) {
    const zoom = size(seed + i);
    if (Math.abs(zoom - sc.bg.zoom) >= 0.019 && !used.has(zoom)) return zoom;
  }
  return size(seed);
}
export function vary(
  input: Spec,
  assets: Map<string, Asset>,
  seed: number,
  direction: Direction,
  samples = new Map<string, Sample>(),
  previousCuts: Pick<Cut, "spec">[] = [],
): Cut {
  const spec = normalizeSpec(input);
  const order = direction.order ?? spec.scenes.map((_, i) => i + 1);
  spec.scenes = order.map((n) => spec.scenes[n - 1]);
  applyBackgrounds(spec, direction);
  direction = { ...direction, order, scenes: order.map((n) => direction.scenes[n - 1]) };
  const [W, H] = FORMATS[spec.format];
  const durations = timing(spec, (id) => assets.get(id || "")?.meta.duration || 0).durs;
  const cap = spec.style.captions;
  const lines: Cut["lines"] = [];
  const count = spec.scenes.filter((s) => s.clip).length;
  if (!count) throw Error("No talking clips yet.");
  const look = seed % looks.length;
  const speakers = spec.scenes.flatMap((s, i) => (s.clip && !layoutOf(s) ? [i] : []));
  const preferred = speakers.filter((i) => Math.abs(direction.scenes[i]?.tilt) >= 5);
  const tilted = new Set(direction.upright ? [] : preferred.slice(0, Math.floor(speakers.length / 4)));
  if (!direction.upright && speakers.length >= 4 && !tilted.size) {
    const middle = speakers.slice(1, -1);
    tilted.add(middle[(seed + previousCuts.length) % middle.length]);
  }
  let moves = 0,
    frames = 0,
    previousCenter = -1;
  spec.scenes.forEach((sc, i) => {
    const clip = assets.get(sc.clip || "");
    const duration = durations[i];
    if (sc.clip && (!clip || clip.status !== "ready" || !clip.meta.w || !clip.meta.h || !duration))
      throw Error("Scene " + (i + 1) + " needs a prepared clip.");
    if (sc.background && assets.get(sc.background)?.status !== "ready")
      throw Error("Wait for the background in scene " + (i + 1) + ".");
    lines.push(
      sc.captions ??
        autoCaptions(clip?.words || [], sc.trim.start, sc.trim.end, cap.maxWords, cap.maxChars, cap.lines, sc.speed),
    );
    const d = direction.scenes[i];
    if (!d) throw Error("Missing scene direction.");
    const sample = samples.get(sc.background || "");
    const n = seed * 17 + i * 7;
    const amount = (j: number) => 38 + ((seed * 7 + i * 11 + j * 5) % 17);
    const light = Math.sign(d.light) || ((sample?.light ?? 0.5) > 0.53 ? -1 : 1);
    const tone = (Math.sign(d.warmth) || 1) * (n % 2 ? -1 : 1);
    sc.adjust = {
      brightness: light * amount(1),
      contrast: amount(2),
      saturation: ((sample && sample.color > 0.45) || n % 5 === 0 ? -1 : 1) * amount(3),
      warmth: tone * amount(4),
      tint: -tone * amount(5),
      highlights: -amount(6),
      shadows: amount(7),
      vignette: amount(0),
      blur: 0,
    };
    sc.bg = { x: d.focus[0], y: d.focus[1], zoom: backgroundZoom(sc, d.zoom, seed + order[i] - 1, previousCuts) };
    sc.capPos = { x: d.caption[0], y: d.caption[1] };
    if (!clip || !sc.clip) return;
    if (layoutOf(sc) !== "photo") {
      const warm = seed % 2 ? 1 : -1;
      sc.speakerAdjust = {
        brightness: (seed % 4 < 2 ? 1 : -1) * (10 + (seed % 9)),
        contrast: 12 + ((seed * 3) % 13),
        saturation: (seed % 3 ? 1 : -1) * (12 + (seed % 11)),
        warmth: warm * (10 + (seed % 11)),
        tint: -warm * (5 + (seed % 6)),
        highlights: -(12 + ((seed * 5) % 13)),
        shadows: 12 + ((seed * 2) % 13),
        blur: 0,
        vignette: 0,
      };
    }
    let seedValue: number;
    do {
      seedValue = crypto.getRandomValues(new Uint32Array(1))[0];
    } while (seedValue < 1000 || seedValue === sc.motionSeed);
    sc.motionSeed = seedValue;
    if (layoutOf(sc)) {
      if (layoutOf(sc) !== "photo") {
        const zooms = beats(sc, clip, duration, [4.6, 3.5, 5.2][look], d);
        const tight = (112 + 3 * (n % 4)) / 100;
        sc.frame = {
          ...frameOf(sc),
          zoom: d.close ? tight : 1,
          cuts: zooms.map(({ t }, j) => ({ t, zoom: (j % 2 === 0) === d.close ? 1 : tight })),
        };
        moves += zooms.length;
      }
      frames += Math.ceil(duration * spec.fps);
      previousCenter = -1;
      return;
    }
    if (sc.layout === "mix") {
      const previous = previousCuts.flatMap(({ spec }) => {
        const match = spec.scenes.find((s) => s.id === sc.id && s.clip === sc.clip);
        return match?.solo ? [match.solo] : [];
      });
      sc.solo = varySolo(sc, clip, duration, seed + order[i] - 1, previous);
    }
    const rot = tilted.has(i) ? (Math.abs(d.tilt) >= 5 ? d.tilt : (n % 2 ? 1 : -1) * (6 + (n % 3))) : 0;
    const edits = beats(sc, clip, duration, [4.6, 3.5, 5.2][look], d);
    const crop = sc.crop;
    const ratio = ((H / W) * clip.meta.w!) / clip.meta.h!;
    const target = Math.max(0.6, d.size ?? [0.63, 0.68, 0.6][look]);
    const peak = Math.min(target, 0.67 / (ratio * (1 - crop.l - crop.r)), 0.68 / (1 - crop.t - crop.b));
    const references = [pathSamples(input, input.scenes[order[i] - 1], clip, duration)];
    for (const cut of previousCuts.slice(-4)) {
      const peer = cut.spec.scenes[i];
      const match = peer?.clip === sc.clip ? peer : (cut.spec.scenes.find((s) => s.clip === sc.clip) ?? peer);
      if (!match?.clip || cut.spec.format !== spec.format) continue;
      references.push(pathSamples(cut.spec, match, clip, duration));
    }
    const last = references.at(-1)!;
    const competing = last[0];
    const candidates: {
      scene: Scene;
      score: number;
      center: number;
    }[] = [];
    const lowWide = look === 2 ? 0.615 : 0.605;
    const highWide = look === 0 ? 0.36 : 0.33;
    sc.side = "center";
    for (let attempt = 0; attempt < 10; attempt++) {
      for (const mirror of [false, true])
        for (const invert of [false, true])
          for (const upper of [false, true]) {
            let previous = previousCenter;
            const pose = (j: number) => {
              const close = (j % 2 === 0) === (invert ? !d.close : d.close);
              const scale = close ? 1 - 0.032 * ((n + Math.floor(j / 2)) % 3) : 0.495 + 0.012 * ((n + j) % 4);
              const h = Math.max(0.1, peak * scale * (1 - attempt * 0.045));
              const half = (h * ratio * (1 - crop.l - crop.r)) / 2;
              const shift = Math.max(0.045, 0.406 - half - attempt * 0.012 - Math.abs(rot) * 0.007);
              const raw = j ? edits[j - 1].x : d.x;
              const desired = mirror ? 0.9 - raw : raw;
              const sign = desired >= 0.45 ? 1 : -1;
              let cx = 0.45 + sign * Math.min(shift, Math.max(Math.abs(desired - 0.45), close ? 0.08 : 0.21));
              if (Math.abs(cx - previous) < 0.14) cx = 0.45 + (previous > 0.45 ? -1 : 1) * Math.min(shift, 0.24);
              previous = cx;
              const cy = close
                ? 0.475 + Math.min(0.055, (0.68 - h) / 2) * (desired < 0.45 ? -1 : 1)
                : upper
                  ? highWide
                  : lowWide;
              return {
                x: cx - 0.5 - (h * ratio * (crop.l - crop.r)) / 2,
                y: cy - 1 - (30 * W) / 1080 / H + (h * (1 - crop.t + crop.b)) / 2,
                h,
                r: rot,
              };
            };
            const start = pose(0),
              center = previous;
            const keys = edits.map(({ t, ease }, j) => ({ t, ...pose(j + 1), ease }));
            const scene = normalizeSpec({
              scenes: [{ ...sc, nudge: { x: start.x, y: start.y }, height: start.h, rot, keys }],
            }).scenes[0];
            const path = pathSamples(spec, scene, clip, duration);
            const scores = references.map((ref) => similarity(path, ref));
            const score =
              Math.max(...scores) +
              scores.reduce((a, b) => a + b, 0) / scores.length +
              (mirror ? 0.1 : 0) +
              (invert ? 0.16 : 0) +
              (upper ? 0.04 : 0) +
              (upper && sc.texts.some((t) => t.y < 0.35) ? 0.55 : 0) +
              (Math.abs(center - previousCenter) < 0.1 ? 1 : 0) +
              (Math.abs(center - competing.x) < 0.13 && Math.abs(path[0].h - competing.h) < 0.12 ? 0.7 : 0);
            candidates.push({ scene, score, center });
          }
      candidates.sort((a, b) => a.score - b.score);
      const best = candidates.find((c) => clearSpeaker(spec, c.scene, clip, i, duration));
      if (best) {
        spec.scenes[i] = best.scene;
        previousCenter = best.center;
        moves += edits.length;
        frames += Math.ceil(duration * spec.fps);
        return;
      }
      candidates.length = 0;
    }
    throw Error("Scene " + (i + 1) + " needs manual framing.");
  });
  return { direction, spec, moves, frames, durations, lines };
}
