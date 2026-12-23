import type { Room } from "./spec";
const PRESETS: Record<
  Exclude<Room, "off">,
  {
    rt60: number;
    wet: number;
    hp: number;
    lp: number;
  }
> = {
  room: { rt60: 0.45, wet: 0.45, hp: 140, lp: 10000 },
  strong: { rt60: 0.6, wet: 0.8, hp: 170, lp: 8500 },
};
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function impulse(ctx: BaseAudioContext, rt60: number): AudioBuffer {
  const sr = ctx.sampleRate,
    n = Math.floor(sr * rt60 * 1.2);
  const r = rng(5),
    ir = new Float32Array(n);
  for (const [d, g] of [
    [3.5, 0.55],
    [7, 0.45],
    [9.5, 0.4],
    [13, 0.35],
    [17, 0.3],
    [21, 0.27],
    [26, 0.22],
    [31, 0.2],
    [38, 0.16],
    [45, 0.13],
  ])
    ir[Math.floor((d * sr) / 1000)] += g * (r() < 0.5 ? -1 : 1);
  for (let i = Math.floor(0.008 * sr); i < n; i++) {
    const gauss = Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
    ir[i] += gauss * Math.exp((-6.9 * i) / sr / rt60) * 0.35;
  }
  let e = 0;
  for (const v of ir) e += v * v;
  const k = 1 / Math.sqrt(e || 1);
  for (let i = 0; i < n; i++) ir[i] *= k;
  const b = ctx.createBuffer(1, n, sr);
  b.copyToChannel(ir, 0);
  return b;
}
export const voiceGain = (lufs?: number | null) =>
  lufs == null ? 1 : 10 ** (Math.max(-14, Math.min(14, -20 - lufs)) / 20);
export class RoomMonitor {
  readonly ctx: AudioContext;
  private voice: GainNode;
  private dry: GainNode;
  private wet: GainNode;
  private conv: ConvolverNode;
  private hp: BiquadFilterNode;
  private mud: BiquadFilterNode;
  private pres: BiquadFilterNode;
  private lp: BiquadFilterNode;
  private out: GainNode;
  private room: Room | null = null;
  constructor(el: HTMLMediaElement) {
    const ctx = (this.ctx = new AudioContext());
    const src = ctx.createMediaElementSource(el);
    const f = (type: BiquadFilterType, freq: number, q = 0.707, gain = 0) => {
      const n = ctx.createBiquadFilter();
      n.type = type;
      n.frequency.value = freq;
      n.Q.value = q;
      n.gain.value = gain;
      return n;
    };
    this.voice = ctx.createGain();
    src.connect(this.voice);
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.out = ctx.createGain();
    this.conv = ctx.createConvolver();
    this.conv.normalize = false;
    const wetHp = f("highpass", 120),
      wetLp = f("lowpass", 5000);
    this.hp = f("highpass", 140);
    this.mud = f("peaking", 300, 1.4);
    this.pres = f("peaking", 2800, 1.2);
    this.lp = f("lowpass", 10000);
    this.voice.connect(this.dry).connect(this.hp);
    this.voice.connect(this.conv).connect(wetHp).connect(wetLp).connect(this.wet).connect(this.hp);
    this.hp.connect(this.mud).connect(this.pres).connect(this.lp).connect(this.out).connect(ctx.destination);
  }
  level(lufs?: number | null) {
    this.voice.gain.setValueAtTime(voiceGain(lufs), this.ctx.currentTime);
  }
  set(room: Room) {
    if (room === this.room) return;
    this.room = room;
    const t = this.ctx.currentTime;
    if (room === "off") {
      this.wet.gain.setValueAtTime(0, t);
      this.out.gain.setValueAtTime(1, t);
      this.hp.frequency.setValueAtTime(10, t);
      this.mud.gain.setValueAtTime(0, t);
      this.pres.gain.setValueAtTime(0, t);
      this.lp.frequency.setValueAtTime(20000, t);
      return;
    }
    const p = PRESETS[room];
    this.conv.buffer = impulse(this.ctx, p.rt60);
    this.wet.gain.setValueAtTime(p.wet, t);
    this.out.gain.setValueAtTime(1 / (1 + p.wet * 0.6), t);
    this.hp.frequency.setValueAtTime(p.hp, t);
    this.mud.gain.setValueAtTime(-3, t);
    this.pres.gain.setValueAtTime(2.5, t);
    this.lp.frequency.setValueAtTime(p.lp, t);
  }
  resume() {
    if (this.ctx.state !== "running") this.ctx.resume().catch(() => {});
  }
}
