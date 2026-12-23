import type { SfxKind } from "./spec";
const SR = 48000;
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type R = {
  u: (lo: number, hi: number) => number;
  n: () => number;
  r: () => number;
};
const gen = (seed: number): R => {
  const r = rng(seed);
  return {
    r,
    u: (lo, hi) => lo + r() * (hi - lo),
    n: () => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r()),
  };
};
function bandpass(x: Float32Array, fc: (i: number) => number, q: number) {
  const out = new Float32Array(x.length),
    k = 1 / q;
  let ic1 = 0,
    ic2 = 0;
  for (let i = 0; i < x.length; i++) {
    const g = Math.tan((Math.PI * Math.min(Math.max(fc(i), 20), SR * 0.45)) / SR);
    const a1 = 1 / (1 + g * (g + k)),
      a2 = g * a1,
      a3 = g * a2;
    const v3 = x[i] - ic2,
      v1 = a1 * ic1 + a2 * v3,
      v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    out[i] = v1;
  }
  return out;
}
const norm = (y: Float32Array) => {
  let p = 0;
  for (const v of y) p = Math.max(p, Math.abs(v));
  if (p > 0) for (let i = 0; i < y.length; i++) y[i] /= p;
  return y;
};
const noise = (n: number, g: R) => Float32Array.from({ length: n }, () => g.n());
function whoosh(g: R): [Float32Array, number] {
  const dur = g.u(0.35, 0.7),
    n = Math.floor(SR * dur),
    peak = g.u(0.55, 0.75),
    lo = g.u(250, 600),
    hi = g.u(2500, 6500);
  const t = (i: number) => i / (n - 1);
  const sweep = (i: number) => (t(i) < peak ? t(i) / peak : 1 - (t(i) - peak) / (1 - peak));
  let x = noise(n, g);
  if (g.r() < 0.5) {
    let c = 0;
    x = x.map((v) => ((c += v), c * 0.02 + v * 0.3));
  }
  const y = bandpass(x, (i) => lo * (hi / lo) ** sweep(i), g.u(0.8, 1.6));
  const a = g.u(1.6, 2.6),
    d = g.u(3, 6);
  for (let i = 0; i < n; i++) y[i] *= t(i) < peak ? (t(i) / peak) ** a : Math.exp((-(t(i) - peak) / (1 - peak)) * d);
  return [norm(y), peak * dur];
}
function pop(g: R): [Float32Array, number] {
  const n = Math.floor(SR * g.u(0.06, 0.12)),
    f0 = g.u(700, 1400),
    f1 = g.u(180, 400),
    k = g.u(0.008, 0.02),
    dec = g.u(0.018, 0.035),
    cl = g.u(0.15, 0.4);
  const y = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t / k))) / SR;
    y[i] = Math.sin(ph) * Math.exp(-t / dec) + g.n() * Math.exp(-t / 0.0015) * cl;
  }
  return [norm(y), 0];
}
function riser(g: R): [Float32Array, number] {
  const dur = g.u(1.1, 2.0),
    n = Math.floor(SR * dur),
    base = g.u(250, 500),
    top = g.u(5000, 9000),
    cur = g.u(1.2, 2.0);
  const t = (i: number) => i / (n - 1);
  const y = bandpass(noise(n, g), (i) => base * (top / 400) ** (t(i) ** cur), g.u(1.0, 2.5));
  const f0 = g.u(150, 260),
    oct = g.u(1.2, 2.2),
    amp = g.u(0.1, 0.35),
    e = g.u(1.8, 3.0);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (2 * Math.PI * f0 * 2 ** (t(i) * oct)) / SR;
    y[i] = (y[i] + Math.sin(ph) * amp) * t(i) ** e * Math.min(1, (n - i) / (SR * 0.012));
  }
  return [norm(y), dur];
}
function hit(g: R): [Float32Array, number] {
  const n = Math.floor(SR * g.u(0.35, 0.7)),
    f0 = g.u(90, 140),
    f1 = g.u(38, 55),
    k = g.u(0.04, 0.09),
    dec = g.u(0.12, 0.25);
  const snap = bandpass(noise(n, g), () => 2500, 0.7);
  const y = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t / k))) / SR;
    y[i] = Math.sin(ph) * Math.exp(-t / dec) + snap[i] * Math.exp(-t / 0.01) * 0.5;
  }
  return [norm(y), 0];
}
const MAKERS: Record<SfxKind, (g: R) => [Float32Array, number]> = { whoosh, pop, riser, hit };
const GAIN: Record<SfxKind, number> = { whoosh: 1.0, pop: 0.7, riser: 0.8, hit: 1.0 };
const KINDS: SfxKind[] = ["whoosh", "pop", "riser", "hit"];
export const POOLS = ["cut", "whip", "flash", "glitch", "zoom", "shake", "blur", "pop", "riser", "hit"] as const;
export type Pool = (typeof POOLS)[number];
const SYNTH: Record<Pool, SfxKind> = {
  cut: "whoosh",
  whip: "whoosh",
  blur: "whoosh",
  flash: "pop",
  glitch: "pop",
  pop: "pop",
  zoom: "hit",
  shake: "hit",
  hit: "hit",
  riser: "riser",
};
export interface SfxLibrary {
  sounds: Record<
    string,
    {
      file: string;
      anchor: number;
      end?: number;
    }
  >;
  pools: Record<string, string[]>;
  gain: Record<string, number>;
}
export function choose(seed: number, j: number, pool: Pool, names: string[]): [string, number, number] {
  const h = (Math.round(seed) * 31 + j * 17 + POOLS.indexOf(pool) * 7) % 1000003;
  return [names[h % names.length], 0.95 + (Math.floor(h / 7) % 11) * 0.01, 0.8 + (Math.floor(h / 77) % 5) * 0.05];
}
export function sfxEvents(
  starts: number[],
  total: number,
  texts: {
    text: string;
    s: number;
  }[][],
  kinds: SfxKind[],
  enters: string[] = [],
) {
  const out: [number, Pool][] = [];
  const cuts = starts.slice(1);
  if (kinds.includes("hit")) out.push([0, "hit"]);
  if (kinds.includes("whoosh"))
    cuts.forEach((c, k) => {
      const e = enters[k + 1];
      out.push([c, (POOLS as readonly string[]).includes(e) ? (e as Pool) : "cut"]);
    });
  if (kinds.includes("riser") && starts.length >= 3) out.push([starts[starts.length - 1], "riser"]);
  if (kinds.includes("pop"))
    texts.forEach((list, i) =>
      list.forEach((it) => {
        if (!it.text.trim()) return;
        const at = starts[i] + (it.s || 0);
        if (
          at < total &&
          cuts.every((c) => Math.abs(at - c) > 0.2) &&
          out.every(([t, k]) => k !== "pop" || Math.abs(at - t) > 0.15)
        )
          out.push([at, "pop"]);
      }),
    );
  return out.sort((a, b) => a[0] - b[0]);
}
export function sfxSound(at: number, pool: Pool, j: number, seed: number, volumeDb: number) {
  const kind = SYNTH[pool];
  const g = gen((seed * 1000003 + j * 97 + KINDS.indexOf(kind)) | 0);
  const [s, anchor] = MAKERS[kind](g);
  return {
    start: at - anchor,
    samples: s,
    gain: GAIN[kind] * 10 ** (volumeDb / 20) * g.u(0.8, 1.0),
    rate: SR,
    speed: 1,
  };
}
