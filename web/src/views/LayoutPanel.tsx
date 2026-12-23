import { useEffect, useRef, type ReactNode } from "react";
import type { Asset } from "../lib/api";
import {
  cardOf,
  frameOf,
  isLayout,
  LAYOUTS,
  LAYOUT_LABEL,
  layoutOf,
  pickSolo,
  soloOf,
  withLayout,
  zoomAt,
  type Card,
} from "../lib/framed";
import { compositeFrame } from "../lib/preview";
import type { Scene } from "../lib/spec";
type Up = (fn: (s: Scene) => Scene, merge?: boolean) => void;
const HINT = {
  green: "The person cut out over the background.",
  mix: "Only the person for the first few seconds, then green screen.",
  full: "The clip fills the frame. The background is not used.",
  photo: "The background fills the frame. You only hear the voice.",
  card: "The clip fills the frame, with the background as a small photo on top.",
};
export function LayoutPanel({
  sc,
  local,
  dur,
  hasPhoto,
  clip,
  upScene,
  seekLocal,
}: {
  clip: Asset | null;
  sc: Scene;
  local: number;
  dur: number;
  hasPhoto: boolean;
  upScene: Up;
  seekLocal: (t: number) => void;
}) {
  const kind = layoutOf(sc),
    solo = soloOf(sc, dur),
    f = frameOf(sc),
    c = cardOf(sc);
  const card = (ch: Partial<Card>, merge = true) => upScene((s) => ({ ...s, card: { ...cardOf(s), ...ch } }), merge);
  const cutAt = f.cuts.filter((x) => local >= x.t).length - 1;
  const setZoom = (zoom: number) =>
    upScene((s) => {
      const g = frameOf(s);
      return {
        ...s,
        frame: cutAt < 0 ? { ...g, zoom } : { ...g, cuts: g.cuts.map((x, i) => (i === cutAt ? { ...x, zoom } : x)) },
      };
    }, true);
  const row = (label: string, value: string, input: ReactNode) => (
    <div className="prow">
      <label>{label}</label>
      {input}
      <span className="val">{value}</span>
    </div>
  );
  return (
    <>
      <div className="prow">
        <label htmlFor="scene-look">Look</label>
        <select
          id="scene-look"
          value={sc.layout ?? "green"}
          onChange={(e) => {
            const v = e.target.value;
            upScene((s) => {
              const n = withLayout(s, isLayout(v) ? v : null);
              return v === "mix" && clip && !n.solo ? { ...n, solo: pickSolo(n, clip, dur) } : n;
            });
          }}
        >
          {(["green", ...LAYOUTS] as const).map((k) => (
            <option key={k} value={k}>
              {LAYOUT_LABEL[k]}
            </option>
          ))}
        </select>
      </div>
      <span className="muted">
        {HINT[sc.layout ?? "green"]}
        {(sc.layout === "photo" || sc.layout === "card") && !hasPhoto ? " Choose a photo below." : ""}
      </span>
      {solo && (
        <>
          <div className="prow">
            <label>Only the person</label>
            <input
              className="num"
              type="number"
              aria-label="Full frame start"
              min={0}
              max={dur}
              step={0.1}
              value={Math.round(solo.s * 10) / 10}
              onChange={(e) => {
                const s = Math.min(dur - 0.5, Math.max(0, Number(e.target.value) || 0));
                upScene((x) => ({ ...x, solo: { s, e: Math.min(dur, s + solo.e - solo.s) } }), true);
              }}
            />
            <span className="muted">for</span>
            <input
              className="num"
              type="number"
              aria-label="Full frame seconds"
              min={0.5}
              max={dur}
              step={0.1}
              value={Math.round((solo.e - solo.s) * 10) / 10}
              onChange={(e) => {
                const n = Math.max(0.5, Number(e.target.value) || 0.5);
                upScene((x) => ({ ...x, solo: { s: solo.s, e: Math.min(dur, solo.s + n) } }), true);
              }}
            />
            <span className="muted">s</span>
          </div>
          <div className="btnrow">
            <button className="btn sm" onClick={() => seekLocal(solo.s + 0.05)}>
              Show it
            </button>
            <button
              className="btn sm"
              disabled={local > dur - 0.6}
              onClick={() =>
                upScene((x) => ({
                  ...x,
                  solo: { s: Math.round(local * 1000) / 1000, e: Math.min(dur, local + solo.e - solo.s) },
                }))
              }
            >
              Start at the playhead
            </button>
          </div>
        </>
      )}
      {(kind === "full" || kind === "card") && (
        <>
          {row(
            cutAt < 0 ? "Zoom" : `Zoom from ${f.cuts[cutAt].t.toFixed(1)} s`,
            `${Math.round(zoomAt(f, local) * 100)}%`,
            <input
              type="range"
              aria-label="Zoom"
              min={1}
              max={2}
              step={0.01}
              value={zoomAt(f, local)}
              onChange={(e) => setZoom(Number(e.target.value))}
            />,
          )}
          <div className="btnrow">
            <button
              className="btn sm"
              disabled={local < 0.1 || local > dur - 0.1 || f.cuts.some((x) => Math.abs(x.t - local) < 0.1)}
              title="Jump to another zoom at the playhead"
              onClick={() =>
                upScene((s) => {
                  const g = frameOf(s),
                    t = Math.round(local * 1000) / 1000,
                    zoom = zoomAt(g, t) > 1.05 ? 1 : 1.15;
                  return { ...s, frame: { ...g, cuts: [...g.cuts, { t, zoom }].sort((a, b) => a.t - b.t) } };
                })
              }
            >
              Zoom cut at {local.toFixed(1)} s
            </button>
            {f.cuts.map((x, i) => (
              <span className="chip" key={x.t}>
                <button className="linkbtn" onClick={() => seekLocal(x.t + 0.001)}>
                  {x.t.toFixed(1)} s · {Math.round(x.zoom * 100)}%
                </button>
                <button
                  className="linkbtn"
                  aria-label={`Remove the zoom cut at ${x.t.toFixed(1)} seconds`}
                  onClick={() =>
                    upScene((s) => ({
                      ...s,
                      frame: { ...frameOf(s), cuts: frameOf(s).cuts.filter((_, j) => j !== i) },
                    }))
                  }
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        </>
      )}
      {kind === "card" && (
        <>
          {row(
            "Photo width",
            `${Math.round(c.w * 100)}%`,
            <input
              type="range"
              aria-label="Photo card width"
              min={0.2}
              max={1}
              step={0.01}
              value={c.w}
              onChange={(e) => card({ w: Number(e.target.value) })}
            />,
          )}
          {row(
            "Photo height",
            `${Math.round(c.h * 100)}%`,
            <input
              type="range"
              aria-label="Photo card height"
              min={0.08}
              max={0.6}
              step={0.01}
              value={c.h}
              onChange={(e) => card({ h: Number(e.target.value) })}
            />,
          )}
          <div className="prow">
            <label>Photo shows</label>
            <input
              className="num"
              type="number"
              aria-label="Photo card start"
              min={0}
              step={0.1}
              value={c.s}
              onChange={(e) => card({ s: Math.max(0, Number(e.target.value) || 0) })}
            />
            <span className="muted">to</span>
            <input
              className="num"
              type="number"
              aria-label="Photo card end"
              min={0}
              step={0.1}
              placeholder="end"
              value={c.e ?? ""}
              onChange={(e) => card({ e: e.target.value === "" ? null : Number(e.target.value) })}
            />
            <span className="muted">s</span>
          </div>
        </>
      )}
    </>
  );
}
export function useStill(clip: Asset | null, on: boolean, time: number, ready: () => void) {
  const still = useRef<HTMLCanvasElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const want = useRef(time),
    done = useRef(ready);
  want.current = time;
  done.current = ready;
  const url = on ? clip?.play || null : null;
  useEffect(() => {
    still.current = null;
    if (!url) return;
    const v = document.createElement("video"),
      tmp = document.createElement("canvas");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.src = url;
    video.current = v;
    const seek = () => {
      v.currentTime = Math.min(want.current, Math.max(0, (v.duration || 1e9) - 0.05));
    };
    const got = () => {
      const c = still.current ?? document.createElement("canvas");
      if (compositeFrame(v, c, tmp, false)) {
        still.current = c;
        done.current();
      }
      if (Math.abs(v.currentTime - want.current) > 0.05 && want.current < (v.duration || 0) - 0.05) seek();
    };
    v.addEventListener("loadeddata", seek, { once: true });
    v.addEventListener("seeked", got);
    return () => {
      v.removeEventListener("seeked", got);
      v.removeAttribute("src");
      v.load();
      video.current = null;
    };
  }, [url]);
  useEffect(() => {
    const v = video.current;
    if (v && v.readyState >= 2 && !v.seeking) v.currentTime = Math.min(time, Math.max(0, v.duration - 0.05));
  }, [time, url]);
  return still;
}
