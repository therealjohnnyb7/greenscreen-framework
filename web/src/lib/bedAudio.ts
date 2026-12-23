import type { Spec, Timing } from "./spec";
import type { Asset } from "./asset";
import { choose, sfxEvents, sfxSound, type SfxLibrary } from "./sfx";
let library: Promise<{
  lib: SfxLibrary;
  buffers: Map<string, AudioBuffer>;
} | null> | null = null;
export function preloadSfx() {
  try {
    loadLibrary(new OfflineAudioContext(1, 1, 48000));
  } catch {}
}
function loadLibrary(ctx: BaseAudioContext) {
  return (library ??= (async () => {
    try {
      const lib = (await (await fetch("/sfx/sfx.json")).json()) as SfxLibrary;
      const buffers = new Map<string, AudioBuffer>();
      await Promise.all(
        Object.entries(lib.sounds).map(async ([name, s]) => {
          const buf = await ctx.decodeAudioData(await (await fetch("/sfx/" + s.file)).arrayBuffer());
          const data = buf.getChannelData(0);
          let peak = 0;
          const end = s.end ? Math.min(data.length, Math.floor(s.end * buf.sampleRate)) : data.length;
          for (let i = 0; i < end; i++) peak = Math.max(peak, Math.abs(data[i]));
          const out = ctx.createBuffer(1, end, buf.sampleRate);
          const o = out.getChannelData(0),
            fade = Math.min(end, Math.floor(0.025 * buf.sampleRate));
          for (let i = 0; i < end; i++)
            o[i] = (data[i] / (peak || 1)) * (s.end && i >= end - fade ? (end - i) / fade : 1);
          buffers.set(name, out);
        }),
      );
      return { lib, buffers };
    } catch {
      return null;
    }
  })());
}
export class BedPlayer {
  private music = new Audio();
  private sources: AudioBufferSourceNode[] = [];
  private origin = 0;
  private url = "";
  private run = 0;
  constructor(private ctx: AudioContext) {
    this.music.preload = "auto";
  }
  start(spec: Spec, assets: Map<string, Asset>, tm: Timing, t: number) {
    this.stop();
    const run = ++this.run;
    const a = spec.style.audio;
    const track = a.music ? assets.get(a.music) : null;
    if (track?.url) {
      const url = new URL(track.url, location.href).href;
      if (this.url !== url) {
        this.music.src = url;
        this.url = url;
      }
      const dur = Number(track.meta.duration) || 0;
      const at = a.musicStart + t;
      this.music.currentTime = dur > 0 ? at % dur : at;
      this.music.volume = Math.min(1, 10 ** (a.musicVolume / 20));
      this.music.play().catch(() => {});
    }
    this.origin = this.ctx.currentTime - t;
    if (!a.sfx.on || !a.sfx.kinds.length) return;
    const evs = sfxEvents(
      tm.starts,
      tm.total,
      spec.scenes.map((s) => s.texts),
      a.sfx.kinds,
      spec.scenes.map((s) => s.enter),
    );
    const vol = 10 ** (a.sfx.volume / 20);
    loadLibrary(this.ctx).then((loaded) => {
      if (run !== this.run) return;
      const t0 = this.ctx.currentTime - this.origin;
      evs.forEach(([at, pool], j) => {
        let buf: AudioBuffer,
          start: number,
          gain: number,
          speed = 1;
        const names = loaded?.lib.pools[pool];
        if (loaded && names?.length) {
          const [name, rate, g] = choose(a.sfx.seed, j, pool, names);
          buf = loaded.buffers.get(name)!;
          speed = rate;
          start = at - loaded.lib.sounds[name].anchor / rate;
          gain = g * (loaded.lib.gain[pool] ?? 1) * vol;
        } else {
          const s = sfxSound(at, pool, j, a.sfx.seed, a.sfx.volume);
          buf = this.ctx.createBuffer(1, s.samples.length, s.rate);
          buf.copyToChannel(s.samples, 0);
          start = s.start;
          gain = s.gain;
        }
        if (!buf || start + buf.duration / speed < t0) return;
        const src = this.ctx.createBufferSource();
        const g = this.ctx.createGain();
        g.gain.value = gain;
        src.buffer = buf;
        src.playbackRate.value = speed;
        src.connect(g).connect(this.ctx.destination);
        const when = this.origin + start;
        if (when >= this.ctx.currentTime) src.start(when);
        else src.start(this.ctx.currentTime, (this.ctx.currentTime - when) * speed);
        this.sources.push(src);
      });
    });
  }
  expected() {
    return this.ctx.currentTime - this.origin;
  }
  stop() {
    this.run++;
    this.music.pause();
    for (const s of this.sources)
      try {
        s.stop();
      } catch {}
    this.sources = [];
  }
}
