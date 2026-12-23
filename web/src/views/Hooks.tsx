import { IntroPicker } from "./CameraRoll";
import { BrandPicker } from "./PlanBackgrounds";
import { selectedPersona, usePersonas } from "./Persona";
import { spokenNumbers } from "../lib/spokenNumbers";
import { planLayout } from "../lib/planLayout";
import { BrowseBar, NoMatches, matches } from "./Browse";
import { styles } from "../lib/hookStyles";
import { useEffect, useRef, useState } from "react";
import { useApp } from "../App";
import { api, call, type Asset, type Project } from "../lib/api";
import { creative, hookSeconds, retime, type Concept, type Creative, type HookStyle } from "../lib/hooks";
import {
  carrySettings,
  DEFAULT_SETTINGS,
  DEFAULT_PROMPT,
  formatFor,
  sceneIdFor,
  splitScript,
  words,
  type Plan,
  type PlanData,
} from "../lib/plan";
import { CAP_FONTS, FORMATS, newText, normalizeScene, normalizeSpec, timing, type Scene, type Spec } from "../lib/spec";
import { draw } from "../lib/preview";
import { useAssets } from "./Library";
import { AvatarPicker } from "./Planner";
import "../hooks.css";
const endpoint = "/api/hooks/";
const saveStyle = (style: Creative) =>
  call<{
    style: HookStyle;
  }>("POST", endpoint + "styles", style);
