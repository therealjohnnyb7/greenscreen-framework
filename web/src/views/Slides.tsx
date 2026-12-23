import { useEffect, useRef, useState } from "react";
import { compositeFrame, drawRedzone, drawText, img, type TextHit } from "../lib/preview";
import { slidePortrait } from "../lib/slideMask";
import { newText, type Scene, type Spec } from "../lib/spec";
import { api, type Asset, type Job } from "../lib/api";
import { PublishSends, usePublishSends } from "./Publisher";
import { useApp } from "../App";
import { Icon } from "../icons";
import "./slides.css";
export function ConvertButton({
  id,
  revision,
  menu = false,
}: {
  id: string;
  revision: () => Promise<number | null>;
  menu?: boolean;
}) {
  const { go, toast, features } = useApp();
  const [busy, setBusy] = useState(false);
  async function convert() {
    setBusy(true);
    try {
      const rev = await revision();
      if (rev == null) throw Error("Save this version before converting.");
      const result = await api.slideshow(id, rev);
      go({ view: "project", id: result.id });
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!features.ai) return null;
  return (
    <button
      className={menu ? "" : "btn sm"}
      role={menu ? "menuitem" : undefined}
      onClick={convert}
      disabled={busy}
      title="Make an editable slideshow in this folder, one slide per scene"
      aria-label="Convert to slideshow"
    >
      {busy ? <span className="spin" /> : <Icon n="copy" />}
      <span className={menu ? "" : "bl"}>{busy ? "Writing slides…" : menu ? "Convert to slideshow" : "Slideshow"}</span>
    </button>
  );
}
const W = 1080,
  H = 1350;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
function still(video: HTMLVideoElement) {
  const c = document.createElement("canvas");
  return compositeFrame(video, c, document.createElement("canvas")) ? c : null;
}
type SlideProps = {
  id: string;
  spec: Spec;
  index: number;
  select: (i: number) => void;
  assets: Map<string, Asset>;
  jobs: Job[];
  update: (fn: (s: Scene) => Scene, merge?: boolean) => void;
  rev: number;
  saved: boolean;
};
export function Slides({ id, spec, index, select, assets, jobs, update, rev, saved }: SlideProps) {
  const s = spec.scenes[index],
    pose = s.slide!;
  const clip = assets.get(s.clip || ""),
    bg = assets.get(s.background || "");
  const canvas = useRef<HTMLCanvasElement>(null),
    hits = useRef<TextHit[]>([]);
  const drag = useRef<{
    id: string;
    dx: number;
    dy: number;
    merge: boolean;
  } | null>(null);
  const [guide, setGuide] = useState(false),
    [vertical, setVertical] = useState(false);
  const [portrait, setPortrait] = useState<HTMLCanvasElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const requestedFrame = useRef(pose.at);
  requestedFrame.current = pose.at;
  const [warning, warn] = useState("");
  const sn = usePublishSends(id);
  const job = jobs.find(
    (j) => j.kind === "render" && j.project_rev === rev && j.quality === "final" && j.status !== "cancelled",
  );
  const [watch, setWatch] = useState(false);
  const [tick, redraw] = useState(0);
  const count = spec.scenes.length;
  const end = Math.max(s.trim.start, Math.min(s.trim.end ?? Infinity, clip?.meta.duration ?? s.dur) - 0.06);
  useEffect(() => {
    setPortrait(null);
    if (!clip) return;
    const v = document.createElement("video");
    let active = true;
    function fallback() {
      const pic = img(clip?.cutout, () => {
        if (active) fallback();
      });
      if (pic && active) setPortrait(slidePortrait(pic, spec.style.mask, requestedFrame.current));
    }
    if (clip.play) {
      video.current = v;
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.onloadedmetadata = () => {
        v.currentTime = clamp(requestedFrame.current, 0, Math.max(0, v.duration - 0.05));
      };
      v.onseeked = () => {
        const pic = still(v);
        if (pic && active) setPortrait(slidePortrait(pic, spec.style.mask, requestedFrame.current));
        else fallback();
      };
      v.onerror = fallback;
      v.src = clip.play;
    } else fallback();
    return () => {
      active = false;
      video.current = null;
      v.onloadedmetadata = v.onseeked = v.onerror = null;
      v.removeAttribute("src");
      v.load();
    };
  }, [clip?.id, clip?.play, clip?.cutout, spec.style.mask]);
  useEffect(() => {
    const v = video.current;
    if (!v || v.readyState < 1) return;
    const timer = setTimeout(() => {
      v.currentTime = clamp(pose.at, 0, Math.max(0, v.duration - 0.05));
    }, 60);
    return () => clearTimeout(timer);
  }, [pose.at]);
  useEffect(() => {
    const c = canvas.current?.getContext("2d");
    if (!c) return;
    const wake = () => redraw((n) => n + 1);
    const photo = img(bg?.image || bg?.thumb, wake);
    function backdrop(ctx: CanvasRenderingContext2D, height: number) {
      ctx.fillStyle = spec.style.bgColor;
      ctx.fillRect(0, 0, W, height);
      if (photo) {
        const scale = Math.max(W / photo.width, height / photo.height) * s.bg.zoom;
        const w = photo.width * scale,
          h = photo.height * scale;
        ctx.drawImage(photo, (W - w) * s.bg.x, (height - h) * s.bg.y, w, h);
        ctx.fillStyle = "rgba(0,0,0,.12)";
        ctx.fillRect(0, 0, W, height);
      }
    }
    c.save();
    if (vertical) {
      c.save();
      c.filter = "blur(38px)";
      backdrop(c, 1920);
      c.restore();
      c.translate(0, 285);
    }
    c.beginPath();
    c.rect(0, 0, W, H);
    c.clip();
    backdrop(c, H);
    if (portrait) {
      const w = W * pose.width,
        h = (w * 878) / 504;
      c.drawImage(portrait, pose.x * W - w / 2, pose.y * H - h / 2, w, h);
    }
    hits.current = s.texts.flatMap((t) => drawText(c, spec.style.captions, W, H, t, wake) ?? []);
    if (s.photoCue?.recreated && s.photoCue.label !== false)
      drawText(
        c,
        spec.style.captions,
        W,
        H,
        newText({ id: "disclosure", text: "Dramatization", x: 0.5, y: 0.058, size: 38, style: "dark" }),
        wake,
      );
    warn(
      hits.current.some(
        (t) =>
          t.w / 2 > Math.min(t.cx, W - t.cx) + 1 ||
          t.h / 2 > Math.min(t.cy, H - t.cy) ||
          Math.abs(t.cx - (s.texts.find((it) => it.id === t.id)?.x ?? 0.5) * W) > 2,
      )
        ? "Text crosses an edge. Drag it inward or reduce the size."
        : "",
    );
    if (guide) drawRedzone(c, W, H, 1);
    c.restore();
  }, [s, bg, portrait, spec.style, tick, guide, vertical]);
  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return [
      ((e.clientX - r.left) / r.width) * W,
      ((e.clientY - r.top) / r.height) * (vertical ? 1920 : H) - (vertical ? 285 : 0),
    ];
  }
  function down(e: React.PointerEvent<HTMLCanvasElement>) {
    const [x, y] = point(e);
    const hit = [...hits.current].reverse().find((t) => Math.abs(x - t.cx) < t.w / 2 && Math.abs(y - t.cy) < t.h / 2);
    if (
      !hit &&
      (!clip || Math.abs(x - pose.x * W) > (pose.width * W) / 2 || Math.abs(y - pose.y * H) > pose.width * W * 0.875)
    )
      return;
    drag.current = {
      id: hit?.id ?? "",
      dx: x - (hit?.cx ?? pose.x * W),
      dy: y - (hit?.cy ?? pose.y * H),
      merge: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    if (!d) return;
    const [px, py] = point(e),
      hit = hits.current.find((t) => t.id === d.id);
    const w = hit?.w ?? pose.width * W,
      h = hit?.h ?? (w * 878) / 504;
    const x = clamp(px - d.dx, w / 2 + 3, W - w / 2 - 3) / W,
      y = clamp(py - d.dy, h / 2 + 3, H - h / 2 - 3) / H;
    update(
      (sc) =>
        d.id
          ? { ...sc, texts: sc.texts.map((t) => (t.id === d.id ? { ...t, x, y } : t)) }
          : { ...sc, slide: { ...pose, x, y } },
      d.merge,
    );
    d.merge = true;
  }
  function range(title: string, v: number, min: number, max: number, step: number, change: (n: number) => void) {
    return (
      <label className="slide-range">
        {title}
        <output>{Number(v.toFixed(2))}</output>
        <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => change(+e.target.value)} />
      </label>
    );
  }
  return (
    <main className="slide-editor">
      <div className="slide-preview">
        <div className="seg">
          {["Carousel · 4:5", "Video · 9:16"].map((name, i) => (
            <button key={i} aria-pressed={vertical === !!i} onClick={() => setVertical(!!i)}>
              {name}
            </button>
          ))}
        </div>
        <canvas
          ref={canvas}
          width={W}
          height={vertical ? 1920 : H}
          aria-label={"Slide " + (index + 1)}
          onPointerDown={down}
          onPointerMove={move}
          onLostPointerCapture={() => (drag.current = null)}
        />
        <div className="slide-nav">
          {spec.scenes.map((sc, i) => (
            <button
              key={sc.id}
              className={"btn sm" + (i === index ? " primary" : "")}
              onClick={() => select(i)}
              aria-current={i === index ? "step" : undefined}
              aria-label={"Slide " + (i + 1)}
            >
              {i + 1}
            </button>
          ))}
        </div>
        <label>
          <input type="checkbox" checked={guide} onChange={() => setGuide(!guide)} /> Safe area
        </label>
      </div>
      <aside className="slide-fields">
        <h2>
          Slide {index + 1} of {count}
        </h2>
        <div className="muted">Drag text and the presenter on the slide. Both formats share your changes.</div>
        {warning && (
          <div role="alert" className="note bad">
            {warning}
          </div>
        )}
        {s.texts.map((t, i) => (
          <div key={t.id}>
            <label className="lbl" htmlFor={t.id}>
              {i ? "Supporting text" : "Headline"}
            </label>
            <textarea
              id={t.id}
              rows={2}
              maxLength={150}
              value={t.text}
              onChange={(e) => {
                const text = e.target.value;
                update((sc) => ({ ...sc, texts: sc.texts.map((a) => (a.id === t.id ? { ...a, text } : a)) }));
              }}
            />
            {range("Text size", t.size, 24, 110, 1, (size) =>
              update((sc) => ({ ...sc, texts: sc.texts.map((a) => (a.id === t.id ? { ...a, size } : a)) })),
            )}
          </div>
        ))}
        {s.texts.length < 2 && (
          <button
            className="btn sm"
            onClick={() =>
              update((sc) => ({ ...sc, texts: [...sc.texts, newText({ size: 52, y: 0.77, style: "dark" })] }))
            }
          >
            Add supporting text
          </button>
        )}
        {clip && (
          <>
            {range("Presenter width (%)", pose.width * 100, 12, 68, 1, (percent) => {
              const width = percent / 100;
              const halfHeight = (width * W * 878) / (2 * H * 504);
              update((sc) => ({
                ...sc,
                slide: {
                  ...pose,
                  width,
                  x: clamp(pose.x, width / 2, 1 - width / 2),
                  y: clamp(pose.y, halfHeight, 1 - halfHeight),
                },
              }));
            })}
            {range("Still frame (s)", pose.at, s.trim.start, end, 0.03, (at) =>
              update((sc) => ({ ...sc, slide: { ...pose, at } })),
            )}
          </>
        )}
        {bg && (
          <details>
            <summary>Background crop</summary>
            {(["x", "y", "zoom"] as const).map((k) => (
              <div key={k}>
                {range(
                  k === "x" ? "Horizontal" : k === "y" ? "Vertical" : "Zoom",
                  s.bg[k],
                  k === "zoom" ? 1 : 0,
                  k === "zoom" ? 4 : 1,
                  0.01,
                  (v) => update((sc) => ({ ...sc, bg: { ...sc.bg, [k]: v } })),
                )}
              </div>
            ))}
          </details>
        )}
        {range("Hold in video (s)", s.dur, 0.5, 15, 0.5, (dur) => update((sc) => ({ ...sc, dur })))}
        <h3>Carousel + video</h3>
        {!saved || !job ? (
          <div className="muted">Export to get {count} ordered photos and a vertical MP4.</div>
        ) : job.status === "failed" ? (
          <div role="alert">{job.error}</div>
        ) : job.status === "done" ? (
          <>
            <div className="slide-nav">
              <a className="btn sm" href={`/api/jobs/${job.id}/slides`}>
                Photos (.zip)
              </a>
              <a className="btn sm" href={job.download!}>
                Video (.mp4)
              </a>
              <button className="btn sm" onClick={() => setWatch(!watch)}>
                {watch ? "Hide" : "Play"}
              </button>
            </div>
            {watch && <video controls playsInline autoPlay src={job.video!} />}
            <PublishSends sends={sn.sends} job={job.id} reload={sn.load} />
          </>
        ) : (
          <span>
            {job.message || job.status} · {Math.round(job.progress * 100)}%
          </span>
        )}
      </aside>
    </main>
  );
}
