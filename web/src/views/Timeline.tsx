import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import type { Asset } from "../lib/api";
import { RoomMonitor } from "../lib/roomAudio";
import { BedPlayer, preloadSfx } from "../lib/bedAudio";
import { compositeFrame, type FrameBus } from "../lib/preview";
import { layoutAt, layoutOf, soloOf } from "../lib/framed";
import { autoCaptions, retrim, sceneAt, type Scene, type Spec, type Timing } from "../lib/spec";
const MIN_LEN = 0.3;
const fmtT = (s: number, tenths = false) => {
  s = Math.max(0, s);
  const m = Math.floor(s / 60),
    r = s - m * 60;
  return `${m}:${tenths ? r.toFixed(1).padStart(4, "0") : String(Math.floor(r)).padStart(2, "0")}`;
};
export function Timeline({
  spec,
  assets,
  tm,
  t,
  seek,
  cur,
  playing,
  setPlaying,
  upSceneAt,
  bus,
  selText,
  onText,
}: {
  spec: Spec;
  assets: Map<string, Asset>;
  tm: Timing;
  t: number;
  seek: (t: number) => void;
  cur: number;
  playing: boolean;
  setPlaying: (p: boolean) => void;
  upSceneAt: (i: number, fn: (s: Scene) => Scene, merge?: boolean) => void;
  bus: React.MutableRefObject<FrameBus>;
  selText: string | null;
  onText: (scene: number, id: string, at: number) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLVideoElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [frozen, setFrozen] = useState<number | null>(null);
  const pps = frozen ?? Math.max(28, (width - 24) / Math.max(tm.total, 1));
  const full = Math.max(width - 24, tm.total * pps);
  const caps = useMemo(
    () =>
      spec.scenes.flatMap((sc, i) => {
        const clip = sc.clip ? assets.get(sc.clip) : null;
        const lines =
          sc.captions ??
          autoCaptions(
            clip?.words || [],
            sc.trim.start,
            sc.trim.end,
            spec.style.captions.maxWords,
            spec.style.captions.maxChars,
            spec.style.captions.lines,
            sc.speed,
          );
        return lines
          .filter((c) => c.s < tm.durs[i])
          .map((c, j) => ({
            key: `${sc.id}-${j}`,
            text: c.text,
            s: tm.starts[i] + c.s,
            e: tm.starts[i] + Math.min(c.e, tm.durs[i]),
          }));
      }),
    [spec, assets, tm],
  );
  const music = spec.style.audio.music ? assets.get(spec.style.audio.music) : null;
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * pps >= 56) || 300;
  const ticks: number[] = [];
  for (let x = 0; x <= tm.total + 0.001; x += step) ticks.push(Math.round(x * 100) / 100);
  const live = useRef({ spec, assets, tm, pps });
  live.current = { spec, assets, tm, pps };
  const monitor = useRef<RoomMonitor | null>(null);
  const bed = useRef<BedPlayer | null>(null);
  const reseek = useRef(false);
  useEffect(() => {
    preloadSfx();
  }, []);
  const room = spec.style.audio.room;
  const ensureAudio = () => {
    try {
      if (!monitor.current && media.current) monitor.current = new RoomMonitor(media.current);
      monitor.current?.set(room);
      monitor.current?.resume();
    } catch {}
    try {
      if (!bed.current) bed.current = new BedPlayer(monitor.current?.ctx ?? new AudioContext());
    } catch {}
  };
  useEffect(() => {
    monitor.current?.set(room);
  }, [room]);
  useEffect(
    () => () => {
      monitor.current?.ctx.close().catch(() => {});
    },
    [],
  );
  const tRef = useRef(t);
  const idxRef = useRef(-1);
  useEffect(() => {
    if (!playing) tRef.current = t;
  }, [t, playing]);
  useEffect(() => {
    const el = media.current!;
    if (!playing) {
      el.pause();
      return;
    }
    ensureAudio();
    {
      const { spec, assets, tm } = live.current;
      bed.current?.start(spec, assets, tm, tRef.current);
    }
    idxRef.current = -1;
    let raf = 0,
      lastNow = performance.now(),
      lastPush = 0,
      lastFrame = -1,
      stall = 0;
    const out = document.createElement("canvas"),
      tmp = document.createElement("canvas");
    const stop = (at: number) => {
      tRef.current = at;
      seek(at);
      setPlaying(false);
    };
    const step = (now: number) => {
      const { spec, assets, tm, pps } = live.current;
      const dt = Math.min(0.1, (now - lastNow) / 1000);
      lastNow = now;
      let tt = tRef.current;
      const i = sceneAt(tm, tt);
      if (i < 0 || tt >= tm.total) return stop(Math.min(tt, tm.total));
      const sc = spec.scenes[i];
      const clip = sc.clip ? assets.get(sc.clip) : null;
      const end = tm.starts[i] + tm.durs[i];
      if (i !== idxRef.current) {
        idxRef.current = i;
        bus.current.src = null;
        lastFrame = -1;
        stall = 0;
        monitor.current?.level(clip?.meta.lufs);
        const url = clip?.play || clip?.url;
        if (url) {
          const abs = new URL(url, location.href).href;
          if (el.src !== abs) el.src = abs;
          el.currentTime = sc.trim.start + (tt - tm.starts[i]) * sc.speed;
          el.playbackRate = sc.speed;
          el.preservesPitch = spec.style.audio.pitch !== "follow";
          el.play().catch(() => {});
        } else el.pause();
      }
      if (clip && el.playbackRate !== sc.speed) el.playbackRate = sc.speed;
      if (clip?.play || clip?.url) {
        if (el.ended) tt = end;
        else if (!el.paused && !el.seeking && el.readyState >= 3) {
          tt = tm.starts[i] + (el.currentTime - sc.trim.start) / sc.speed;
          stall = 0;
        } else if (el.readyState >= 3 && !el.seeking) {
          if ((stall += dt) > 0.5) {
            el.play().catch(() => {});
          }
          if (stall > 2) tt += dt;
        }
      } else tt += dt;
      if (
        clip?.play &&
        el.readyState >= 2 &&
        !el.seeking &&
        el.currentTime !== lastFrame &&
        compositeFrame(el, out, tmp, !layoutAt(sc, (el.currentTime - sc.trim.start) / sc.speed, tm.durs[i]))
      ) {
        lastFrame = el.currentTime;
        bus.current.src = out;
        bus.current.t = (el.currentTime - sc.trim.start) / sc.speed;
        bus.current.draw?.();
      }
      if (tt >= end - 0.005) {
        el.pause();
        if (i >= spec.scenes.length - 1) return stop(tm.total);
        tt = end + 0.0001;
      }
      tRef.current = tt;
      if (bed.current && (reseek.current || Math.abs(bed.current.expected() - tt) > 2)) {
        reseek.current = false;
        bed.current.start(spec, assets, tm, tt);
      }
      if (head.current) head.current.style.left = `${tt * pps}px`;
      const sv = scroll.current;
      if (sv && (tt * pps > sv.scrollLeft + sv.clientWidth - 40 || tt * pps < sv.scrollLeft))
        sv.scrollLeft = tt * pps - 40;
      if (now - lastPush > 90) {
        lastPush = now;
        seek(tt);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      el.pause();
      bed.current?.stop();
      bus.current.src = null;
      bus.current.draw?.();
    };
  }, [playing, seek, setPlaying, bus]);
  const drag = useRef<
    | {
        kind: "scrub";
      }
    | {
        kind: "trim";
        i: number;
        edge: "l" | "r";
        x0: number;
        s0: number;
        e0: number;
        full: number;
        sp: number;
        moved: boolean;
      }
    | {
        kind: "key";
        i: number;
        j: number;
        x0: number;
        t0: number;
        moved: boolean;
      }
    | {
        kind: "len";
        i: number;
        x0: number;
        d0: number;
        moved: boolean;
      }
    | null
  >(null);
  const timeAt = (clientX: number) => {
    const r = scroll.current!.getBoundingClientRect();
    return Math.min(tm.total, Math.max(0, (clientX - r.left + scroll.current!.scrollLeft - 12) / pps));
  };
  const jump = (x: number) => {
    tRef.current = x;
    idxRef.current = -1;
    reseek.current = true;
    seek(x);
  };
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const h = (e.target as HTMLElement).closest<HTMLElement>("[data-trim]");
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const kd = (e.target as HTMLElement).closest<HTMLElement>("[data-key]");
    if (kd) {
      const i = Number(kd.dataset.i),
        j = Number(kd.dataset.key);
      drag.current = { kind: "key", i, j, x0: e.clientX, t0: spec.scenes[i].keys[j].t, moved: false };
      setFrozen(pps);
      return;
    }
    if (h) {
      const i = Number(h.dataset.i);
      const sc = spec.scenes[i];
      const clip = sc.clip ? assets.get(sc.clip) : null;
      const fullLen = clip?.meta.duration || 0;
      if (!sc.clip) {
        drag.current = { kind: "len", i, x0: e.clientX, d0: sc.dur, moved: false };
        setFrozen(pps);
        return;
      }
      if (!fullLen) {
        drag.current = null;
        return;
      }
      drag.current = {
        kind: "trim",
        i,
        edge: h.dataset.trim as "l" | "r",
        x0: e.clientX,
        s0: sc.trim.start,
        e0: sc.trim.end ?? fullLen,
        full: fullLen,
        sp: sc.speed,
        moved: false,
      };
      setFrozen(pps);
      return;
    }
    drag.current = { kind: "scrub" };
    jump(timeAt(e.clientX));
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === "scrub") {
      jump(timeAt(e.clientX));
      return;
    }
    if (d.kind === "key") {
      if (!d.moved && Math.abs(e.clientX - d.x0) < 3) return;
      const first = !d.moved;
      d.moved = true;
      const nt = Math.round(Math.min(tm.durs[d.i], Math.max(0.05, d.t0 + (e.clientX - d.x0) / pps)) * 1000) / 1000;
      upSceneAt(d.i, (sc) => ({ ...sc, keys: sc.keys.map((k, j) => (j === d.j ? { ...k, t: nt } : k)) }), !first);
      return;
    }
    const dx = (e.clientX - d.x0) / pps;
    const first = !d.moved;
    d.moved = true;
    if (d.kind === "len") {
      const v = Math.round(Math.min(60, Math.max(0.5, d.d0 + dx)) * 10) / 10;
      upSceneAt(d.i, (sc) => ({ ...sc, dur: v }), !first);
      return;
    }
    const dc = dx * d.sp;
    if (d.edge === "l") {
      const s = Math.min(d.e0 - MIN_LEN, Math.max(0, d.s0 + dc));
      upSceneAt(d.i, (sc) => retrim(sc, s, sc.trim.end), !first);
    } else {
      const en = Math.max(d.s0 + MIN_LEN, Math.min(d.full, d.e0 + dc));
      upSceneAt(d.i, (sc) => retrim(sc, sc.trim.start, en >= d.full - 0.02 ? null : en), !first);
    }
  };
  const up = () => {
    const d = drag.current;
    if (d?.kind === "key") {
      if (d.moved) upSceneAt(d.i, (sc) => ({ ...sc, keys: [...sc.keys].sort((a, b) => a.t - b.t) }), true);
      else jump(tm.starts[d.i] + spec.scenes[d.i].keys[d.j].t);
    }
    drag.current = null;
    setFrozen(null);
  };
  const trimmed = drag.current?.kind === "trim" || drag.current?.kind === "len" ? drag.current.i : -1;
  return (
    <div className="tline" aria-label="Timeline">
      <div className="tlbar">
        <button
          className="iconbtn"
          aria-label={playing ? "Pause" : "Play"}
          title="Play / pause (Space)"
          disabled={!tm.total}
          onClick={() => {
            ensureAudio();
            if (!playing && t >= tm.total - 0.05) jump(0);
            setPlaying(!playing);
          }}
        >
          <Icon n={playing ? "pause" : "play"} />
        </button>
        <span className="tltime">
          {fmtT(t, true)} <span>/ {fmtT(tm.total, true)}</span>
        </span>
        <div className="grow" />
        <span className="tlhint">
          Drag a scene edge to trim · sound with the room effect and captions · mask and motion show in Preview
        </span>
      </div>
      <div
        className="tlscroll"
        ref={scroll}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <div className="tlin" style={{ width: full }}>
          <div className="tlruler">
            {ticks.map((x) => (
              <span key={x} style={{ left: x * pps }}>
                {step < 1 ? fmtT(x, true) : fmtT(x)}
              </span>
            ))}
          </div>
          <div className="tltrack sc">
            {spec.scenes.map((sc, i) => {
              const clip = sc.clip ? assets.get(sc.clip) : null;
              const bg = layoutOf(sc) === "full" && clip ? clip : sc.background ? assets.get(sc.background) : null;
              const w = tm.durs[i] * pps;
              return (
                <div
                  key={sc.id}
                  className={
                    "tlclip" + (i === cur ? " on" : "") + (i === trimmed ? " trimming" : "") + (w < 46 ? " tiny" : "")
                  }
                  style={{
                    left: tm.starts[i] * pps,
                    width: Math.max(4, w),
                    backgroundImage: bg?.thumb || bg?.image ? `url(${bg.thumb || bg.image})` : undefined,
                    backgroundColor: bg ? undefined : spec.style.bgColor,
                  }}
                  title={`Scene ${i + 1}: ${clip?.name || "no person"} · ${tm.durs[i].toFixed(1)} s`}
                >
                  {clip?.cutout && <img src={clip.cutout} alt="" />}
                  {[soloOf(sc, tm.durs[i])].map(
                    (o) =>
                      o && (
                        <i
                          key="solo"
                          className="tlsolo"
                          title={`Only the person: ${o.s.toFixed(1)}–${o.e.toFixed(1)} s`}
                          style={{ left: o.s * pps, width: (o.e - o.s) * pps }}
                        />
                      ),
                  )}
                  <span className="tlname">
                    <b>{i + 1}</b> {tm.durs[i].toFixed(1)}s
                  </span>
                  {sc.keys.map((k, j) => (
                    <i
                      key={j}
                      className="tlkey"
                      data-key={j}
                      data-i={i}
                      style={{ left: k.t * pps }}
                      title={`Keyframe ${k.t.toFixed(2)} s (${k.ease}) · click to go there, drag to move, right-click to delete`}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        drag.current = null;
                        setFrozen(null);
                        upSceneAt(i, (x) => ({ ...x, keys: x.keys.filter((_, jj) => jj !== j) }));
                      }}
                    />
                  ))}
                  {sc.clip && <i className="tlh l" data-trim="l" data-i={i} title="Trim the start" />}
                  <i
                    className="tlh r"
                    data-trim="r"
                    data-i={i}
                    title={sc.clip ? "Trim the end" : "Drag to set the length"}
                  />
                </div>
              );
            })}
          </div>
          <div className="tltrack cap">
            {caps.map((c) => (
              <span
                key={c.key}
                className="tlcap"
                style={{ left: c.s * pps, width: Math.max(3, (c.e - c.s) * pps - 2) }}
                title={c.text}
              >
                {c.text}
              </span>
            ))}
          </div>
          {spec.scenes.some((sc) => sc.texts.length) && (
            <div className="tltrack txt">
              {spec.scenes.flatMap((sc, i) =>
                sc.texts.map((x) => {
                  const s0 = tm.starts[i] + Math.min(x.s, tm.durs[i]),
                    s1 = tm.starts[i] + Math.min(x.e ?? tm.durs[i], tm.durs[i]);
                  return (
                    <span
                      key={sc.id + x.id}
                      className={"tltxt" + (x.id === selText && i === cur ? " on" : "")}
                      style={{ left: s0 * pps, width: Math.max(4, (s1 - s0) * pps - 2) }}
                      title={x.text}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onText(i, x.id, s0);
                      }}
                    >
                      T {x.text.replace(/\n/g, " ")}
                    </span>
                  );
                }),
              )}
            </div>
          )}
          {music && (
            <div className="tltrack mus">
              <span className="tlmus" style={{ width: tm.total * pps }}>
                <Icon n="mic" />
                {music.name}
              </span>
            </div>
          )}
          <div className="tlhead" ref={head} style={{ left: t * pps }} />
        </div>
      </div>
      <video ref={media} className="tlmedia" playsInline preload="none" muted={false} />
    </div>
  );
}