const error = (e: unknown) => (e as Error).message;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
function useStyles() {
  const [saved, set] = useState<HookStyle[]>([]);
  const { toast } = useApp();
  useEffect(() => {
    call<{
      styles: HookStyle[];
    }>("GET", endpoint + "styles")
      .then((r) => set(r.styles))
      .catch((e) => toast(e.message));
  }, [toast]);
  return { saved, set, all: [...saved, ...styles] };
}
type Idea = {
  name: string;
  formula: string;
  delivery: string;
  backdrop: string;
  text: string;
  headline: string;
  seconds: number;
  height: number;
  x: number;
  punch: number;
  reveal: number;
  treatment: string;
};
async function ideas(args: object, warn?: (text: string) => void) {
  const r = await call<{
    items: Idea[];
    slots?: number[];
    warning?: string;
  }>("POST", endpoint + "concepts", args);
  if (r.warning) warn?.(r.warning);
  return r.items.map((idea, n) => ({ ...idea, slot: r.slots?.[n] ?? n }));
}
function interpret(i: Idea, style?: Creative, max = 7, format: Spec["format"] = "9:16", wps = 3.5): Creative {
  const dur = clamp(
    i.text?.trim() ? hookSeconds(i.text, wps) : (style?.scene.dur ?? Math.round(+i.seconds || 5)),
    3,
    max,
  );
  const base = retime(style?.scene || styles[0].scene, dur);
  const punch = clamp(+i.punch || 1, 0.4, dur * 0.45);
  const x = clamp(+i.x || 0, -0.12, 0.06);
  const headline = String(i.headline || i.name).slice(0, 55);
  const scene = style
    ? base
    : normalizeScene({
        ...base,
        height: clamp(+i.height || 0.6, 0.5, 0.72),
        nudge: { x, y: -0.09 },
        keys: [
          { t: punch, x: -0.04, y: -0.09, h: 0.76, ease: "jump" },
          {
            t: clamp(+i.reveal || dur * 0.72, punch + 0.5, dur - 0.25),
            h: 0.53,
            x: -0.09 - x,
            y: -0.09,
            ease: "smooth",
          },
        ],
        texts: [
          newText({
            style: i.treatment as "box",
            font: null,
            size: clamp(Math.floor(1080 / Math.max(1, headline.length)), 36, 68),
            x: 0.46,
            y: 0.18,
            e: dur * 0.8,
          }),
        ],
      });
  return creative({
    ...i,
    delivery: style?.delivery || i.delivery,
    backdrop: style?.backdrop || i.backdrop,
    formula: style?.formula || i.formula,
    example: i.text,
    scene: {
      ...scene,
      ...((!style || styles.includes(style as HookStyle)) && planLayout(format, scene)),
      texts: scene.texts.map((t, n) => ({ ...t, text: n ? t.text : headline })),
    },
  });
}
function Preview({ scene, assets, spec }: { scene: Scene; assets: Asset[]; spec?: Spec }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [t, set] = useState(0);
  const frame = spec || normalizeSpec({});
  const [w, h] = FORMATS[frame.format];
  useEffect(() => {
    let live = true;
    const canvas = ref.current!;
    const map = new Map(assets.map((a) => [a.id, a]));
    const avatar = document.createElement("canvas");
    avatar.width = 360;
    avatar.height = 640;
    const c = avatar.getContext("2d")!;
    c.fillStyle = "#748894";
    c.beginPath();
    c.ellipse(180, 116, 92, 114, 0, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.roundRect(10, 215, 340, 520, 110);
    c.fill();
    map.set("preview", { meta: { w: 360, h: 640 } } as Asset);
    const paint = () => {
      if (live)
        draw(canvas.getContext("2d")!, canvas.width / w, frame, { ...scene, clip: "preview" }, map, "Captions", paint, {
          t,
          frame: avatar,
          redzone: true,
        });
    };
    paint();
    return () => {
      live = false;
    };
  }, [t, scene, assets, frame, w]);
  return (
    <div className="hk-preview">
      <canvas ref={ref} width={360} height={Math.round((360 * h) / w)} />
      <input
        aria-label="Preview time"
        type="range"
        min={0}
        max={scene.dur}
        step={0.05}
        value={t}
        onChange={(e) => set(+e.target.value)}
      />
      <small>{t.toFixed(1)} s · Layout</small>
    </div>
  );
}
function Num({
  label,
  value,
  on,
  min = 0,
  max = 1,
  step = 0.01,
}: {
  label: string;
  value: number;
  on: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => on(clamp(+e.target.value, min, max))}
      />
    </label>
  );
}
function CreativeDetails(props: Parameters<typeof Design>[0]) {
  const [open, setOpen] = useState(false);
  const scene = props.c.scene;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Creative · {scene.texts.length} overlays · {scene.keys.length} moves
      </summary>
      {open && <Design {...props} />}
    </details>
  );
}
function Design({
  c,
  change,
  assets,
  spec,
}: {
  c: Creative;
  change: (v: Creative) => void;
  assets: Asset[];
  spec?: Spec;
}) {
  const s = c.scene;
  const scene = (v: Partial<Scene>) => change({ ...c, scene: { ...s, ...v } });
  const fields = {
    name: "Name",
    formula: "Writing formula",
    delivery: "VidLab direction",
    backdrop: "Background idea",
    example: "Example line",
  };
  return (
    <div className="hk-design">
      <Preview scene={s} assets={assets} spec={spec} />
      <div className="hk-stack">
        {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
          <label key={k}>
            {fields[k]}
            <input value={c[k]} onChange={(e) => change({ ...c, [k]: e.target.value })} />
          </label>
        ))}
        <label>
          Background
          <select value={s.background || ""} onChange={(e) => scene({ background: e.target.value || null })}>
            <option value="">Project colour</option>
            {assets
              .filter((a) => a.kind === "image" || a.kind === "video")
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
        </label>
        <div className="hk-row">
          <Num label="Seconds" min={3} max={15} step={1} value={s.dur} on={(v) => scene(retime(s, Math.round(v)))} />
          <label>
            Speaker
            <select value={s.side || ""} onChange={(e) => scene({ side: (e.target.value as Scene["side"]) || null })}>
              {["", "left", "center", "right"].map((x) => (
                <option key={x} value={x}>
                  {x || "Default"}
                </option>
              ))}
            </select>
          </label>
          <Num label="Height" min={0.1} max={1.5} value={s.height ?? 0.575} on={(height) => scene({ height })} />
          <Num label="Tilt" min={-30} max={30} step={1} value={s.rot} on={(rot) => scene({ rot })} />
          {(["x", "y"] as const).map((k) => (
            <Num
              key={k}
              label={"Offset " + k}
              min={-1}
              value={s.nudge[k]}
              on={(v) => scene({ nudge: { ...s.nudge, [k]: v } })}
            />
          ))}
          {(["x", "y"] as const).map((k) => (
            <Num
              key={k}
              label={"Caption " + k}
              value={s.capPos?.[k] ?? 0.5}
              on={(v) => scene({ capPos: { x: 0.5, y: 0.5, ...s.capPos, [k]: v } })}
            />
          ))}
        </div>
        {s.texts.map((t, n) => {
          const edit = (v: Partial<typeof t>) =>
            scene({ texts: s.texts.map((a, j) => (j === n ? { ...a, ...v } : a)) });
          return (
            <div key={t.id} className="hk-stack">
              <label>
                Overlay
                <textarea rows={2} value={t.text} onChange={(e) => edit({ text: e.target.value })} />
              </label>
              <div className="hk-row">
                <select
                  aria-label="Font"
                  value={t.font || ""}
                  onChange={(e) => edit({ font: (e.target.value as typeof t.font) || null })}
                >
                  {["", ...CAP_FONTS].map((f) => (
                    <option key={f} value={f}>
                      {f || "Inherit"}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Treatment"
                  value={t.style}
                  onChange={(e) => edit({ style: e.target.value as typeof t.style })}
                >
                  {["dark", "box", "outline"].map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
                {(["size", "x", "y", "s", "e"] as const).map((k) => (
                  <Num
                    key={k}
                    label={k === "s" ? "In" : k === "e" ? "Out" : k}
                    value={t[k] ?? s.dur}
                    min={k === "size" ? 16 : 0}
                    max={k === "size" ? 240 : k === "s" || k === "e" ? s.dur : 1}
                    on={(v) => edit({ [k]: v })}
                  />
                ))}
                <button className="linkbtn" onClick={() => scene({ texts: s.texts.filter((a) => a !== t) })}>
                  Remove
                </button>
              </div>
            </div>
          );
        })}
        <button className="btn sm" onClick={() => scene({ texts: [...s.texts, newText()] })}>
          + Overlay
        </button>
        {s.keys.map((k, n) => {
          const edit = (v: Partial<typeof k>) => scene({ keys: s.keys.map((a, j) => (j === n ? { ...a, ...v } : a)) });
          return (
            <div className="hk-row" key={n}>
              {(["t", "x", "y", "h", "r"] as const).map((f) => (
                <Num
                  key={f}
                  label={f === "t" ? "Time" : f === "h" ? "Height" : f === "r" ? "Tilt" : f}
                  value={k[f] ?? 0}
                  min={f === "r" ? -30 : f === "t" ? 0 : f === "h" ? 0.1 : -1}
                  max={f === "r" ? 30 : f === "t" ? s.dur : 1.5}
                  on={(v) => edit({ [f]: v })}
                />
              ))}
              <select
                aria-label="Ease"
                value={k.ease}
                onChange={(e) => edit({ ease: e.target.value as typeof k.ease })}
              >
                {["smooth", "drag", "jump"].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <button className="linkbtn" onClick={() => scene({ keys: s.keys.filter((a) => a !== k) })}>
                Remove
              </button>
            </div>
          );
        })}
        <button
          className="btn sm"
          onClick={() => scene({ keys: [...s.keys, { t: s.dur - 0.5, x: 0, y: -0.09, h: 0.65, ease: "smooth" }] })}
        >
          + Keyframe
        </button>
      </div>
    </div>
  );
}
async function reference(file: File) {
  const v = document.createElement("video");
  v.muted = true;
  v.src = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 768;
  const ctx = canvas.getContext("2d")!;
  try {
    await new Promise<void>((ok, fail) => {
      v.onloadeddata = () => ok();
      v.onerror = () => fail(Error("Cannot decode this video"));
    });
    const scale = Math.min(192 / v.videoWidth, 384 / v.videoHeight);
    for (let i = 0; i < 8; i++) {
      await new Promise<void>((ok, fail) => {
        v.onseeked = () => ok();
        v.onerror = () => fail(Error("Cannot read reference frame"));
        v.currentTime = (Math.min(v.duration, 7) * (i + 0.1)) / 8;
      });
      ctx.drawImage(v, (i % 4) * 192, Math.floor(i / 4) * 384, v.videoWidth * scale, v.videoHeight * scale);
    }
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(v.src);
  }
}
export function HookStyles() {
  const { toast, go } = useApp();
  const { saved, set, all } = useStyles();
  const { assets } = useAssets();
  const [query, search] = useState("");
  const [group, filter] = useState("all");
  const visible = all.filter(
    (s) =>
      (group === "all" || (group === "preset") === s.id.startsWith("preset")) &&
      matches(query, s.name, s.formula, s.example),
  );
  const [chosen, edit] = useState<HookStyle | null>(null);
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, pick] = useState<File>();
  async function generate() {
    setBusy(true);
    try {
      const [idea] = await ideas({
        count: 1,
        instructions: brief,
        style: true,
        image: file ? await reference(file) : undefined,
      });
      edit({ ...interpret(idea), id: "" });
    } catch (e) {
      toast(error(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="pad pl hk styles-page">
      <div className="hk-row">
        <h2>Hook styles</h2>
        <span className="grow" />
        <button className="btn" onClick={() => edit({ ...styles[0], id: "", name: "New style" })}>
          + New style
        </button>
      </div>
      <div className="hk-card hk-stack">
        <textarea
          placeholder="Describe an opening or choose a reference video…"
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
        />
        <div className="hk-row">
          <input type="file" accept="video/*" onChange={(e) => pick(e.target.files?.[0])} />
          <button className="btn primary" disabled={busy || (!file && !brief)} onClick={generate}>
            {busy ? "Designing…" : "Design with AI"}
          </button>
        </div>
        <small>AI sees eight stills from the first seven seconds. Audio stays local.</small>
      </div>
      {chosen && (
        <div className="hk-card hk-stack">
          <Design c={chosen} change={(c) => edit({ ...chosen, ...c })} assets={assets || []} />
          <div className="hk-row">
            <button
              className="btn"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const [idea] = await ideas({
                    count: 1,
                    style: true,
                    instructions:
                      "Infer the reusable writing formula and performance instructions for this example and layout",
                    context: chosen,
                  });
                  edit({ ...chosen, formula: idea.formula, delivery: idea.delivery, backdrop: idea.backdrop });
                } catch (e) {
                  toast(error(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Infer formula with AI
            </button>
            <button
              className="btn primary"
              disabled={!chosen.name.trim()}
              onClick={async () => {
                try {
                  const { style } = await saveStyle(chosen);
                  set([style, ...saved.filter((s) => s.id !== style.id)]);
                  edit(null);
                  toast("Style saved");
                } catch (e) {
                  toast(error(e));
                }
              }}
            >
              Save style
            </button>
            <button className="btn" onClick={() => edit(null)}>
              Cancel
            </button>
            {chosen.id && (
              <button
                className="linkbtn"
                onClick={async () => {
                  if (confirm("Delete this saved style?"))
                    try {
                      await call("DELETE", endpoint + "styles", { id: chosen.id });
                      set(saved.filter((s) => s.id !== chosen.id));
                      edit(null);
                    } catch (e) {
                      toast(error(e));
                    }
                }}
              >
                Delete
              </button>
            )}
          </div>
        </div>
      )}
      <BrowseBar title="Styles" count={visible.length} query={query} change={search} hint="Search styles">
        <select aria-label="Style source" value={group} onChange={(e) => filter(e.target.value)}>
          <option value="all">All styles</option>
          <option value="saved">Saved</option>
          <option value="preset">Built in</option>
        </select>
      </BrowseBar>
      {!visible.length && (
        <NoMatches
          clear={() => {
            search("");
            filter("all");
          }}
        />
      )}
      <div className="hk-grid">
        {visible.map((s) => (
          <article key={s.id} className="hk-card hk-stack">
            <b>{s.name}</b>
            <small>
              {s.id.startsWith("preset") ? "Built in" : "Saved"} · {s.scene.dur}s · {s.scene.keys.length} moves
            </small>
            <span>{s.formula || s.example}</span>
            <div className="hk-row">
              <button
                className="btn sm"
                onClick={() => {
                  edit(s.id.startsWith("preset") ? { ...s, id: "" } : s);
                  document.querySelector(".scroll")?.scrollTo(0, 0);
                }}
              >
                {s.id.startsWith("preset") ? "Preview & customise" : "Preview & edit"}
              </button>
              <button className="btn sm primary" onClick={() => go({ view: "hooks", id: s.id })}>
                Use
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
const forNew = (p: Plan): PlanData => ({ ...p.data, settings: carrySettings(p.data.settings, p.created_at) });
type Source = {
  name: string;
  data?: PlanData;
  project?: Project;
  assets?: Asset[];
};
export function Hooks({ id }: { id: string }) {
  const [src, set] = useState<Source>();
  const [failure, fail] = useState("");
  const { toast } = useApp();
  useEffect(() => {
    let live = true;
    (async (): Promise<Source> => {
      if (/^p[a-z0-9]{9}$/.test(id)) {
        const { project, assets, plan } = await api.project(id);
        if (plan && Object.keys(plan.waiting).length) throw Error("Wait for the project’s clips to finish first");
        return { project, assets, name: project.name, data: plan ? forNew((await api.plan(plan.id)).plan) : undefined };
      }
      if (id.startsWith("l")) {
        const { plan } = await api.plan(id);
        return { name: plan.name, data: forNew(plan) };
      }
      return { name: "New campaign" };
    })()
      .then((s) => {
        if (live) set(s);
      })
      .catch((e) => {
        fail(e.message);
        toast(e.message);
      });
    return () => {
      live = false;
    };
  }, [id, toast]);
  return src ? (
    <Creator source={src} styleId={id.startsWith("h") || id.startsWith("preset") ? id : ""} />
  ) : (
    <div className="pad">{failure || "Opening Hook Creator…"}</div>
  );
}
function transcript(source: Source) {
  const { project, assets = [] } = source;
  if (!project) return { lines: [], total: 0, cut: 0 };
  const find = (id: string | null) => assets.find((a) => a.id === id);
  const clock = timing(project.spec, (id) => find(id)?.meta.duration || 0);
  const lines = project.spec.scenes.flatMap((s, i) => {
    const words = (find(s.clip)?.words || []).filter(
      (w) => w.s >= s.trim.start - 0.05 && w.s < (s.trim.end ?? Infinity),
    );
    return words.length
      ? words.map((w) => ({ t: clock.starts[i] + (w.s - s.trim.start) / s.speed, text: w.w }))
      : (s.captions || []).map((c) => ({ t: clock.starts[i] + c.s, text: c.text }));
  });
  const boundary = lines.find((l, i) => i > 0 && l.t >= 2 && l.t <= 7 && /[.!?]$/.test(lines[i - 1].text.trim()));
  const cut = boundary?.t ?? (clock.durs[0] <= 7 ? clock.durs[0] : (lines.find((l) => l.t >= 5)?.t ?? 5));
  return { lines, total: clock.total, cut: Math.min(clock.total, Math.round(cut * 100) / 100) };
}
const angles = [
  "Curiosity",
  "Pain point",
  "Controversial",
  "Personal story",
  "Surprise",
  "Audience callout",
  "Social proof",
  "Problem / solution",
  "Contrarian",
  "Direct benefit",
  "Question",
];
type InlineHooks = {
  draft: (value: NonNullable<PlanData["hookDraft"]>, immediate: boolean) => void;
  personaProject?: Project;
  planId: string;
  finished: boolean;
  save: () => Promise<number>;
};
export function Creator({ source, styleId = "", inline }: { source: Source; styleId?: string; inline?: InlineHooks }) {
  const { go, toast } = useApp();
  const { all, saved, set } = useStyles();
  const { assets } = useAssets();
  const { project, data } = source;
  const timeline = transcript(source);
  const settings = data?.settings || {
    ...DEFAULT_SETTINGS,
    aspect: project?.spec.format === "4:5" ? "3:4" : project?.spec.format || "9:16",
  };
  const script = data?.segments.length ? data.segments.map((s) => s.text).join("\n\n") : data?.script || "";
  const first = inline ? data?.segments[0] : undefined;
  const opening = first?.text ?? script.split(/\n\s*\n|(?<=[.!?])\s/)[0];
  const [name, rename] = useState(source.name);
  const [cut, trim] = useState(timeline.cut);
  const [original, edit] = useState(opening);
  const [body, write] = useState(script.slice(opening.length).trim());
  const [brief, direct] = useState("");
  const [count, quantity] = useState(3);
  const [maxSet, setMax] = useState<number | null>(null);
  const draft = inline && data?.hookDraft;
  const [full, mode] = useState(draft?.full ?? true);
  const [custom, pick] = useState(!!styleId);
  const [wildcard, wild] = useState(0);
  const [mix, allocate] = useState<Record<string, number>>(styleId ? { [styleId]: 3 } : {});
  const [manual, choose] = useState<string[]>([]);
  const copy = inline?.personaProject;
  const base =
    copy && first
      ? copy.spec.scenes.find((sc) => sc.id === sceneIdFor(inline.planId, first.id))
      : (project?.spec.scenes[0] ?? normalizeScene(planLayout(formatFor(settings.aspect))));
  const originals = inline && data ? data.segments.slice(0, data.hooks?.cuts.length || 1) : [];
  const [items, setItems] = useState<Concept[]>(
    () =>
      draft?.items ??
      originals.map((s, i) => ({
        ...creative({ name: data?.hooks?.cuts[i]?.name || "Original", scene: { ...base, dur: s.dur } }),
        text: s.text,
        selected: i === 0,
      })),
  );
  const latest = useRef(items);
  function update(change: Concept[] | ((old: Concept[]) => Concept[]), immediate = false) {
    const next = typeof change === "function" ? change(latest.current) : change;
    latest.current = next;
    setItems(next);
    inline?.draft({ items: next, full }, immediate);
  }
  const [busy, working] = useState("");
  const [campaignIntro, setIntro] = useState(data?.intro);
  const [campaignBrand, setBrand] = useState(data?.brandId);
  const intro = inline ? data?.intro : campaignIntro;
  const brandId = inline ? data?.brandId : campaignBrand;
  const [avatar, persona] = useState({
    personaId: data?.personaId,
    outfit: data?.outfit,
    avatarId: data?.avatarId,
    avatar: data?.avatar,
    label: data?.personaId || data?.avatarId || data?.avatar ? "Using source avatar" : "Pick avatar",
  });
  const [picking, show] = useState(false);
  const before = project
    ? timeline.lines
        .filter((l) => l.t < cut)
        .map((l) => l.text)
        .join(" ")
    : original;
  const after = project
    ? timeline.lines
        .filter((l) => l.t >= cut)
        .map((l) => l.text)
        .join(" ")
    : inline
      ? data!.segments
          .slice(1)
          .filter((s) => !data!.hooks?.cuts.some((c) => c.id === s.id))
          .map((s) => s.text)
          .join("\n\n")
      : body;
  const max = maxSet ?? clamp(hookSeconds(before, settings.wps), 7, Math.min(15, settings.maxSec || 15));
  const selected = items.filter((c) => c.selected);
  const slots = custom
    ? [
        ...all.flatMap((s) => Array.from({ length: mix[s.id] || 0 }, () => s)),
        ...Array<undefined>(wildcard).fill(undefined),
      ]
    : Array<HookStyle | undefined>(count).fill(undefined);
  const reuseBody = !!project || inline?.finished;
  const bodyCount = reuseBody ? 0 : inline ? data!.segments.length - 1 : splitScript(body, settings).length;
  const reusesOpening = (c: Concept) =>
    inline?.finished && originals.some((s) => spokenNumbers(s.text.trim()) === spokenNumbers(c.text.trim()));
  const total = selected.filter((c) => !reusesOpening(c)).length + bodyCount;
  const duplicates = inline && new Set(selected.map((c) => spokenNumbers(c.text.trim()))).size !== selected.length;
  function patch(n: number, v: Partial<Concept>) {
    update((list) => list.map((c, j) => (n === j ? { ...c, ...v } : c)));
  }
  function add(text: string, title: string) {
    const scene = normalizeScene({ ...base, dur: clamp(Math.ceil(words(text) / settings.wps + 1), 3, max) });
    update((list) => [...list, { ...creative({ name: title, scene }), text, selected: true }]);
  }
  async function generate(index?: number) {
    const requests = index == null ? slots : [items[index]];
    const avoid = items.map((c) => c.text);
    try {
      for (let start = 0; start < requests.length; start += 5) {
        working("Writing " + (start + 1) + "–" + Math.min(start + 5, requests.length) + " of " + requests.length);
        const group = requests.slice(start, start + 5);
        const result = await ideas(
          {
            count: group.length,
            personaId: inline ? data?.personaId : avatar.personaId,
            avatarId: inline ? data?.avatarId : avatar.avatarId,
            brandId,
            intro,
            context: { opening: before, body: after, maxSeconds: max, wps: settings.wps },
            instructions: brief,
            avoid: [...avoid],
            slots: group.map((s, n) => ({
              angle: manual[(start + n) % manual.length],
              seconds: s?.scene.dur,
              style: s?.name,
              formula: s?.formula,
              performance: s?.delivery,
              example: s?.example,
            })),
          },
          toast,
        );
        const next = result.map((idea) => {
          const style = group[idea.slot];
          const c = interpret(idea, style, max, formatFor(settings.aspect), settings.wps);
          if (!c.scene.background && base?.background && !base.photoCue && !intro) c.scene.background = base.background;
          return { ...c, text: idea.text.trim(), selected: true };
        });
        avoid.push(...next.map((x) => x.text));
        if (index == null) update((old) => [...old, ...next], true);
        else if (next.length)
          update((old) => old.map((c, i) => (i === index ? { ...next[0], selected: c.selected } : c)), true);
      }
    } catch (e) {
      toast(error(e));
    } finally {
      working("");
    }
  }
  async function create() {
    working("Creating drafts…");
    try {
      const planRev = await inline?.save();
      const r = await call<{
        id: string;
      }>("POST", endpoint + "batch", {
        planId: inline?.planId,
        planRev,
        brandId,
        intro,
        name: inline ? source.name : name,
        settings,
        style: data?.style,
        prompt: data?.prompt || DEFAULT_PROMPT,
        ...avatar,
        accessories: data?.accessories,
        source: project?.id,
        rev: copy?.rev ?? project?.rev,
        cut,
        script: [before, after].join("\n\n"),
        body,
        items: selected.map((c) =>
          full ? c : { ...c, delivery: "", scene: normalizeScene({ ...base, dur: c.scene.dur }) },
        ),
      });
      if (inline) toast("Folder created with " + selected.length + " project(s). Review the clips before sending.");
      go({ view: "plan", id: r.id });
    } catch (e) {
      toast(error(e));
      working("");
    }
  }
  return (
    <div className={inline ? "hk hk-inline" : "pad hk pl"}>
      {!inline && (
        <div className="hk-row">
          <h2>Hook Creator</h2>
          <span className="grow" />
          <button className="btn sm" onClick={() => show(true)}>
            {avatar.label}
          </button>
        </div>
      )}
      <fieldset disabled={!!busy}>
        <div className="hk-columns">
          <section className="hk-stack">
            {!inline && (
              <div className="hk-card hk-stack">
                <label>
                  Campaign
                  <input value={name} onChange={(e) => rename(e.target.value)} />
                </label>
                <CampaignIntro
                  avatar={avatar}
                  brandId={brandId}
                  intro={intro}
                  setBrand={setBrand}
                  setIntro={setIntro}
                />
                {project ? (
                  <>
                    <label>
                      Replace first {cut.toFixed(2)} seconds
                      <input
                        type="range"
                        min={0}
                        step={0.01}
                        max={timeline.total}
                        value={cut}
                        onChange={(e) => trim(+e.target.value)}
                      />
                    </label>
                    <Num label="Cut point (seconds)" value={cut} max={timeline.total} on={trim} />
                    <small>Original opening</small>
                    <span>{before || "No speech detected"}</span>
                    <small>Keep from here</small>
                    <span>{after.slice(0, 240) || "No remaining transcript"}</span>
                    <small>
                      The original stays intact. If it has no folder, it will move into the campaign folder.
                    </small>
                  </>
                ) : (
                  <>
                    <label>
                      Original opening
                      <textarea
                        rows={3}
                        value={original}
                        onBlur={(e) => edit(spokenNumbers(e.target.value))}
                        onChange={(e) => edit(e.target.value)}
                      />
                    </label>
                    {!original && body && (
                      <button
                        className="linkbtn"
                        onClick={() => {
                          const first = body.split(/\n\s*\n|(?<=[.!?])\s/)[0];
                          edit(first);
                          write(body.slice(first.length).trim());
                        }}
                      >
                        Use first sentence as original opening
                      </button>
                    )}
                    <label>
                      Shared body
                      <textarea
                        rows={6}
                        value={body}
                        onBlur={(e) => write(spokenNumbers(e.target.value))}
                        placeholder="Paste your script. A blank line separates clips."
                        onChange={(e) => write(e.target.value)}
                      />
                    </label>
                  </>
                )}
              </div>
            )}
            <div className="hk-card hk-stack">
              <b>Generation settings</b>
              <div className="hk-row hk-setting">
                <select
                  aria-label="Creative mode"
                  value={full ? "full" : "script"}
                  onChange={(e) => {
                    const full = e.target.value === "full";
                    mode(full);
                    inline?.draft({ items, full }, false);
                  }}
                >
                  <option value="full">Full creative</option>
                  <option value="script">Script only</option>
                </select>
                <Num label="Max seconds" min={3} max={15} step={1} value={max} on={(v) => setMax(Math.round(v))} />
              </div>
              <div className="hk-row hk-setting">
                <select
                  aria-label="Style selection"
                  value={custom ? "mix" : "auto"}
                  onChange={(e) => pick(e.target.value === "mix")}
                >
                  <option value="auto">AI picks styles</option>
                  <option value="mix">Mix saved styles</option>
                </select>
                {!custom && (
                  <Num label="Hooks" value={count} min={1} max={60} step={1} on={(v) => quantity(Math.round(v))} />
                )}
              </div>
              {custom && (
                <div className="hk-row">
                  <span className="grow">AI wildcard</span>
                  <Num label="Qty" value={wildcard} max={60} step={1} on={(v) => wild(Math.round(v))} />
                </div>
              )}
              {custom &&
                all.map((s) => (
                  <div className="hk-row" key={s.id}>
                    <span className="grow">{s.name}</span>
                    <Num
                      label="Qty"
                      value={mix[s.id] || 0}
                      max={60}
                      step={1}
                      on={(v) => allocate({ ...mix, [s.id]: Math.round(v) })}
                    />
                  </div>
                ))}
              <details>
                <summary>Marketing angles · {manual.length || "Automatic"}</summary>
                {angles.map((a) => (
                  <label key={a} className="hk-check">
                    <input
                      type="checkbox"
                      checked={manual.includes(a)}
                      onChange={(e) => choose(e.target.checked ? [...manual, a] : manual.filter((x) => x !== a))}
                    />
                    {a}
                  </label>
                ))}
              </details>
              <textarea
                placeholder="Creative instructions, tone, custom angles…"
                value={brief}
                onChange={(e) => direct(e.target.value)}
              />
              <button
                className="btn primary"
                disabled={!slots.length || slots.length > 60 || !(before || after || brief)}
                onClick={() => generate()}
              >
                Generate {slots.length} concepts
              </button>
              {slots.length > 60 && <small>Choose up to 60 concepts at a time.</small>}
              <small>Text and layout only. No VidLab submission.</small>
            </div>
          </section>
          <section className="hk-stack hk-results">
            <div className="hk-row hk-result-head">
              <b>Concepts · {selected.length} selected</b>
              <span className="grow" />
              <button className="btn sm" onClick={() => add("", "Custom")}>
                + Write
              </button>
              {before && !project && (!inline || !items.some((c) => c.text === before)) && (
                <button className="btn sm" onClick={() => add(before, "Original")}>
                  + Original
                </button>
              )}
            </div>
            {!items.length && (
              <div className="hk-card hk-empty">
                <b>Compare openings here</b>
                <p>Generate ideas or write your own. Select the ones to turn into editable projects.</p>
              </div>
            )}
            {!!items.length && (
              <div className="hk-row">
                <button className="linkbtn" onClick={() => update(items.map((c) => ({ ...c, selected: true })))}>
                  Select all
                </button>
                <button className="linkbtn" onClick={() => update(items.map((c) => ({ ...c, selected: false })))}>
                  Clear selection
                </button>
              </div>
            )}
            {items.map((c, n) => (
              <article key={n} className={"hk-card hk-stack" + (c.selected ? " hk-picked" : "")}>
                <div className="hk-row">
                  <label className="hk-check">
                    <input
                      type="checkbox"
                      checked={c.selected}
                      onChange={(e) => patch(n, { selected: e.target.checked })}
                    />
                    <b>
                      {n + 1} · {c.name}
                    </b>
                  </label>
                  <span className="grow" />
                  {reusesOpening(c) ? (
                    <span className="chip pass">Reuses original clip</span>
                  ) : (
                    <Num
                      label="Sec"
                      min={3}
                      max={15}
                      step={1}
                      value={c.scene.dur}
                      on={(v) => patch(n, { scene: retime(c.scene, Math.round(v)) })}
                    />
                  )}
                </div>
                <small>{c.formula}</small>
                <textarea
                  aria-label="Spoken opening"
                  rows={3}
                  value={c.text}
                  onBlur={(e) => patch(n, { text: spokenNumbers(e.target.value) })}
                  onChange={(e) => patch(n, { text: e.target.value })}
                />
                {words(c.text) > 4 * (c.scene.dur - 1) && (
                  <strong className="pl-bad">Fast delivery · shorten the line or extend the clip</strong>
                )}
                <small>→ {after.slice(0, 130) || "End"}</small>
                {full && !reusesOpening(c) && (
                  <CreativeDetails
                    c={c}
                    change={(v) => patch(n, v)}
                    assets={assets || []}
                    spec={copy?.spec ?? project?.spec}
                  />
                )}
                <div className="hk-row">
                  <button className="btn sm" onClick={() => generate(n)}>
                    Regenerate
                  </button>
                  <button
                    className="btn sm"
                    onClick={async () => {
                      try {
                        const { style } = await saveStyle({ ...c, example: c.text });
                        set([style, ...saved]);
                        toast("Saved to Hook styles");
                      } catch (e) {
                        toast(error(e));
                      }
                    }}
                  >
                    Save style
                  </button>
                  <button className="linkbtn" onClick={() => update(items.filter((x) => x !== c))}>
                    Remove
                  </button>
                </div>
              </article>
            ))}
          </section>
        </div>
      </fieldset>
      <div className="hk-bar hk-row">
        <span className="grow">
          {busy ||
            `${selected.length} projects · ${reuseBody ? "existing body" : bodyCount + " shared clips"} · ${total} new clips`}
        </span>
        {inline && (
          <small>
            Each selected hook gets a project in a new folder called “{source.name}”. Review pricing before sending.
          </small>
        )}
        {duplicates ? (
          <span className="pl-bad">Select each hook script only once.</span>
        ) : selected.length + bodyCount > 60 || bodyCount > 49 ? (
          <span>Limit 60 new clips and 49 body scenes per batch</span>
        ) : (
          <button
            className="btn primary"
            disabled={!!busy || !selected.length || selected.some((c) => !c.text.trim())}
            onClick={create}
          >
            {inline ? "Accept hooks & create folder" : "Create drafts & review"}
          </button>
        )}
      </div>
      {picking && (
        <AvatarPicker
          onClose={() => show(false)}
          onPick={(a) => {
            setIntro(null);
            persona({ personaId: null, outfit: null, avatar: a.id, avatarId: null, label: a.name });
            show(false);
          }}
          onPickPersona={(p, outfit) => {
            setIntro(null);
            persona({ personaId: p.id, outfit, avatar: null, avatarId: null, label: p.name });
            show(false);
          }}
          onPickSaved={(a) => {
            setIntro(null);
            persona({ personaId: null, outfit: null, avatarId: a.id, avatar: null, label: a.name });
            show(false);
          }}
        />
      )}
    </div>
  );
}
function CampaignIntro({
  avatar,
  brandId,
  intro,
  setBrand,
  setIntro,
}: {
  avatar: Partial<PlanData>;
  brandId: PlanData["brandId"];
  intro: PlanData["intro"];
  setBrand: (id: string | null) => void;
  setIntro: (intro: PlanData["intro"]) => void;
}) {
  const { people } = usePersonas();
  const person = selectedPersona(people, avatar.personaId, avatar.avatarId);
  if (!person?.albums?.length && !person?.backstory && !intro) return null;
  return (
    <>
      {person?.albums?.some((a) => a.brandId) && (
        <BrandPicker
          compact
          id={brandId}
          select={(id) => {
            if (id !== brandId) {
              setBrand(id);
              setIntro(null);
            }
          }}
        />
      )}
      <IntroPicker person={person} brandId={brandId} intro={intro} change={setIntro} disabled={false} />
    </>
  );
}
