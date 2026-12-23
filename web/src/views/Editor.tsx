import { ConvertButton, Slides } from "./Slides";
import { ENTERS, ENTER_LABEL, type Enter } from "../lib/enter";
import { matches } from "./Browse";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MiniCanvas } from "./MiniCanvas";
import { SceneCopy } from "./SceneCopy";
import { SceneRetake } from "./SceneRetake";
import { useApp } from "../App";
import { Icon } from "../icons";
import {
  ApiError,
  api,
  call,
  fmtDur,
  fmtSize,
  uploadFile,
  type Asset,
  type Job,
  type PlanLink,
  type Retake,
  type Project,
} from "../lib/api";
import { mergeFills, type Waiting } from "../lib/plan";
import { ADJ_KEYS, ADJ_RANGE, isNeutral, NEUTRAL, type Adjust } from "../lib/adjust";
import {
  autoCaptions,
  CAP_FONTS,
  ROOM_PRESETS,
  SFX_KINDS,
  capPos,
  FORMATS,
  newScene,
  newText,
  respeed,
  retrim,
  sceneAt,
  timing,
  type Caption,
  type CapFont,
  type Scene,
  type Spec,
  type Style,
  type TextItem,
  type TextStyle,
} from "../lib/spec";
import {
  baseState,
  CORNERS,
  draw,
  geoAt,
  HANDLE,
  keyState,
  knobV,
  personGeo,
  poseAt,
  poseLocal,
  posePt,
  textKnobV,
  frameView,
  type FrameBus,
  type Handle,
  type Pose,
  type Rect,
  type TextHit,
} from "../lib/preview";
import { upsertKey, type KState } from "../lib/keys";
import { Timeline } from "./Timeline";
import { LayoutPanel, useStill } from "./LayoutPanel";
import { cardBox, cardOf, frameOf, layoutAt, layoutOf } from "../lib/framed";
import { PublishDialog, PublishSends, usePublishSends } from "./Publisher";
import { AvatarPicker } from "./Planner";
import { AssetTile, statusChip, Uploader, useAssets, type Kind } from "./Library";
type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";
type Pick = {
  what: "clip" | "background" | "music" | "newScene";
  scene?: number;
} | null;
export function Editor({ id }: { id: string }) {
  const { go, toast, features } = useApp();
  const lib = useAssets();
  const [spec, setSpecRaw] = useState<Spec | null>(null);
  const [name, setName] = useState("");
  const [projAssets, setProjAssets] = useState<Asset[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [cur, setCur] = useState(0);
  const [save, setSave] = useState<SaveState>("saved");
  const [pick, setPick] = useState<Pick>(null);
  const rev = useRef(0);
  const containingFolder = useRef<string | undefined>(undefined);
  const hist = useRef<{
    past: Spec[];
    future: Spec[];
  }>({ past: [], future: [] });
  const delKey = useRef<() => boolean>(() => false);
  const [selText, setSelText] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const [tab, setTabRaw] = useState<PanelTab>(() => {
    try {
      return (localStorage.getItem("gs.tab") as PanelTab) || "scene";
    } catch {
      return "scene";
    }
  });
  const setTab = useCallback((t: PanelTab) => {
    setTabRaw(t);
    try {
      localStorage.setItem("gs.tab", t);
    } catch {}
  }, []);
  useEffect(() => {
    panel.current?.scrollTo(0, 0);
  }, [tab]);
  useEffect(() => {
    if (selText) setTab("text");
  }, [selText, setTab]);
  const [sheet, setSheet] = useState(false);
  const [redzone, setRedzoneRaw] = useState(() => {
    try {
      return localStorage.getItem("gs.redzone") !== "0";
    } catch {
      return true;
    }
  });
  const setRedzone = (v: boolean) => {
    setRedzoneRaw(v);
    try {
      localStorage.setItem("gs.redzone", v ? "1" : "0");
    } catch {}
  };
  const dirty = useRef(false);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [cropMode, setCropMode] = useState(false);
  const [keysMode, setKeysMode] = useState(false);
  const frameBus = useRef<FrameBus>({ src: null, draw: null, t: 0 });
  const [transfer, setTransfer] = useState<"import" | "copy" | null>(null);
  const [retakes, setRetakes] = useState<Retake[]>([]);
  const [retake, setRetake] = useState<{
    scene: string;
    clip: string;
    number: number;
  } | null>(null);
  const [hookPlan, setHookPlan] = useState<string>();
  const [varying, setVarying] = useState(false);
  const [waiting, setWaiting] = useState<Record<string, Waiting>>({});
  const waitIds = useRef(new Set<string>());
  useEffect(() => {
    api
      .project(id)
      .then((r) => {
        setRetakes(r.retakes || []);
        if (r.plan?.hooks) setHookPlan(r.plan.id);
        containingFolder.current = r.project.folder_id ?? undefined;
        setSpecRaw(r.project.spec);
        setName(r.project.name);
        rev.current = r.project.rev;
        setProjAssets(r.assets);
        setJobs(r.jobs);
        const w = r.plan?.waiting || {};
        Object.keys(w).forEach((k) => waitIds.current.add(k));
        setWaiting(w);
        setVarying(!!r.plan?.varying);
      })
      .catch((e) => {
        toast(e.message);
        go({ view: "projects" });
      });
  }, [id, go, toast]);
  const assets = useMemo(() => {
    const m = new Map<string, Asset>();
    for (const a of projAssets) m.set(a.id, a);
    for (const a of lib.assets || []) m.set(a.id, a);
    return m;
  }, [lib.assets, projAssets]);
  const tm = useMemo(
    () => timing(spec || ({ scenes: [] } as unknown as Spec), (cid) => (cid && assets.get(cid)?.meta.duration) || 0),
    [spec, assets],
  );
  const tmRef = useRef(tm);
  tmRef.current = tm;
  const seek = useCallback((x: number) => {
    setT(x);
    if (tmRef.current.durs.length) setCur(Math.max(0, sceneAt(tmRef.current, x)));
  }, []);
  const selectScene = useCallback((i: number) => {
    setPlaying(false);
    setCur(i);
    setT(tmRef.current.starts[i] ?? 0);
  }, []);
  const ciNow = spec ? Math.min(cur, spec.scenes.length - 1) : -1;
  useEffect(() => {
    if (ciNow < 0 || playing) return;
    const s0 = tm.starts[ciNow],
      d = tm.durs[ciNow];
    if (t < s0 - 1e-6 || t > s0 + d + 1e-6) setT(s0);
  }, [ciNow, tm, t, playing]);
  const setSpec = useCallback((fn: (s: Spec) => Spec, merge = false) => {
    setSpecRaw((s) => {
      if (!s) return s;
      const n = fn(s);
      if (n === s) return s;
      if (!merge) {
        hist.current.past.push(s);
        if (hist.current.past.length > 80) hist.current.past.shift();
        hist.current.future = [];
      }
      dirty.current = true;
      setSave("dirty");
      return n;
    });
  }, []);
  const undo = useCallback(
    () =>
      setSpecRaw((s) => {
        const p = hist.current.past.pop();
        if (!p || !s) return s;
        hist.current.future.push(s);
        dirty.current = true;
        setSave("dirty");
        return p;
      }),
    [],
  );
  const redo = useCallback(
    () =>
      setSpecRaw((s) => {
        const f = hist.current.future.pop();
        if (!f || !s) return s;
        hist.current.past.push(s);
        dirty.current = true;
        setSave("dirty");
        return f;
      }),
    [],
  );
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, dialog, [role=dialog]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      }
      if (!latest.current.spec?.slideshow && e.key === " " && !t.closest("button, [role=dialog]")) {
        e.preventDefault();
        setPlaying((p) => !p);
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !t.closest("[role=dialog]") && delKey.current())
        e.preventDefault();
      if (e.key === "Escape") setSelText(null);
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [undo, redo]);
  const takeFills = useCallback(
    (
      r: {
        project: Project;
        assets: Asset[];
        retakes?: Retake[];
        plan?: PlanLink | null;
      },
      mine: boolean,
    ) => {
      setProjAssets(r.assets);
      setRetakes(r.retakes || []);
      const w = r.plan?.waiting || {};
      Object.keys(w).forEach((k) => waitIds.current.add(k));
      setWaiting(w);
      setVarying(!!r.plan?.varying);
      if (r.project.rev <= rev.current) return true;
      if (!mine && !dirty.current) {
        setSpecRaw(r.project.spec);
        setName(r.project.name);
        rev.current = r.project.rev;
        return true;
      }
      if (r.project.updated_by === "retake" && r.project.rev === rev.current + 1) {
        const merge = (s: Spec) => ({
          ...s,
          scenes: s.scenes.map((x) => {
            const target = retakes.find((t) => t.status !== "attention" && t.scene === x.id && t.clip === x.clip);
            const remote = target && r.project.spec.scenes.find((sc) => sc.id === x.id);
            return remote?.clip && remote.clip !== x.clip
              ? { ...x, clip: remote.clip, trim: remote.trim, captions: null }
              : x;
          }),
        });
        if (
          !retakes.some(
            (t) => t.status !== "attention" && r.project.spec.scenes.some((x) => x.id === t.scene && x.clip !== t.clip),
          )
        )
          return false;
        hist.current.past = hist.current.past.map(merge);
        hist.current.future = hist.current.future.map(merge);
        setSpecRaw((x) => x && merge(x));
        rev.current = r.project.rev;
        return true;
      }
      if (r.project.updated_by !== "planner") return false;
      const m = (x: Spec) => mergeFills(x, r.project.spec, waitIds.current);
      hist.current.past = hist.current.past.map(m);
      hist.current.future = hist.current.future.map(m);
      setSpecRaw((x) => x && m(x));
      rev.current = r.project.rev;
      return true;
    },
    [retakes],
  );
  const saveRef = useRef(save);
  saveRef.current = save;
  const nWaiting = Object.values(waiting).filter((w) => w.state !== "draft").length;
  useEffect(() => {
    if (!varying && !nWaiting && !retakes.some((t) => t.status !== "attention")) return;
    const t = setInterval(() => {
      if (saving.current || saveRef.current === "conflict" || saveRef.current === "saving") return;
      api
        .project(id)
        .then((r) => {
          if (saving.current || saveRef.current === "conflict") return;
          takeFills(r, false);
          if (varying || r.plan?.varying || r.project.updated_by === "variation") setJobs(r.jobs);
        })
        .catch(() => {});
    }, 15000);
    return () => clearInterval(t);
  }, [varying, nWaiting, retakes, id, takeFills]);
  const latest = useRef({ spec, name });
  latest.current = { spec, name };
  const { setAssets: setLibAssets, load: loadLib } = lib;
  const curRef = useRef(ciNow);
  curRef.current = ciNow;
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, dialog, [contenteditable]")) return;
      const file = [...(e.clipboardData?.files || [])].find(
        (f) => f.type.startsWith("image/") || f.type.startsWith("video/"),
      );
      if (!file) return;
      e.preventDefault();
      const s = latest.current.spec;
      if (!s) return;
      const at = s.scenes[curRef.current]?.id ?? null;
      const ext = (file.type.split("/")[1] || "png").replace("jpeg", "jpg").replace("quicktime", "mov");
      const named =
        file.name && !/^image\.\w+$/i.test(file.name)
          ? file
          : new File(
              [file],
              `pasted ${new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-")}.${ext}`,
              { type: file.type },
            );
      toast(`Pasting ${named.name}…`);
      try {
        const a = await uploadFile(named);
        setLibAssets((x) => [a, ...(x || []).filter((y) => y.id !== a.id)]);
        loadLib();
        const now = latest.current.spec?.scenes || [];
        const i = at ? now.findIndex((x) => x.id === at) : -1;
        setSpec((cur) => {
          const j = at ? cur.scenes.findIndex((x) => x.id === at) : -1;
          if (j < 0) return { ...cur, scenes: [...cur.scenes, newScene(null, a.id)] };
          return {
            ...cur,
            scenes: cur.scenes.map((x, k) =>
              k === j ? { ...x, photoCue: undefined, background: a.id, bg: { x: 0.5, y: 0.5, zoom: 1 } } : x,
            ),
          };
        });
        toast(i < 0 ? `New scene ${now.length + 1} with ${a.name}` : `Background of scene ${i + 1}: ${a.name}`);
      } catch (err) {
        toast(`Not pasted: ${(err as Error).message}`);
      }
    };
    addEventListener("paste", onPaste);
    return () => removeEventListener("paste", onPaste);
  }, [setLibAssets, loadLib, setSpec, toast]);
  const saving = useRef<Promise<void> | null>(null);
  const flush = useCallback(
    async (force = false): Promise<boolean> => {
      if (saving.current) await saving.current;
      if (!dirty.current && !force) return true;
      const { spec: s, name: n } = latest.current;
      if (!s) return false;
      dirty.current = false;
      setSave("saving");
      let ok = true,
        clash = false;
      saving.current = api
        .saveProject(id, rev.current, s, n)
        .then((p) => {
          rev.current = p.rev;
          if (!dirty.current) setSave("saved");
        })
        .catch((e: ApiError) => {
          ok = false;
          if (e.status === 409) clash = true;
          else {
            dirty.current = true;
            setSave("error");
            toast(`Not saved: ${e.message}`);
          }
        })
        .finally(() => {
          saving.current = null;
        });
      await saving.current;
      if (clash) {
        const r = await api.project(id).catch(() => null);
        if (r && takeFills(r, true)) {
          dirty.current = true;
          setSave("dirty");
        } else setSave("conflict");
      }
      return ok;
    },
    [id, toast, takeFills],
  );
  useEffect(() => {
    if (save !== "dirty") return;
    const t = setTimeout(() => flush(), 700);
    return () => clearTimeout(t);
  }, [spec, name, save, flush]);
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (dirty.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    addEventListener("beforeunload", before);
    return () => removeEventListener("beforeunload", before);
  }, []);
  const resolveConflict = async (keepMine: boolean) => {
    const r = await api.project(id);
    rev.current = r.project.rev;
    if (keepMine) {
      const mine = latest.current.spec;
      if (mine) {
        const m = mergeFills(mine, r.project.spec, waitIds.current);
        latest.current = { ...latest.current, spec: m };
        setSpecRaw(m);
      }
      dirty.current = true;
      await flush(true);
    } else {
      setSpecRaw(r.project.spec);
      setName(r.project.name);
      dirty.current = false;
      setSave("saved");
    }
  };
  const active = jobs.some((j) => j.status === "queued" || j.status === "running");
  const autoDl = useRef(new Set<string>());
  useEffect(() => {
    for (const j of jobs) {
      if (!autoDl.current.has(j.id)) continue;
      if (j.status === "done" && j.download) {
        autoDl.current.delete(j.id);
        const a = document.createElement("a");
        a.href = j.download;
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast(
          `Export ready${j.result?.filename ? `: ${j.result.filename}` : ""}${j.result?.size ? ` (${fmtSize(j.result.size)})` : ""}. Downloading.`,
        );
      } else if (j.status === "failed" || j.status === "cancelled") {
        autoDl.current.delete(j.id);
        if (j.status === "failed") toast(`Export failed: ${j.error || "unknown error"}`);
      }
    }
  }, [jobs, toast]);
  const exporting = jobs.find(
    (j) => j.kind === "render" && j.quality === "final" && (j.status === "queued" || j.status === "running"),
  );
  useEffect(() => {
    if (!active) return;
    const t = setInterval(
      () =>
        api
          .jobs(id)
          .then(setJobs)
          .catch(() => {}),
      2000,
    );
    return () => clearInterval(t);
  }, [active, id]);
  const [sendTarget, setSendTarget] = useState<{
    rev: number;
    name: string;
  } | null>(null);
  const [openingSend, setOpeningSend] = useState(false);
  const canSend = !!spec?.scenes.length && !openingSend && save !== "conflict";
  const openSend = async () => {
    if (!canSend) return;
    setPlaying(false);
    setOpeningSend(true);
    try {
      if (!(await flush()) || dirty.current || saveRef.current === "conflict")
        return toast("Save the project before sending it.");
      setSendTarget({ rev: rev.current, name: latest.current.name });
    } finally {
      setOpeningSend(false);
    }
  };
  const [persona, setPersona] = useState(false);
  const newPersona = async (pick: { personaId?: number; avatarId?: string; avatar?: string }) => {
    setPersona(false);
    if (!(await flush())) return toast("Save the project first (see the message at the top).");
    try {
      const r = await api.persona(id, pick);
      toast(`New persona: ${r.project.name}. Check the prompt, get the price, then send.`);
      go({ view: "plan", id: r.plan.id });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const startRender = async (quality: "preview" | "final") => {
    setTab("export");
    setSheet(true);
    let saved = await flush();
    if (!saved && dirty.current) saved = await flush();
    if (!saved)
      return toast(
        `Not ${quality === "final" ? "exported" : "rendered"}: the project could not be saved first. See the message at the top, then press again.`,
      );
    try {
      if (saveRef.current === "conflict" || dirty.current) return toast("Save this version before exporting.");
      const j = await api.render(id, quality, rev.current);
      setJobs((js) => [j, ...js]);
      if (quality === "final") {
        if (spec?.slideshow) toast("Export started. Download the photos and video in the slideshow editor when ready.");
        else {
          autoDl.current.add(j.id);
          toast("Export started. The file downloads by itself when it is ready.");
        }
      }
    } catch (e) {
      toast((e as Error).message);
    }
  };
  if (!spec)
    return (
      <div className="boot">
        <span className="spin" />
        <span>Loading…</span>
      </div>
    );
  const sc = spec.scenes[Math.min(cur, spec.scenes.length - 1)] as Scene | undefined;
  const ci = Math.min(cur, spec.scenes.length - 1);
  const upScene = (fn: (s: Scene) => Scene, merge = false) =>
    setSpec((s) => ({ ...s, scenes: s.scenes.map((x, i) => (i === ci ? fn(x) : x)) }), merge);
  const upSceneAt = (i: number, fn: (s: Scene) => Scene, merge = false) =>
    setSpec((s) => ({ ...s, scenes: s.scenes.map((x, j) => (j === i ? fn(x) : x)) }), merge);
  delKey.current = () => {
    if (selText && sc?.texts.some((x) => x.id === selText)) {
      upScene((x) => ({ ...x, texts: x.texts.filter((tx) => tx.id !== selText) }));
      setSelText(null);
      return true;
    }
    const k = sc?.keys.findIndex((x) => Math.abs(x.t - localT) <= 0.06) ?? -1;
    if (k < 0) return false;
    upScene((x) => ({ ...x, keys: x.keys.filter((_, j) => j !== k) }));
    return true;
  };
  const localT = Math.min(tm.durs[ci] ?? 0, Math.max(0, t - (tm.starts[ci] ?? 0)));
  const upStyle = (fn: (s: Style) => Style, merge = false) => setSpec((s) => ({ ...s, style: fn(s.style) }), merge);
  const addText = () => {
    if (!sc) return;
    const it = newText({ y: sc.texts.length ? Math.min(0.8, 0.25 + 0.1 * sc.texts.length) : 0.25 });
    upScene((x) => ({ ...x, texts: [...x.texts, it] }));
    setSelText(it.id);
    setPlaying(false);
    setSheet(true);
  };
  const addScene = () => {
    const last = spec.scenes.at(-1);
    if (!last) {
      setPick({ what: "newScene" });
      return;
    }
    const full = last.clip ? assets.get(last.clip)?.meta.duration || 0 : 0;
    const from = last.trim.end != null && full && last.trim.end < full - 0.5 ? last.trim.end : 0;
    const n: Scene = {
      ...newScene(last.clip, last.background),
      side: last.side,
      height: last.height,
      nudge: { ...last.nudge },
      rot: last.rot,
      bg: { ...last.bg },
      crop: { ...last.crop },
      capPos: last.capPos,
      dur: last.dur,
      trim: { start: from, end: null },
    };
    setSpec((s) => ({ ...s, scenes: [...s.scenes, n] }));
    setPlaying(false);
    setCur(spec.scenes.length);
  };
  const onPicked = (a: Asset | null) => {
    if (!pick) return;
    if (pick.what === "newScene") {
      setSpec((s) => ({ ...s, scenes: [...s.scenes, newScene(a?.id ?? null, s.scenes.at(-1)?.background ?? null)] }));
      setCur(spec.scenes.length);
    } else if (pick.what === "clip" && a)
      upScene((x) => ({ ...x, clip: a.id, captions: null, trim: { start: 0, end: null } }));
    else if (pick.what === "clip")
      upScene((x) => ({
        ...x,
        clip: null,
        keys: [],
        dur: Math.round(Math.min(60, Math.max(0.5, tm.durs[ci] || 3)) * 10) / 10,
      }));
    else if (pick.what === "background")
      upScene((x) => ({ ...x, photoCue: undefined, background: a?.id ?? null, bg: { x: 0.5, y: 0.5, zoom: 1 } }));
    else if (pick.what === "music") upStyle((s) => ({ ...s, audio: { ...s.audio, music: a?.id ?? null } }));
    setPick(null);
  };
  return (
    <>
      <header className="top edtop">
        <button
          className="iconbtn"
          aria-label="Back to projects"
          onClick={async () => {
            await flush();
            go({ view: "projects", folder: containingFolder.current });
          }}
        >
          <Icon n="back" />
        </button>
        <h1>
          <input
            className="edname"
            value={name}
            aria-label="Project name"
            onChange={(e) => {
              setName(e.target.value);
              dirty.current = true;
              setSave("dirty");
            }}
          />
        </h1>
        <span
          className={
            "save" +
            (save === "dirty" || save === "saving" ? " dirty" : save === "error" || save === "conflict" ? " bad" : "")
          }
        >
          {save === "saved"
            ? "Saved"
            : save === "saving"
              ? "Saving…"
              : save === "dirty"
                ? "Edited"
                : save === "conflict"
                  ? "Changed elsewhere"
                  : "Not saved"}
        </span>
        <div className="grow" />
        <button className="iconbtn" aria-label="Undo" title="Undo (Ctrl+Z)" onClick={undo}>
          <Icon n="undo" />
        </button>
        <button className="iconbtn" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" onClick={redo}>
          <Icon n="redo" />
        </button>
        <div className="editor-actions" role="group" aria-label="Project actions">
          {hookPlan && (
            <button
              className="btn sm"
              title="Open hook batch"
              onClick={async () => {
                if (await flush()) go({ view: "plan", id: hookPlan });
              }}
            >
              Hooks
            </button>
          )}
          {hookPlan && (
            <button
              className="btn sm"
              title="Copy all scenes after the opening to sibling projects"
              onClick={async () => {
                if (
                  !confirm(
                    "Replace all scenes after the opening in every other variation? This overwrites their body edits.",
                  ) ||
                  !(await flush())
                )
                  return;
                try {
                  const r = await call<{
                    changed: number;
                    total: number;
                  }>("POST", "/api/hooks/copy", { project: id, rev: rev.current });
                  toast(`Updated ${r.changed} of ${r.total} variations`);
                } catch (e) {
                  toast((e as Error).message);
                }
              }}
            >
              Apply body edits
            </button>
          )}
          {!spec.slideshow && (
            <>
              <ConvertButton
                id={id}
                revision={async () =>
                  (await flush()) && !dirty.current && saveRef.current !== "conflict" ? rev.current : null
                }
              />
              {features.video && (
                <button
                  className="btn sm"
                  aria-label="New persona"
                  title="New persona: remake this video with a persona or another look (same script, prompt and edits)"
                  onClick={() => setPersona(true)}
                >
                  <Icon n="user" />
                  <span className="bl">New persona</span>
                </button>
              )}
              <button
                className="btn sm"
                aria-label="Preview"
                title="Preview"
                disabled={!spec.scenes.length}
                onClick={() => startRender("preview")}
              >
                <Icon n="play" />
                <span className="bl">Preview</span>
              </button>
            </>
          )}
          {features.publisher && (
            <button
              className="btn sm"
              aria-label="Send to publisher"
              title="Send to publisher"
              disabled={!canSend}
              onClick={openSend}
            >
              <Icon n="send" />
              <span className="bl">Send to publisher</span>
            </button>
          )}
          {exporting ? (
            <button
              className="btn sm primary"
              aria-busy="true"
              title={spec.slideshow ? "Preparing the photos and video" : "The file downloads when ready"}
              onClick={() => {
                if (spec.slideshow) document.querySelector(".slide-fields h3")?.scrollIntoView({ block: "center" });
                else {
                  setTab("export");
                  setSheet(true);
                }
              }}
            >
              <span className="spin" />
              <span className="bl">
                {exporting.status === "queued" ? "Waiting…" : `Exporting ${Math.round(exporting.progress * 100)}%`}
              </span>
            </button>
          ) : (
            <button
              className="btn sm primary"
              aria-label="Export"
              title="Export"
              disabled={!spec.scenes.length}
              onClick={() => startRender("final")}
            >
              <Icon n="download" />
              <span className="bl">{spec.slideshow ? "Export both" : "Export"}</span>
            </button>
          )}
        </div>
      </header>
      {sendTarget && (
        <PublishDialog
          project={id}
          {...sendTarget}
          slideshow={spec.slideshow}
          job={jobs.find(
            (j) =>
              j.kind === "render" &&
              j.quality === "final" &&
              j.project_rev === sendTarget.rev &&
              (((j.status === "running" || j.status === "queued") && spec.style.size === "max") ||
                (j.status === "done" && j.download && j.result?.preset === "max")),
          )}
          onClose={() => setSendTarget(null)}
          onSent={() => {
            api
              .jobs(id)
              .then(setJobs)
              .catch(() => {});
          }}
        />
      )}
      {persona && (
        <AvatarPicker
          onClose={() => setPersona(false)}
          onPickPersona={(p) => newPersona({ personaId: p.id })}
          onPickSaved={(a) => newPersona({ avatarId: a.id })}
          onPick={(a) => newPersona({ avatar: a.id })}
        />
      )}
      {save === "conflict" && (
        <div className="conflict">
          <span className="grow">This project was changed somewhere else (an agent or another tab).</span>
          <button className="btn sm" onClick={() => resolveConflict(false)}>
            Load the other version
          </button>
          <button className="btn sm primary" onClick={() => resolveConflict(true)}>
            Keep mine
          </button>
        </div>
      )}
      {spec.slideshow ? (
        sc?.slide ? (
          <Slides
            id={id}
            spec={spec}
            index={ci}
            select={selectScene}
            assets={assets}
            jobs={jobs}
            update={upScene}
            rev={rev.current}
            saved={save === "saved"}
          />
        ) : (
          <div className="empty">Missing slide layout</div>
        )
      ) : (
        <div className={"editor" + (sheet ? " sheet" : "")}>
          <aside className="strip" aria-label="Scenes">
            <button
              className="addslide"
              onClick={() => {
                setPlaying(false);
                setTransfer("import");
              }}
              title="Import scenes from another project"
            >
              <Icon n="copy" />
              Import
            </button>
            <SceneStrip
              spec={spec}
              assets={assets}
              waiting={waiting}
              cur={ci}
              setCur={selectScene}
              move={(from, to) => {
                setSpec((s) => {
                  const a = [...s.scenes];
                  const [x] = a.splice(from, 1);
                  a.splice(to, 0, x);
                  return { ...s, scenes: a };
                });
                setPlaying(false);
                setCur(to);
              }}
            />
            <button
              className="addslide"
              onClick={addScene}
              title="New scene like the last one (same clip and background): change what you need on the right"
            >
              <Icon n="plus" />
              Scene
            </button>
          </aside>
          <section className="stage">
            {sc ? (
              <>
                <div className="stagebar">
                  <span className="lab">
                    <b>Scene {ci + 1}</b> of {spec.scenes.length}
                  </span>
                  <div className="grow" />
                  <button
                    className={"btn sm rz" + (redzone ? " on" : "")}
                    aria-pressed={redzone}
                    onClick={() => setRedzone(!redzone)}
                    title="Red zone: the app's buttons and text cover these parts (top 10%, bottom 15%, right 10%). Editor only, not in the video."
                  >
                    Red zone
                  </button>
                  <button className="btn sm" title="Add text on the screen (not a caption)" onClick={addText}>
                    <b>T</b> Text
                  </button>
                  <button
                    className={"btn sm" + (keysMode ? " primary" : "")}
                    disabled={!sc.clip || !!layoutOf(sc)}
                    onClick={() => {
                      setKeysMode(!keysMode);
                      setCropMode(false);
                    }}
                    title="Keyframes: move the playhead, then drag the person (or change Size) to set the position at that time"
                  >
                    ◆ Keys{sc.keys.length ? ` ${sc.keys.length}` : ""}
                  </button>
                  <button
                    className={"btn sm" + (cropMode ? " primary" : "")}
                    disabled={!sc.clip || !!layoutOf(sc)}
                    onClick={() => {
                      setCropMode(!cropMode);
                      setKeysMode(false);
                    }}
                    title="Crop the talking clip"
                  >
                    {cropMode ? "Done" : "Crop"}
                  </button>
                  {sc.clip && !layoutOf(sc) && (
                    <SideSeg
                      value={sc.side}
                      fallback={spec.style.person.side}
                      onChange={(v) => upScene((x) => ({ ...x, side: v }))}
                    />
                  )}
                </div>
                <Stage
                  spec={spec}
                  sc={sc}
                  assets={assets}
                  onScene={upScene}
                  local={localT}
                  playing={playing}
                  cropMode={cropMode && !layoutOf(sc)}
                  keysMode={keysMode && !layoutOf(sc)}
                  bus={frameBus}
                  ci={ci}
                  selText={selText}
                  setSelText={setSelText}
                  redzone={redzone}
                />
              </>
            ) : (
              <div className="empty" style={{ margin: "auto" }}>
                <b>Add the first scene</b>A scene = a talking clip + a background (or a background with captions only).
                <br />
                <br />
                <button className="btn primary" onClick={() => setPick({ what: "newScene" })}>
                  <Icon n="plus" />
                  Add a scene
                </button>
              </div>
            )}
            {spec.scenes.length > 0 && (
              <Timeline
                spec={spec}
                assets={assets}
                tm={tm}
                t={t}
                seek={seek}
                cur={ci}
                playing={playing}
                setPlaying={setPlaying}
                upSceneAt={upSceneAt}
                bus={frameBus}
                selText={selText}
                onText={(_i, id, at) => {
                  setPlaying(false);
                  seek(at + 0.001);
                  setSelText(id);
                }}
              />
            )}
          </section>
          <aside ref={panel} className="panel">
            <div className="ptabs" role="tablist" aria-label="Settings">
              {PANEL_TABS.map(([k, l]) => {
                const busy =
                  k === "export" &&
                  jobs.some((j) => j.kind === "render" && (j.status === "queued" || j.status === "running"));
                const n = k === "text" ? sc?.texts.length || 0 : 0;
                return (
                  <button
                    key={k}
                    role="tab"
                    aria-selected={tab === k}
                    onClick={() => {
                      if (tab === k && sheet) setSheet(false);
                      else {
                        setTab(k);
                        setSheet(true);
                      }
                    }}
                  >
                    {l}
                    {n ? <i className="cnt">{n}</i> : null}
                    {busy ? <i className="spin" /> : null}
                  </button>
                );
              })}
              <button
                className="pclose"
                aria-label={sheet ? "Close settings" : "Open settings"}
                onClick={() => setSheet(!sheet)}
              >
                <Icon n="chev" className={"ico" + (sheet ? "" : " flip")} />
              </button>
            </div>
            <div className="pbody">
              {tab === "export" && (
                <>
                  <ExportSection
                    projectId={id}
                    jobs={jobs}
                    canSend={canSend}
                    onPublish={openSend}
                    onRender={startRender}
                    onCancel={async (j) => {
                      await api.cancelJob(j.id).catch(() => {});
                      setJobs(await api.jobs(id));
                    }}
                  />
                  <StylePanel
                    spec={spec}
                    setSpec={setSpec}
                    upStyle={upStyle}
                    assets={assets}
                    setPick={setPick}
                    part="export"
                  />
                </>
              )}
              {tab === "scene" && sc && (
                <ScenePanel
                  copyScenes={() => {
                    setPlaying(false);
                    setTransfer("copy");
                  }}
                  take={retakes.find((t) => t.scene === sc.id && t.clip === sc.clip)}
                  regenerate={async () => {
                    if (!sc.clip) return;
                    setPlaying(false);
                    if (save === "conflict" || !(await flush())) return toast("Save the project before regenerating.");
                    setRetake({ scene: sc.id, clip: sc.clip, number: ci + 1 });
                  }}
                  spec={spec}
                  sc={sc}
                  ci={ci}
                  assets={assets}
                  wait={waiting[sc.id]}
                  upScene={upScene}
                  setPick={setPick}
                  adjustAll={(a, speaker) => {
                    setSpec((s) => ({
                      ...s,
                      scenes: s.scenes.map((x) =>
                        (speaker ? hasSpeaker(x) : x.background)
                          ? { ...x, [speaker ? "speakerAdjust" : "adjust"]: { ...a } }
                          : x,
                      ),
                    }));
                    toast(
                      speaker
                        ? "Speaker adjustments copied to every visible speaker."
                        : "Background adjustments copied to every scene with a background.",
                    );
                  }}
                  keysMode={keysMode}
                  cropMode={cropMode}
                  local={localT}
                  seekLocal={(x) => {
                    setPlaying(false);
                    seek((tm.starts[ci] ?? 0) + x);
                  }}
                  move={(d) => {
                    const to = ci + d;
                    if (to < 0 || to >= spec.scenes.length) return;
                    setSpec((s) => {
                      const a = [...s.scenes];
                      const [x] = a.splice(ci, 1);
                      a.splice(to, 0, x);
                      return { ...s, scenes: a };
                    });
                    setPlaying(false);
                    setCur(to);
                  }}
                  remove={() => {
                    setSpec((s) => ({ ...s, scenes: s.scenes.filter((_, i) => i !== ci) }));
                    setCur(Math.max(0, ci - 1));
                  }}
                  duplicate={() => {
                    setSpec((s) => {
                      const a = [...s.scenes];
                      a.splice(ci + 1, 0, { ...structuredClone(s.scenes[ci]), id: newScene().id });
                      return { ...s, scenes: a };
                    });
                    setCur(ci + 1);
                  }}
                />
              )}
              {tab === "text" && sc && (
                <TextPanel
                  spec={spec}
                  sc={sc}
                  upScene={upScene}
                  selText={selText}
                  setSelText={setSelText}
                  local={localT}
                  addText={addText}
                />
              )}
              {tab === "captions" && sc && (
                <CaptionPanel
                  spec={spec}
                  sc={sc}
                  clip={sc.clip ? assets.get(sc.clip) || null : null}
                  upScene={upScene}
                  setAllCapPos={(p) =>
                    setSpec((s) => ({ ...s, scenes: s.scenes.map((x) => ({ ...x, capPos: p ? { ...p } : null })) }))
                  }
                />
              )}
              {tab === "captions" && (
                <StylePanel
                  spec={spec}
                  setSpec={setSpec}
                  upStyle={upStyle}
                  assets={assets}
                  setPick={setPick}
                  part="captions"
                />
              )}
              {tab === "style" && (
                <StylePanel
                  spec={spec}
                  setSpec={setSpec}
                  upStyle={upStyle}
                  assets={assets}
                  setPick={setPick}
                  part="look"
                />
              )}
            </div>
          </aside>
        </div>
      )}
      {transfer && (
        <SceneCopy
          mode={transfer}
          id={id}
          name={name}
          spec={spec}
          assets={assets}
          waiting={waiting}
          current={ci}
          close={() => setTransfer(null)}
          copied={toast}
          insert={(next, media, at) => {
            setProjAssets((prev) => [...new Map([...prev, ...media].map((a) => [a.id, a])).values()]);
            setSpec(() => next);
            setSelText(null);
            setKeysMode(false);
            setCropMode(false);
            setSheet(false);
            setTab("scene");
            setCur(at);
            setT(tm.starts[at] ?? tm.total);
          }}
        />
      )}
      {retake && (
        <SceneRetake
          project={id}
          {...retake}
          close={() => setRetake(null)}
          started={(take) => {
            setRetakes((prev) => [take, ...prev.filter((t) => t.scene !== take.scene)]);
            setRetake(null);
            toast("Generating scene " + retake.number + ". The new take will replace the clip when ready.");
          }}
        />
      )}
      {pick && <Picker pick={pick} lib={lib} onPick={onPicked} onClose={() => setPick(null)} />}
    </>
  );
}
const waitLabel = (w: Waiting) =>
  `Clip ${w.n} · ${w.state === "draft" ? "not sent yet" : w.state === "review" ? "review transcript" : w.state === "failed" ? "clip failed" : w.state === "preparing" ? "cutting out" : "at VidLab"}`;
function SceneStrip({
  spec,
  assets,
  waiting,
  cur,
  setCur,
  move,
}: {
  spec: Spec;
  assets: Map<string, Asset>;
  waiting: Record<string, Waiting>;
  cur: number;
  setCur: (i: number) => void;
  move: (a: number, b: number) => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  return (
    <>
      {spec.scenes.map((s, i) => {
        const clip = s.clip ? assets.get(s.clip) : null;
        return (
          <button
            key={s.id}
            className={
              "sthumb" +
              (i === cur ? " on" : "") +
              (drag === i ? " dragging" : "") +
              (over === i && drag !== null && drag !== i ? (drag < i ? " drop-below" : " drop-above") : "")
            }
            draggable
            onDragStart={() => setDrag(i)}
            onDragEnd={() => {
              setDrag(null);
              setOver(null);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(i);
            }}
            onDrop={() => {
              if (drag !== null && drag !== i) move(drag, i);
              setDrag(null);
              setOver(null);
            }}
            onClick={() => setCur(i)}
          >
            <span className="n">{i + 1}</span>
            <span className="tb">
              <MiniCanvas spec={spec} sc={s} assets={assets} />
              <span className={"tl" + (!clip && waiting[s.id] ? " wait" : "")}>
                {clip
                  ? `${clip.name}${clip.meta.duration ? " · " + fmtDur(clip.meta.duration) : ""}`
                  : waiting[s.id]
                    ? waitLabel(waiting[s.id])
                    : "no person"}
              </span>
            </span>
          </button>
        );
      })}
    </>
  );
}
const ADJ_LABEL: Record<keyof Adjust, string> = {
  brightness: "Brightness",
  contrast: "Contrast",
  saturation: "Saturation",
  warmth: "Warmth",
  tint: "Tint",
  highlights: "Highlights",
  shadows: "Shadows",
  blur: "Blur",
  vignette: "Vignette",
};
const hasSpeaker = (sc: Scene) => !!sc.clip && layoutOf(sc) !== "photo";
function AdjustPanel({
  a,
  set,
  applyAll,
  many,
  speaker = false,
}: {
  speaker?: boolean;
  a: Adjust;
  set: (a: Adjust, merge?: boolean) => void;
  applyAll: () => void;
  many: boolean;
}) {
  const changed = !isNeutral(a);
  return (
    <details className="more adjust" open={changed || undefined}>
      <summary>
        Adjust {speaker ? "speaker" : "background"}
        {changed ? " · on" : ""}
      </summary>
      {ADJ_KEYS.filter((k) => !speaker || (k !== "blur" && k !== "vignette")).map((k) => (
        <div className="prow" key={k}>
          <label title="Double-click to reset" onDoubleClick={() => set({ ...a, [k]: 0 })}>
            {ADJ_LABEL[k]}
          </label>
          <input
            type="range"
            min={ADJ_RANGE[k][0]}
            max={ADJ_RANGE[k][1]}
            step={1}
            value={a[k]}
            aria-label={speaker ? "Speaker " + ADJ_LABEL[k] : ADJ_LABEL[k]}
            className={ADJ_RANGE[k][0] < 0 ? "mid" : ""}
            onChange={(e) => set({ ...a, [k]: Number(e.target.value) }, true)}
          />
          <span className="val">
            {a[k] > 0 && ADJ_RANGE[k][0] < 0 ? "+" : ""}
            {a[k]}
          </span>
        </div>
      ))}
      <div className="btnrow">
        <button className="btn sm" disabled={!changed} onClick={() => set({ ...NEUTRAL })}>
          Reset
        </button>
        {many && (
          <button
            className="btn sm"
            onClick={applyAll}
            title={speaker ? "Copy to every scene with a visible speaker" : "Copy to every scene with a background"}
          >
            Apply to all scenes
          </button>
        )}
      </div>
    </details>
  );
}
function SideSeg({
  value,
  fallback,
  onChange,
}: {
  value: Scene["side"];
  fallback: string;
  onChange: (v: Scene["side"]) => void;
}) {
  return (
    <div className="seg small" role="group" aria-label="Person side">
      <button aria-pressed={value === null} onClick={() => onChange(null)} title={`Project default (${fallback})`}>
        Auto
      </button>
      {(["left", "center", "right"] as const).map((v) => (
        <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>
          {v[0].toUpperCase() + v.slice(1)}
        </button>
      ))}
    </div>
  );
}
type Edge = "l" | "r" | "t" | "b";
type Hit =
  | "person"
  | "frame"
  | "card"
  | "ctl"
  | "ctr"
  | "cbr"
  | "cbl"
  | "cap"
  | Edge
  | Handle
  | "trot"
  | "tcorner"
  | `text:${string}`;
function Stage({
  spec,
  sc,
  assets,
  onScene,
  local,
  playing,
  cropMode,
  keysMode,
  bus,
  ci,
  selText,
  setSelText,
  redzone,
}: {
  spec: Spec;
  sc: Scene;
  assets: Map<string, Asset>;
  onScene: (fn: (s: Scene) => Scene, merge?: boolean) => void;
  local: number;
  playing: boolean;
  cropMode: boolean;
  keysMode: boolean;
  bus: React.MutableRefObject<FrameBus>;
  ci: number;
  selText: string | null;
  setSelText: (id: string | null) => void;
  redzone: boolean;
}) {
  const capRect = useRef<Rect | null>(null);
  const textHits = useRef<TextHit[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 300, h: 500 });
  const [tick, setTick] = useState(0);
  const [W, H] = FORMATS[spec.format];
  const clip = sc.clip ? assets.get(sc.clip) || null : null;
  const cs = spec.style.captions;
  const lines = useMemo(
    () =>
      sc.captions ??
      autoCaptions(clip?.words || [], sc.trim.start, sc.trim.end, cs.maxWords, cs.maxChars, cs.lines, sc.speed),
    [sc.captions, clip, sc.trim.start, sc.trim.end, sc.speed, cs.maxWords, cs.maxChars, cs.lines],
  );
  const hit = lines.find((c) => local >= c.s && local < c.e);
  const sample = hit
    ? hit.text
    : playing
      ? null
      : ((lines.find((c) => c.s >= local) ?? lines.at(-1))?.text ?? (cs.on ? "Captions show here" : null));
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth - 40, h: el.clientHeight - 30 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = Math.max(0.05, Math.min(box.w / W, box.h / H));
  const sceneDur = clip ? ((sc.trim.end ?? clip.meta.duration ?? sc.dur) - sc.trim.start) / sc.speed : sc.dur;
  const kind = cropMode ? null : layoutAt(sc, local, sceneDur);
  const still = useStill(clip, !!kind && kind !== "photo" && !playing, sc.trim.start + local * sc.speed, () =>
    setTick((t) => t + 1),
  );
  const [hover, setHover] = useState<Hit | null>(null);
  const [dragging, setDragging] = useState<false | "cap" | "other">(false);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = devicePixelRatio || 1;
    const cw = Math.round(W * scale * dpr),
      ch = Math.round(H * scale * dpr);
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    c.style.width = `${Math.round(W * scale)}px`;
    c.style.height = `${Math.round(H * scale)}px`;
    const prev = ci > 0 ? spec.scenes[ci - 1] : null;
    const side = (x: Scene) => x.side ?? spec.style.person.side;
    const fromX =
      prev && !layoutOf(sc) && !layoutOf(prev) && spec.style.transition === "drag" && side(prev) !== side(sc)
        ? personGeo(spec, prev, prev.clip ? assets.get(prev.clip) || null : null, keyState(spec, prev, 1e9)).x
        : null;
    const paint = () => {
      const r = draw(c.getContext("2d")!, scale * dpr, spec, sc, assets, sample, () => setTick((t) => t + 1), {
        outline: hover === "person" && !cropMode,
        handles: !playing && !cropMode,
        cropEdit: cropMode,
        frame: playing ? bus.current.src : kind ? still.current : null,
        anim: playing ? { t: bus.current.src ? bus.current.t : local, seed: ci, fromX } : null,
        capOutline: hover === "cap" || dragging === "cap",
        t: local,
        selText: playing ? null : selText,
        redzone,
      });
      capRect.current = r.cap;
      textHits.current = r.texts;
    };
    paint();
    bus.current.draw = paint;
  }, [
    spec,
    sc,
    assets,
    scale,
    W,
    H,
    sample,
    tick,
    hover,
    cropMode,
    playing,
    bus,
    ci,
    local,
    dragging,
    keysMode,
    selText,
    redzone,
  ]);
  const pt = (e: React.PointerEvent): [number, number] => {
    const r = ref.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale];
  };
  const tLocal = (h: TextHit, x: number, y: number): [number, number] => {
    const c = Math.cos(h.rot),
      s = Math.sin(h.rot),
      dx = x - h.cx,
      dy = y - h.cy;
    return [dx * c + dy * s, -dx * s + dy * c];
  };
  const tPt = (h: TextHit, u: number, v: number): [number, number] => [
    h.cx + u * Math.cos(h.rot) - v * Math.sin(h.rot),
    h.cy + u * Math.sin(h.rot) + v * Math.cos(h.rot),
  ];
  const at = (e: React.PointerEvent): Hit | null => {
    const [px, py] = pt(e);
    const grab = e.pointerType === "touch" ? 16 : 6;
    const u0 = 1 / scale,
      tol0 = (HANDLE + grab) * u0;
    const near0 = ([x, y]: [number, number]) => Math.hypot(px - x, py - y) <= tol0;
    const sel = !cropMode && !playing && selText ? textHits.current.find((x) => x.id === selText) : null;
    if (sel) {
      const hb = { ...sel, w: sel.w + 16 * u0, h: sel.h + 16 * u0 };
      if (near0(tPt(hb, 0, textKnobV(hb, u0)))) return "trot";
      for (const [cu, cv] of Object.values(CORNERS))
        if (near0(tPt(hb, (cu * hb.w) / 2, (cv * hb.h) / 2))) return "tcorner";
    }
    if (!cropMode)
      for (const h of [...textHits.current].reverse()) {
        const [u, v] = tLocal(h, px, py);
        if (Math.abs(u) <= h.w / 2 + 6 * u0 && Math.abs(v) <= h.h / 2 + 6 * u0) return `text:${h.id}`;
      }
    if (kind === "card" && !playing && !sel) {
      const b = cardBox(sc, W, H);
      for (const [h, x, y] of [
        ["ctl", b.x, b.y],
        ["ctr", b.x + b.w, b.y],
        ["cbl", b.x, b.y + b.h],
        ["cbr", b.x + b.w, b.y + b.h],
      ] as const)
        if (near0([x, y])) return h;
    }
    if (clip && !kind && !cropMode && !playing && !sel) {
      const p = poseAt(spec, sc, clip, local),
        u = 1 / scale,
        tol = (HANDLE + grab) * u;
      const near = ([x, y]: [number, number]) => Math.hypot(px - x, py - y) <= tol;
      if (near(posePt(p, 0, knobV(p, u)))) return "rot";
      for (const [h, [cu, cv]] of Object.entries(CORNERS))
        if (near(posePt(p, (cu * p.g.vw) / 2, (cv * p.g.vh) / 2))) return h as Handle;
    }
    const cr = capRect.current,
      m = (grab + 2) / scale;
    if (!cropMode && cr && px >= cr.x - m && px <= cr.x + cr.w + m && py >= cr.y - m && py <= cr.y + cr.h + m)
      return "cap";
    if (!clip) return null;
    if (kind) {
      const b = cardBox(sc, W, H);
      if (kind === "card" && px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return "card";
      return kind === "photo" ? null : "frame";
    }
    const g = geoAt(spec, sc, clip, local);
    if (cropMode) {
      const tol = (grab + 10) / scale;
      const inX = px > g.vx - tol && px < g.vx + g.vw + tol,
        inY = py > g.vy - tol && py < g.vy + g.vh + tol;
      const cand: [Edge, number][] = [];
      if (inY) cand.push(["l", Math.abs(px - g.vx)], ["r", Math.abs(px - (g.vx + g.vw))]);
      if (inX) cand.push(["t", Math.abs(py - g.vy)], ["b", Math.abs(py - (g.vy + g.vh))]);
      const best = cand.filter((c) => c[1] < tol).sort((a, b) => a[1] - b[1])[0];
      if (best) return best[0];
    }
    const [u, v] = poseLocal(poseAt(spec, sc, clip, local), px, py);
    return Math.abs(u) <= g.vw / 2 && Math.abs(v) <= g.vh / 2 ? "person" : null;
  };
  const keying = keysMode && local > 0.04;
  const setState = (start: Scene, from: KState, st: KState, merge: boolean) => {
    if (keying) {
      onScene((s) => ({ ...s, keys: upsertKey(s.keys, local, st) }), merge);
      return;
    }
    const b = baseState(spec, start);
    onScene(
      (s) => ({
        ...s,
        height: round3(Math.min(1.5, Math.max(0.1, b.h + st.h - from.h))),
        nudge: { x: round3(b.x + st.x - from.x), y: round3(Math.max(-0.6, b.y + st.y - from.y)) },
        rot: Math.round(Math.min(30, Math.max(-30, b.r + st.r - from.r)) * 10) / 10,
      }),
      merge,
    );
  };
  const dragRef = useRef<{
    mode: Hit | "bg";
    x: number;
    y: number;
    start: Scene;
    cap0: {
      x: number;
      y: number;
    };
    pose: Pose | null;
    p0: [number, number];
    tid: string | null;
    th: TextHit | null;
    moved?: boolean;
  } | null>(null);
  const down = (e: React.PointerEvent) => {
    const mode = at(e) ?? "bg";
    const tid = mode.startsWith("text:") ? mode.slice(5) : mode === "trot" || mode === "tcorner" ? selText : null;
    if (tid !== selText) setSelText(tid);
    dragRef.current = {
      mode,
      x: e.clientX,
      y: e.clientY,
      start: sc,
      cap0: capPos(spec, sc),
      pose: clip ? poseAt(spec, sc, clip, local) : null,
      p0: pt(e),
      tid,
      th: tid ? (textHits.current.find((x) => x.id === tid) ?? null) : null,
    };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(dragRef.current.mode === "cap" ? "cap" : "other");
  };
  const move = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) {
      setHover(at(e));
      return;
    }
    const dx = (e.clientX - d.x) / scale,
      dy = (e.clientY - d.y) / scale;
    const first = !d.moved;
    d.moved = true;
    const upText = (fn: (t: TextItem) => TextItem) =>
      onScene((s) => ({ ...s, texts: s.texts.map((t) => (t.id === d.tid ? fn(t) : t)) }), !first);
    const t0 = d.tid ? d.start.texts.find((t) => t.id === d.tid) : null;
    if (d.mode.startsWith("text:") && t0) {
      let x = Math.min(1, Math.max(0, t0.x + dx / W));
      const y = Math.min(1, Math.max(0, t0.y + dy / H));
      if (Math.abs(x - 0.5) < 0.015) x = 0.5;
      upText((t) => ({ ...t, x: round3(x), y: round3(y) }));
    } else if (d.mode === "tcorner" && t0 && d.th) {
      const [px, py] = pt(e);
      const f = Math.hypot(px - d.th.cx, py - d.th.cy) / Math.max(1, Math.hypot(d.p0[0] - d.th.cx, d.p0[1] - d.th.cy));
      upText((t) => ({ ...t, size: Math.round(Math.min(240, Math.max(16, t0.size * f))) }));
    } else if (d.mode === "trot" && t0 && d.th) {
      const [px, py] = pt(e),
        h = d.th;
      let da = Math.atan2(px - h.cx, -(py - h.cy)) - Math.atan2(d.p0[0] - h.cx, -(d.p0[1] - h.cy));
      da = Math.atan2(Math.sin(da), Math.cos(da));
      let r = Math.min(45, Math.max(-45, t0.rot + (da * 180) / Math.PI));
      if (Math.abs(r) < 1.5) r = 0;
      upText((t) => ({ ...t, rot: Math.round(r * 2) / 2 }));
    } else if (d.mode === "cap") {
      let x = Math.min(0.95, Math.max(0.05, d.cap0.x + dx / W)),
        y = Math.min(0.95, Math.max(0.05, d.cap0.y + dy / H));
      if (Math.abs(x - 0.5) < 0.02) x = 0.5;
      if (Math.abs(y - 0.5) < 0.012) y = 0.5;
      x = round3(x);
      y = round3(y);
      onScene((s) => ({ ...s, capPos: x === 0.5 && y === 0.5 ? null : { x, y } }), !first);
    } else if (d.mode === "rot" && d.pose) {
      const p = d.pose,
        [px, py] = pt(e);
      let da = Math.atan2(px - p.cx, -(py - p.cy)) - Math.atan2(d.p0[0] - p.cx, -(d.p0[1] - p.cy));
      da = Math.atan2(Math.sin(da), Math.cos(da));
      let r = Math.min(30, Math.max(-30, p.st.r + (da * 180) / Math.PI));
      if (Math.abs(r) < 1.5) r = 0;
      setState(d.start, p.st, { ...p.st, r: Math.round(r * 2) / 2 }, !first);
    } else if (d.mode in CORNERS && d.pose) {
      const p = d.pose,
        [cu, cv] = CORNERS[d.mode as keyof typeof CORNERS],
        [px, py] = pt(e);
      const [ax, ay] = posePt(p, (-cu * p.g.vw) / 2, (-cv * p.g.vh) / 2),
        [bx, by] = posePt(p, (cu * p.g.vw) / 2, (cv * p.g.vh) / 2);
      const f = ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2);
      const h = round3(Math.min(1.5, Math.max(0.1, p.st.h * f))),
        k = h / p.st.h;
      const tx = ax + (p.cx - ax) * k,
        ty = ay + (p.cy - ay) * k;
      const g0 = personGeo(spec, d.start, clip, { x: 0, y: 0, h, r: p.st.r });
      setState(
        d.start,
        p.st,
        { ...p.st, h, x: round3((tx - (g0.vx + g0.vw / 2)) / W), y: round3((ty - (g0.vy + g0.vh / 2)) / H) },
        !first,
      );
    } else if (d.mode === "person" && keying) {
      const st = keyState(spec, d.start, local) ?? baseState(spec, d.start);
      const x = st.x + dx / W,
        y = Math.max(-0.6, st.y + dy / H);
      onScene((s) => ({ ...s, keys: upsertKey(s.keys, local, { ...st, x, y }) }), !first);
    } else if (d.mode === "person") {
      onScene(
        (s) => ({
          ...s,
          nudge: { x: round3(d.start.nudge.x + dx / W), y: round3(Math.max(-0.6, d.start.nudge.y + dy / H)) },
        }),
        !first,
      );
    } else if (d.mode === "card") {
      const c = cardOf(d.start);
      let x = clamp01(c.x + dx / W);
      if (Math.abs(x - 0.5) < 0.015) x = 0.5;
      onScene((s) => ({ ...s, card: { ...c, x, y: clamp01(c.y + dy / H) } }), !first);
    } else if (d.mode === "ctl" || d.mode === "ctr" || d.mode === "cbl" || d.mode === "cbr") {
      const c = cardOf(d.start),
        sx = d.mode[2] === "r" ? 1 : -1,
        sy = d.mode[1] === "b" ? 1 : -1;
      const w = Math.min(1, Math.max(0.15, c.w + (sx * dx) / W)),
        h = Math.min(0.9, Math.max(0.08, c.h + (sy * dy) / H));
      onScene(
        (s) => ({
          ...s,
          card: {
            ...c,
            w: round3(w),
            h: round3(h),
            x: clamp01(c.x + (sx * (w - c.w)) / 2),
            y: clamp01(c.y + (sy * (h - c.h)) / 2),
          },
        }),
        !first,
      );
    } else if (d.mode === "frame") {
      const f = frameOf(d.start),
        v = frameView(spec, d.start, clip, local),
        exX = v.w - W / v.zoom,
        exY = v.h - H / v.zoom;
      onScene(
        (s) => ({
          ...s,
          frame: {
            ...f,
            x: exX > 1 ? clamp01(f.x - dx / v.z / exX) : f.x,
            y: exY > 1 ? clamp01(f.y - dy / v.z / exY) : f.y,
          },
        }),
        !first,
      );
    } else if (d.mode === "bg") {
      const bga = sc.background ? assets.get(sc.background) : null;
      const iw = bga?.meta.w || W,
        ih = bga?.meta.h || H;
      const s0 = Math.max((W * sc.bg.zoom) / iw, (H * sc.bg.zoom) / ih);
      const exX = iw * s0 - W,
        exY = ih * s0 - H;
      onScene(
        (s) => ({
          ...s,
          bg: {
            ...s.bg,
            x: Math.abs(exX) > 1 ? clamp01(d.start.bg.x - dx / exX) : s.bg.x,
            y: Math.abs(exY) > 1 ? clamp01(d.start.bg.y - dy / exY) : s.bg.y,
          },
        }),
        !first,
      );
    } else if (d.mode === "l" || d.mode === "r" || d.mode === "t" || d.mode === "b") {
      const g = geoAt(spec, d.start, clip, local);
      const c0 = d.start.crop,
        edge = d.mode as Edge;
      const delta = edge === "l" ? dx / g.w : edge === "r" ? -dx / g.w : edge === "t" ? dy / g.h : -dy / g.h;
      const other = edge === "l" ? c0.r : edge === "r" ? c0.l : edge === "t" ? c0.b : c0.t;
      const v = round3(Math.min(0.45, 0.9 - other, Math.max(0, c0[edge] + delta)));
      onScene((s) => ({ ...s, crop: { ...s.crop, [edge]: v } }), !first);
    }
  };
  const up = () => {
    dragRef.current = null;
    setDragging(false);
  };
  const cursor =
    hover === "card"
      ? "move"
      : hover === "ctl" || hover === "cbr"
        ? "nwse-resize"
        : hover === "ctr" || hover === "cbl"
          ? "nesw-resize"
          : hover === "l" || hover === "r"
            ? "ew-resize"
            : hover === "t" || hover === "b"
              ? "ns-resize"
              : hover === "cap" || hover?.startsWith("text:")
                ? "move"
                : hover === "tcorner"
                  ? "nwse-resize"
                  : hover === "trot"
                    ? "grab"
                    : hover === "tl" || hover === "br"
                      ? "nwse-resize"
                      : hover === "tr" || hover === "bl"
                        ? "nesw-resize"
                        : hover === "rot"
                          ? "grab"
                          : undefined;
  return (
    <div className="canvaswrap" ref={wrap}>
      <canvas
        ref={ref}
        className={dragging && dragging !== "cap" ? "dragging" : ""}
        style={cursor ? { cursor } : undefined}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={() => setHover(null)}
      />
      <div className="hint">
        {kind
          ? {
              full: "Drag the picture to choose what shows (when zoomed in)",
              photo: "Drag the photo to choose what shows",
              card: "Drag the photo card to move it · drag a corner to resize it",
            }[kind]
          : keysMode
            ? local > 0.04
              ? `Keys on · drag, resize or turn the person: keyframe at ${local.toFixed(2)} s`
              : "Keys on · move the playhead into the scene, then drag the person to set a keyframe"
            : cropMode
              ? "Drag an orange edge to crop the clip · Done when finished"
              : !clip
                ? "No person · drag the background or the captions to move them"
                : "Drag to move · corners resize · round knob turns the person · mask shows in Preview"}
      </div>
    </div>
  );
}
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp01 = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
function ExportSection({
  projectId,
  jobs,
  onRender,
  onCancel,
  canSend,
  onPublish,
}: {
  canSend: boolean;
  onPublish: () => void;
  projectId: string;
  jobs: Job[];
  onRender: (q: "preview" | "final") => void;
  onCancel: (j: Job) => void;
}) {
  const { features } = useApp();
  const sn = usePublishSends(projectId);
  const renders = jobs.filter((j) => j.kind === "render");
  const running = renders.filter((j) => j.status === "queued" || j.status === "running");
  const last = renders.find((j) => j.status === "done");
  const failed = renders.find((j) => j.status === "failed");
  const [showAll, setShowAll] = useState(false);
  return (
    <div className="psec">
      <h3>
        Renders
        <span className="grow" />
        {features.publisher && (
          <button className="btn sm primary" disabled={!canSend} onClick={onPublish}>
            <Icon n="send" />
            Send to publisher
          </button>
        )}
      </h3>
      {!renders.length && (
        <div className="btnrow">
          <button className="btn sm" onClick={() => onRender("preview")}>
            <Icon n="play" />
            Quick preview
          </button>
          <button className="btn sm primary" onClick={() => onRender("final")}>
            <Icon n="download" />
            Export MP4
          </button>
        </div>
      )}
      <span className="muted">Preview (top right) = half size, fast. Export = full size, final file.</span>
      {running.map((j) => (
        <div key={j.id} className="jobrow">
          <span className="spin" />
          <span className="grow">
            {j.quality === "preview" ? "Preview" : "Export"}:{" "}
            {j.message || (j.status === "queued" ? "waiting for the render node" : "working")}
          </span>
          <span className="val">{Math.round(j.progress * 100)}%</span>
          <button className="iconbtn" aria-label="Cancel" onClick={() => onCancel(j)}>
            <Icon n="x" />
          </button>
          <i className="jbar" style={{ width: `${Math.round(j.progress * 100)}%` }} />
        </div>
      ))}
      {failed && (!last || failed.created_at > last.created_at) && (
        <div className="note bad">Render failed: {failed.error}</div>
      )}
      {running.length > 0 && last && (
        <span className="muted">Below: the last finished render. The new one replaces it when it is done.</span>
      )}
      {last && (
        <div className="outbox">
          <video
            key={last.id}
            src={last.video || undefined}
            poster={last.poster || undefined}
            controls
            playsInline
            preload="metadata"
          />
          <div className="prow">
            <span className="chip">{last.quality === "preview" ? "preview" : "final"}</span>
            {last.result?.width ? (
              <span className="muted">
                {last.result.width}×{last.result.height} · {last.result.fps} fps · {fmtDur(last.result.duration)}
                {last.result.size ? " · " + fmtSize(last.result.size) : ""}
              </span>
            ) : null}
            <div className="grow" />
            {last.download && (
              <a className="btn sm" href={last.download}>
                <Icon n="download" />
                Download
              </a>
            )}
          </div>
          <PublishSends sends={sn.sends} job={last.id} reload={sn.load} />
        </div>
      )}
      {renders.length > 1 && (
        <button className="linkbtn" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Hide" : "Show"} earlier renders ({renders.length})
        </button>
      )}
      {showAll && (
        <div className="jobs">
          {renders.map((j) => (
            <div className="jobline" key={j.id}>
              <span className={"chip job-" + j.status}>{j.status}</span>
              <span>{j.quality}</span>
              <span className="muted grow">
                {new Date(j.created_at).toLocaleString(undefined, {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
              {j.download && (
                <a className="linkbtn" href={j.download}>
                  download
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
function LenField({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [txt, setTxt] = useState(String(value));
  useEffect(() => {
    if (Number(txt) !== value) setTxt(String(value));
  }, [value]);
  return (
    <input
      type="number"
      className="num"
      min={0.5}
      max={60}
      step={0.1}
      value={txt}
      onChange={(e) => {
        setTxt(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value !== "" && v >= 0.5 && v <= 60) onChange(Math.round(v * 100) / 100);
      }}
      onBlur={() => setTxt(String(value))}
    />
  );
}
function ScenePanel({
  copyScenes,
  take,
  regenerate,
  spec,
  sc,
  ci,
  assets,
  wait,
  upScene,
  setPick,
  remove,
  duplicate,
  move,
  keysMode,
  local,
  seekLocal,
  cropMode,
  adjustAll,
}: {
  copyScenes: () => void;
  take?: Retake;
  regenerate: () => void;
  adjustAll: (a: Adjust, speaker?: boolean) => void;
  spec: Spec;
  sc: Scene;
  ci: number;
  assets: Map<string, Asset>;
  wait?: Waiting;
  upScene: (fn: (s: Scene) => Scene, merge?: boolean) => void;
  setPick: (p: Pick) => void;
  remove: () => void;
  duplicate: () => void;
  move: (d: -1 | 1) => void;
  keysMode: boolean;
  local: number;
  seekLocal: (t: number) => void;
  cropMode: boolean;
}) {
  const { toast: hookToast, features } = useApp();
  const keying = keysMode && local > 0.04;
  const clip = sc.clip ? assets.get(sc.clip) : null;
  const bg = sc.background ? assets.get(sc.background) : null;
  const kst = keying ? (keyState(spec, sc, local) ?? baseState(spec, sc)) : null;
  const height = kst ? kst.h : (sc.height ?? spec.style.person.height);
  const rot = kst ? kst.r : sc.rot;
  const setRot = (r: number) => {
    if (keying)
      upScene((s) => {
        const st = keyState(spec, s, local) ?? baseState(spec, s);
        return { ...s, keys: upsertKey(s.keys, local, { ...st, r }) };
      }, true);
    else upScene((s) => ({ ...s, rot: r }), true);
  };
  const dur = clip?.meta.duration || 0;
  const [W, H] = FORMATS[spec.format];
  const fit =
    bg?.meta.w && bg.meta.h ? Math.min(W / bg.meta.w, H / bg.meta.h) / Math.max(W / bg.meta.w, H / bg.meta.h) : 0.5;
  const setZoom = (z: number, merge = false) =>
    upScene(
      (s) => ({ ...s, bg: { ...s.bg, zoom: Math.round(z * 1000) / 1000, ...(merge ? {} : { x: 0.5, y: 0.5 }) } }),
      merge,
    );
  return (
    <div className="psec">
      <h3>
        Scene {ci + 1}
        <span className="grow" />
        <button
          className="iconbtn"
          title="Move the scene earlier"
          aria-label="Move scene earlier"
          disabled={ci === 0}
          onClick={() => move(-1)}
        >
          <Icon n="back" />
        </button>
        <button
          className="iconbtn"
          title="Move the scene later"
          aria-label="Move scene later"
          disabled={ci >= spec.scenes.length - 1}
          onClick={() => move(1)}
        >
          <Icon n="back" className="ico flip" />
        </button>
        <button className="iconbtn" title="Duplicate scene" aria-label="Duplicate scene" onClick={duplicate}>
          <Icon n="copy" />
        </button>
        <button className="iconbtn" title="Delete scene" aria-label="Delete scene" onClick={remove}>
          <Icon n="trash" />
        </button>
      </h3>
      <button className="btn sm" onClick={copyScenes}>
        <Icon n="copy" />
        Copy scenes to…
      </button>
      {features.video && features.ai && (
        <button
          className="btn sm"
          onClick={async () => {
            const name = prompt("Save hook style as");
            if (!name?.trim()) return;
            const example =
              clip?.words
                .filter((w) => w.s >= sc.trim.start && w.s < (sc.trim.end ?? Infinity))
                .map((w) => w.w)
                .join(" ") || "";
            try {
              await call("POST", "/api/hooks/styles", {
                name,
                example,
                scene: {
                  ...sc,
                  height: sc.height ?? spec.style.person.height,
                  side: sc.side ?? spec.style.person.side,
                  dur: clip ? ((sc.trim.end ?? dur) - sc.trim.start) / sc.speed : sc.dur,
                },
              });
              hookToast("Saved to Hook styles. Edit the formula and delivery there.");
            } catch (e) {
              hookToast((e as Error).message);
            }
          }}
        >
          Save as hook style
        </button>
      )}
      <div className="imgcur">
        {clip?.thumb ? (
          <img src={clip.thumb} alt="" />
        ) : (
          <span className="ph">
            <Icon n="film" />
          </span>
        )}
        <div className="grow">
          <span className="lbl">Talking clip</span>
          <div className="pr">{clip ? clip.name : wait ? waitLabel(wait) : "none: background and captions only"}</div>
          {clip && statusChip(clip)}
          {!clip && wait && (
            <div className="muted">
              {wait.state === "review"
                ? "The clip is saved. Check the transcript in the plan."
                : wait.state === "failed"
                  ? "Check the error in the plan."
                  : wait.state === "draft"
                    ? "Send the plan to make it; it goes in here by itself."
                    : "The clip goes in here by itself."}
            </div>
          )}
        </div>
        <button className="btn sm" onClick={() => setPick({ what: "clip", scene: ci })}>
          Change
        </button>
      </div>
      {clip &&
        (take && take.status !== "attention" ? (
          <div className="hint">
            <span className="spin" />{" "}
            {take.status === "generating" ? "Generating a new take…" : "Preparing the new clip…"}
          </div>
        ) : (
          <>
            {take?.error && (
              <div className="hint" role="alert">
                {take.error}
              </div>
            )}
            {features.video && (
              <button className="btn sm" onClick={regenerate}>
                <Icon n="sparkle" />
                Regenerate talking clip…
              </button>
            )}
          </>
        ))}
      <div className="imgcur">
        {bg?.thumb || bg?.image ? (
          <img src={bg.thumb || bg.image || ""} alt="" />
        ) : (
          <span className="ph" style={{ background: spec.style.bgColor }} />
        )}
        <div className="grow">
          <span className="lbl">Background</span>
          <div className="pr">{bg ? bg.name : "flat colour"}</div>
          {bg && statusChip(bg)}
          <div className="muted pastehint">Or paste an image here (⌘V)</div>
        </div>
        <button className="btn sm" onClick={() => setPick({ what: "background", scene: ci })}>
          Change
        </button>
      </div>
      {(clip || wait) && (
        <LayoutPanel
          sc={sc}
          local={local}
          dur={clip ? ((sc.trim.end ?? dur) - sc.trim.start) / sc.speed : sc.dur}
          hasPhoto={!!bg}
          clip={clip || null}
          upScene={upScene}
          seekLocal={seekLocal}
        />
      )}
      {clip && !layoutOf(sc) && (
        <>
          <div className="prow">
            <label
              title={
                keying ? `Sets the size in the keyframe at ${local.toFixed(2)} s` : "The person's size for the scene"
              }
            >
              {keying ? "Size ◆" : "Size"}
            </label>
            <input
              type="range"
              min={0.2}
              max={1.2}
              step={0.005}
              value={height}
              onChange={(e) => {
                const h = Number(e.target.value);
                if (keying)
                  upScene((s) => {
                    const st = keyState(spec, s, local) ?? baseState(spec, s);
                    return { ...s, keys: upsertKey(s.keys, local, { ...st, h }) };
                  }, true);
                else upScene((s) => ({ ...s, height: h }), true);
              }}
            />
            <span className="val">{Math.round(height * 100)}%</span>
            {!keying && sc.height !== null && (
              <button className="linkbtn" onClick={() => upScene((s) => ({ ...s, height: null }))}>
                auto
              </button>
            )}
          </div>
          <div className="prow">
            <label
              title={
                keying
                  ? `Turns the person in the keyframe at ${local.toFixed(2)} s`
                  : "Turn the person left or right (or drag the round knob above)"
              }
            >
              {keying ? "Rotate ◆" : "Rotate"}
            </label>
            <input
              type="range"
              min={-30}
              max={30}
              step={0.5}
              value={rot}
              disabled={!clip}
              onChange={(e) => {
                const r = Number(e.target.value);
                setRot(Math.abs(r) < 1 ? 0 : r);
              }}
            />
            <span className="val">
              {rot > 0 ? "+" : ""}
              {rot}°
            </span>
            {rot !== 0 && (
              <button className="linkbtn" onClick={() => setRot(0)}>
                level
              </button>
            )}
          </div>
        </>
      )}
      {!layoutOf(sc) && (sc.keys.length > 0 || keysMode) && (
        <div className="keys">
          <span className="lbl">Keyframes</span>
          {!sc.keys.length && (
            <span className="muted">
              Move the playhead, then drag the person on the preview (or change Size): they move there at that time.
            </span>
          )}
          {sc.keys.length > 0 && (
            <span className="muted">
              Delete: ✕ below, right-click a ◆ on the timeline, or the Delete key when the playhead is on one.
            </span>
          )}
          {sc.keys.map((k, i) => (
            <div className="keyrow" key={i}>
              <button className="linkbtn" title="Go to this keyframe" onClick={() => seekLocal(k.t)}>
                ◆ {k.t.toFixed(2)} s
              </button>
              <div className="seg small" title="How the person gets there">
                {(
                  [
                    ["drag", "Drag"],
                    ["smooth", "Smooth"],
                    ["jump", "Jump"],
                  ] as const
                ).map(([e, l]) => (
                  <button
                    key={e}
                    aria-pressed={k.ease === e}
                    onClick={() =>
                      upScene((s) => ({ ...s, keys: s.keys.map((x, j) => (j === i ? { ...x, ease: e } : x)) }))
                    }
                  >
                    {l}
                  </button>
                ))}
              </div>
              <span className="val" title="The person's size (and rotation) at this keyframe">
                {Math.round(k.h * 100)}%{k.r ? ` ${k.r > 0 ? "+" : ""}${k.r}°` : ""}
              </span>
              <button
                className="iconbtn"
                aria-label="Delete keyframe"
                title="Delete keyframe"
                onClick={() => upScene((s) => ({ ...s, keys: s.keys.filter((_, j) => j !== i) }))}
              >
                <Icon n="x" />
              </button>
            </div>
          ))}
          {sc.keys.length > 1 && (
            <button className="linkbtn" onClick={() => upScene((s) => ({ ...s, keys: [] }))}>
              Remove all keyframes
            </button>
          )}
        </div>
      )}
      <div className="prow">
        <label title="100% = fills the frame. Smaller = the whole image on the colour below (Look).">Bg size</label>
        <input
          type="range"
          min={0.2}
          max={3}
          step={0.01}
          value={sc.bg.zoom}
          disabled={!bg}
          onChange={(e) => setZoom(Number(e.target.value), true)}
        />
        <span className="val">{Math.round(sc.bg.zoom * 100)}%</span>
      </div>
      {bg && (
        <div className="prow">
          <label />
          <div className="seg small">
            <button
              aria-pressed={Math.abs(sc.bg.zoom - 1) < 0.005}
              onClick={() => setZoom(1)}
              title="Fill the frame (crop)"
            >
              Fill
            </button>
            <button
              aria-pressed={Math.abs(sc.bg.zoom - fit) < 0.005}
              onClick={() => setZoom(fit)}
              title="Whole image, colour around it"
            >
              Fit
            </button>
            <button
              aria-pressed={Math.abs(sc.bg.zoom - fit * 0.8) < 0.005}
              onClick={() => setZoom(fit * 0.8)}
              title="Smaller than fit"
            >
              Small
            </button>
          </div>
        </div>
      )}
      {sc.photoCue && (
        <div className="prow">
          <label>Photo intro</label>
          <input
            aria-label="Seconds before speaker appears"
            type="range"
            min="0"
            max="3"
            step="0.1"
            value={sc.photoCue.seconds}
            onChange={(e) => {
              const seconds = Number(e.target.value);
              upScene((s) => ({ ...s, photoCue: { ...s.photoCue!, seconds } }), true);
            }}
          />
          <span>{sc.photoCue.seconds}s</span>
        </div>
      )}
      {sc.photoCue?.recreated && (
        <label className="check">
          <input
            type="checkbox"
            checked={sc.photoCue.label !== false}
            onChange={(e) => upScene((s) => ({ ...s, photoCue: { ...s.photoCue!, label: e.target.checked } }), true)}
          />
          Show “Dramatization” label
        </label>
      )}
      {clip && hasSpeaker(sc) && (
        <AdjustPanel
          speaker
          a={sc.speakerAdjust ?? NEUTRAL}
          set={(a, merge) => upScene((s) => ({ ...s, speakerAdjust: a }), merge)}
          applyAll={() => adjustAll(sc.speakerAdjust ?? NEUTRAL, true)}
          many={spec.scenes.filter(hasSpeaker).length > 1}
        />
      )}
      {bg && (
        <AdjustPanel
          a={sc.adjust}
          set={(a, merge) => upScene((s) => ({ ...s, adjust: a }), merge)}
          applyAll={() => adjustAll(sc.adjust)}
          many={spec.scenes.filter((x) => x.background).length > 1}
        />
      )}
      {!clip && (
        <div className="prow">
          <label title="How long this scene lasts (no clip)">Length</label>
          <LenField value={sc.dur} onChange={(v) => upScene((s) => ({ ...s, dur: v }), true)} />
          <span className="muted">s · silent (music plays if set) · type captions below</span>
        </div>
      )}
      {clip && (
        <label className="check">
          <input
            type="checkbox"
            checked={!!sc.mirror}
            onChange={(e) => upScene((s) => ({ ...s, mirror: e.target.checked }))}
          />
          Mirror speaker
        </label>
      )}
      {clip && (
        <div className="prow">
          <label>Trim</label>
          <input
            type="number"
            className="num"
            min={0}
            step={0.1}
            value={sc.trim.start}
            onChange={(e) => upScene((s) => retrim(s, Math.max(0, Number(e.target.value) || 0), s.trim.end), true)}
          />
          <span className="muted">to</span>
          <input
            type="number"
            className="num"
            min={0}
            step={0.1}
            placeholder={dur ? dur.toFixed(1) : "end"}
            value={sc.trim.end ?? ""}
            onChange={(e) =>
              upScene((s) => retrim(s, s.trim.start, e.target.value === "" ? null : Number(e.target.value)), true)
            }
          />
          <span className="muted">s</span>
        </div>
      )}
      {clip && (
        <div className="prow">
          <label title="Play the clip faster or slower (the voice keeps its pitch)">Speed</label>
          <div className="seg small">
            {[1, 1.1, 1.2, 1.3, 1.5].map((v) => (
              <button
                key={v}
                aria-pressed={Math.abs(sc.speed - v) < 0.005}
                onClick={() => upScene((s) => respeed(s, v))}
              >
                {v}×
              </button>
            ))}
          </div>
          <input
            type="number"
            className="num"
            aria-label="Speed"
            min={0.5}
            max={2}
            step={0.05}
            value={sc.speed}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (v >= 0.5 && v <= 2) upScene((s) => respeed(s, v), true);
            }}
          />
          {sc.speed !== 1 && dur > 0 && (
            <span className="muted">{(((sc.trim.end ?? dur) - sc.trim.start) / sc.speed).toFixed(1)} s</span>
          )}
        </div>
      )}
      <div className="prow">
        <label title="Effect at the start of this scene">Transition in</label>
        <select value={sc.enter} onChange={(e) => upScene((s) => ({ ...s, enter: e.target.value as Enter }))}>
          {ENTERS.map((v) => (
            <option key={v} value={v}>
              {ENTER_LABEL[v]}
            </option>
          ))}
        </select>
      </div>
      {clip && (cropMode || !!(sc.crop.l || sc.crop.r || sc.crop.t || sc.crop.b)) && (
        <div className="cropgrid">
          <span className="lbl">Crop clip</span>
          {(["l", "r", "t", "b"] as const).map((k) => (
            <label key={k}>
              <span>{{ l: "Left", r: "Right", t: "Top", b: "Bottom" }[k]}</span>
              <input
                type="range"
                min={0}
                max={0.45}
                step={0.005}
                value={sc.crop[k]}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  upScene((s) => {
                    const o = k === "l" ? s.crop.r : k === "r" ? s.crop.l : k === "t" ? s.crop.b : s.crop.t;
                    return { ...s, crop: { ...s.crop, [k]: Math.min(v, 0.9 - o) } };
                  }, true);
                }}
              />
              <span className="val">{Math.round(sc.crop[k] * 100)}%</span>
            </label>
          ))}
        </div>
      )}
      {!!(
        sc.nudge.x !== 0 ||
        sc.nudge.y !== 0 ||
        sc.rot ||
        sc.bg.x !== 0.5 ||
        sc.bg.y !== 0.5 ||
        sc.crop.l ||
        sc.crop.r ||
        sc.crop.t ||
        sc.crop.b
      ) && (
        <button
          className="linkbtn"
          onClick={() =>
            upScene((s) => ({
              ...s,
              nudge: { x: 0, y: 0 },
              rot: 0,
              bg: { ...s.bg, x: 0.5, y: 0.5 },
              crop: { l: 0, t: 0, r: 0, b: 0 },
            }))
          }
        >
          Reset position, rotation, crop and background
        </button>
      )}
    </div>
  );
}
type PanelTab = "scene" | "text" | "captions" | "style" | "export";
const PANEL_TABS: [PanelTab, string][] = [
  ["scene", "Scene"],
  ["text", "Text"],
  ["captions", "Captions"],
  ["style", "Style"],
  ["export", "Export"],
];
const FONT_NAMES: Record<CapFont, string> = {
  tiktok: "TikTok Sans",
  igsans: "Instagram Sans",
  ig: "DM Sans",
  sf: "SF",
  "sf-bold": "SF Bold",
  "sf-heavy": "SF Heavy",
};
function TextPanel({
  spec,
  sc,
  upScene,
  selText,
  setSelText,
  local,
  addText,
}: {
  spec: Spec;
  sc: Scene;
  upScene: (fn: (s: Scene) => Scene, merge?: boolean) => void;
  selText: string | null;
  setSelText: (id: string | null) => void;
  local: number;
  addText: () => void;
}) {
  const up = (id: string, c: Partial<TextItem>, merge = true) =>
    upScene((s) => ({ ...s, texts: s.texts.map((t) => (t.id === id ? { ...t, ...c } : t)) }), merge);
  return (
    <div className="psec">
      <h3>
        Text · this scene
        <span className="grow" />
        <button className="btn sm" onClick={addText}>
          <b>T</b> Add text
        </button>
      </h3>
      {!sc.texts.length && (
        <span className="muted">
          Text on the screen, apart from the captions: a hook, a label, a price. Add it, then drag it on the preview;
          corners resize, the round knob turns it.
        </span>
      )}
      {sc.texts.map((t) =>
        t.id !== selText ? (
          <button key={t.id} className="textrow" onClick={() => setSelText(t.id)} title="Edit this text">
            <b>T</b>
            <span>{t.text.trim() || "(empty)"}</span>
            <time>
              {t.s.toFixed(1)}–{t.e == null ? "end" : t.e.toFixed(1)}
            </time>
          </button>
        ) : (
          <div key={t.id} className="textedit">
            <textarea
              value={t.text}
              rows={Math.min(4, t.text.split("\n").length + 1)}
              autoFocus
              onChange={(e) => up(t.id, { text: e.target.value })}
              placeholder="Type the text (Enter = new line)"
            />
            <div className="prow">
              <label>Style</label>
              <div className="seg small">
                {(
                  [
                    ["box", "White box"],
                    ["dark", "Dark box"],
                    ["outline", "Outline"],
                  ] as [TextStyle, string][]
                ).map(([v, l]) => (
                  <button key={v} aria-pressed={t.style === v} onClick={() => up(t.id, { style: v }, false)}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <div className="prow">
              <label>Font</label>
              <select
                value={t.font ?? ""}
                onChange={(e) => up(t.id, { font: (e.target.value || null) as CapFont | null }, false)}
              >
                <option value="">Same as captions ({FONT_NAMES[spec.style.captions.font]})</option>
                {CAP_FONTS.map((f) => (
                  <option key={f} value={f}>
                    {FONT_NAMES[f]}
                  </option>
                ))}
              </select>
            </div>
            <div className="prow">
              <label>Size</label>
              <input
                type="range"
                min={16}
                max={240}
                step={1}
                value={t.size}
                onChange={(e) => up(t.id, { size: Number(e.target.value) })}
              />
              <span className="val">{t.size}</span>
            </div>
            <div className="prow">
              <label>Rotate</label>
              <input
                type="range"
                min={-45}
                max={45}
                step={0.5}
                value={t.rot}
                onChange={(e) => {
                  const r = Number(e.target.value);
                  up(t.id, { rot: Math.abs(r) < 1 ? 0 : r });
                }}
              />
              <span className="val">
                {t.rot > 0 ? "+" : ""}
                {t.rot}°
              </span>
              {t.rot !== 0 && (
                <button className="linkbtn" onClick={() => up(t.id, { rot: 0 }, false)}>
                  level
                </button>
              )}
            </div>
            <div className="prow">
              <label title="Seconds in this scene">Show</label>
              <input
                type="number"
                className="num"
                min={0}
                step={0.1}
                value={t.s}
                onChange={(e) => up(t.id, { s: Math.max(0, Number(e.target.value) || 0) })}
              />
              <span className="muted">to</span>
              <input
                type="number"
                className="num"
                min={0}
                step={0.1}
                placeholder="end"
                value={t.e ?? ""}
                onChange={(e) =>
                  up(t.id, { e: e.target.value === "" ? null : Math.max(t.s + 0.1, Number(e.target.value)) })
                }
              />
              <span className="muted">s</span>
              <button
                className="linkbtn"
                title="Start at the playhead"
                onClick={() => up(t.id, { s: Math.round(local * 10) / 10 }, false)}
              >
                from here
              </button>
            </div>
            <div className="prow">
              <label />
              <button className="linkbtn" onClick={() => up(t.id, { x: 0.5 }, false)}>
                Centre
              </button>
              <button
                className="linkbtn"
                onClick={() => {
                  const c = { ...t, id: newText().id, y: Math.min(0.95, t.y + 0.08) };
                  upScene((s) => ({ ...s, texts: [...s.texts, c] }));
                  setSelText(c.id);
                }}
              >
                Duplicate
              </button>
              <span className="grow" />
              <button
                className="iconbtn"
                aria-label="Delete text"
                title="Delete text (Delete key)"
                onClick={() => {
                  upScene((s) => ({ ...s, texts: s.texts.filter((x) => x.id !== t.id) }));
                  setSelText(null);
                }}
              >
                <Icon n="trash" />
              </button>
              <button className="btn sm" onClick={() => setSelText(null)}>
                Done
              </button>
            </div>
          </div>
        ),
      )}
    </div>
  );
}
function CaptionPanel({
  spec,
  sc,
  clip,
  upScene,
  setAllCapPos,
}: {
  spec: Spec;
  sc: Scene;
  clip: Asset | null;
  upScene: (fn: (s: Scene) => Scene, merge?: boolean) => void;
  setAllCapPos: (p: Scene["capPos"]) => void;
}) {
  const auto = useMemo(
    () =>
      autoCaptions(
        clip?.words || [],
        sc.trim.start,
        sc.trim.end,
        spec.style.captions.maxWords,
        spec.style.captions.maxChars,
        spec.style.captions.lines,
        sc.speed,
      ),
    [
      clip,
      sc.trim.start,
      sc.trim.end,
      sc.speed,
      spec.style.captions.maxWords,
      spec.style.captions.maxChars,
      spec.style.captions.lines,
    ],
  );
  const custom = sc.captions !== null;
  const lines = sc.captions ?? auto;
  const setLine = (i: number, c: Partial<Caption>) =>
    upScene((s) => ({ ...s, captions: (s.captions ?? auto).map((x, j) => (j === i ? { ...x, ...c } : x)) }), true);
  return (
    <div className="psec">
      <h3>
        Captions · this scene
        <span className="grow" />
        <div className="seg small">
          <button aria-pressed={!custom} onClick={() => upScene((s) => ({ ...s, captions: null }))}>
            Auto
          </button>
          <button aria-pressed={custom} onClick={() => upScene((s) => ({ ...s, captions: s.captions ?? auto }))}>
            Edit
          </button>
        </div>
      </h3>
      <div className="prow">
        <label title="Drag the captions on the preview to move them (saved on this scene)">Position</label>
        <span className="muted grow">
          {sc.capPos ? `${Math.round(sc.capPos.x * 100)}% across · ${Math.round(sc.capPos.y * 100)}% down` : "middle"}
        </span>
        {sc.capPos && (
          <button className="linkbtn" onClick={() => upScene((s) => ({ ...s, capPos: null }))}>
            Middle
          </button>
        )}
        {spec.scenes.length > 1 && (
          <button
            className="linkbtn"
            title="Give every scene this caption position"
            onClick={() => setAllCapPos(sc.capPos)}
          >
            Use for all scenes
          </button>
        )}
      </div>
      {!spec.style.captions.on && <span className="muted">Captions are off for this project (Style below).</span>}
      {!clip?.words.length && !custom && (
        <span className="muted">
          {!clip
            ? "No talking clip: press Edit, then + Add line to type captions."
            : clip.status === "ready"
              ? "No speech found in the clip."
              : "The transcript comes when the clip is prepared."}
        </span>
      )}
      <div className="caps">
        {lines.map((c, i) =>
          custom ? (
            <div className="capline" key={i}>
              <input type="text" value={c.text} onChange={(e) => setLine(i, { text: e.target.value })} />
              <input
                type="number"
                className="num"
                step={0.05}
                value={c.s}
                onChange={(e) => setLine(i, { s: Number(e.target.value) || 0 })}
                title="start (s)"
              />
              <input
                type="number"
                className="num"
                step={0.05}
                value={c.e}
                onChange={(e) => setLine(i, { e: Number(e.target.value) || 0 })}
                title="end (s)"
              />
              <button
                className="iconbtn"
                aria-label="Remove line"
                onClick={() => upScene((s) => ({ ...s, captions: (s.captions ?? auto).filter((_, j) => j !== i) }))}
              >
                <Icon n="x" />
              </button>
            </div>
          ) : (
            <div className="capline ro" key={i}>
              <span>{c.text}</span>
              <time>
                {c.s.toFixed(1)}–{c.e.toFixed(1)}
              </time>
            </div>
          ),
        )}
      </div>
      {custom && (
        <button
          className="linkbtn"
          onClick={() =>
            upScene((s) => {
              const l = s.captions ?? auto;
              const last = l.at(-1);
              return {
                ...s,
                captions: [...l, { text: "", s: last ? last.e : 0, e: last ? last.e + 1 : s.clip ? 1 : s.dur }],
              };
            })
          }
        >
          + Add line
        </button>
      )}
    </div>
  );
}
function StylePanel({
  spec,
  setSpec,
  upStyle,
  assets,
  setPick,
  part,
}: {
  spec: Spec;
  setSpec: (fn: (s: Spec) => Spec, merge?: boolean) => void;
  upStyle: (fn: (s: Style) => Style, merge?: boolean) => void;
  assets: Map<string, Asset>;
  setPick: (p: Pick) => void;
  part: "look" | "captions" | "export";
}) {
  const st = spec.style;
  const music = st.audio.music ? assets.get(st.audio.music) : null;
  const seg = <T extends string>(label: string, value: T, opts: [T, string][], on: (v: T) => void, title?: string) => (
    <div className="prow">
      <label title={title}>{label}</label>
      <div className="seg small wrap">
        {opts.map(([v, l]) => (
          <button key={v} aria-pressed={value === v} onClick={() => on(v)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
  if (part === "export")
    return (
      <div className="psec">
        <h3>Export settings · whole video</h3>
        {seg(
          "Quality",
          st.size,
          [
            ["max", "Max"],
            ["small", "Small file"],
          ],
          (v) => upStyle((s) => ({ ...s, size: v })),
          "Max ≈ 35 MB a minute (1080p) · Small file ≈ 10 MB (720p)",
        )}
        {seg(
          "FPS",
          String(spec.fps) as "60" | "30",
          [
            ["60", "60"],
            ["30", "30"],
          ],
          (v) => setSpec((s) => ({ ...s, fps: v === "30" ? 30 : 60 })),
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={st.rife}
            onChange={(e) => upStyle((s) => ({ ...s, rife: e.target.checked }))}
          />
          RIFE: smooth 60 fps (fixes frozen frames)
        </label>
      </div>
    );
  if (part === "captions")
    return (
      <div className="psec">
        <h3>Caption style · whole video</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={st.captions.on}
            onChange={(e) => upStyle((s) => ({ ...s, captions: { ...s.captions, on: e.target.checked } }))}
          />
          Show captions
        </label>
        {seg(
          "Style",
          st.captions.style,
          [
            ["box", "White box"],
            ["dark", "Dark box"],
            ["outline", "Outline"],
          ],
          (v) => upStyle((s) => ({ ...s, captions: { ...s.captions, style: v } })),
        )}
        {seg(
          "Font",
          st.captions.font,
          [
            ["tiktok", "TikTok Sans"],
            ["igsans", "Instagram Sans"],
            ["ig", "DM Sans"],
            ["sf", "SF"],
            ["sf-bold", "SF Bold"],
            ["sf-heavy", "SF Heavy"],
          ],
          (v) => upStyle((s) => ({ ...s, captions: { ...s.captions, font: v } })),
          "The font files are not included: see the README. A missing font falls back to a system font.",
        )}
        <div className="prow">
          <label>Size</label>
          <input
            type="range"
            min={30}
            max={110}
            step={1}
            value={st.captions.size}
            onChange={(e) =>
              upStyle((s) => ({ ...s, captions: { ...s.captions, size: Number(e.target.value) } }), true)
            }
          />
          <span className="val">{st.captions.size}</span>
        </div>
        <details className="more">
          <summary>More: lines, words, spacing, corners</summary>
          {seg(
            "Max lines",
            String(st.captions.lines) as "1" | "2" | "3",
            [
              ["1", "1"],
              ["2", "2"],
              ["3", "3"],
            ],
            (v) => upStyle((s) => ({ ...s, captions: { ...s.captions, lines: Number(v) } })),
            "Rows per caption",
          )}
          <div className="prow">
            <label title="Most words in one caption">Max words</label>
            <input
              type="range"
              min={1}
              max={12}
              step={1}
              value={st.captions.maxWords}
              onChange={(e) =>
                upStyle((s) => ({ ...s, captions: { ...s.captions, maxWords: Number(e.target.value) } }), true)
              }
            />
            <span className="val">{st.captions.maxWords}</span>
          </div>
          <div className="prow">
            <label title="Most characters in one row">Row length</label>
            <input
              type="range"
              min={8}
              max={40}
              step={1}
              value={st.captions.maxChars}
              onChange={(e) =>
                upStyle((s) => ({ ...s, captions: { ...s.captions, maxChars: Number(e.target.value) } }), true)
              }
            />
            <span className="val">{st.captions.maxChars}</span>
          </div>
          <div className="prow">
            <label title="Row height (x font size)">Spacing</label>
            <input
              type="range"
              min={0.9}
              max={1.6}
              step={0.01}
              value={st.captions.spacing}
              onChange={(e) =>
                upStyle((s) => ({ ...s, captions: { ...s.captions, spacing: Number(e.target.value) } }), true)
              }
            />
            <span className="val">{st.captions.spacing.toFixed(2)}</span>
          </div>
          <div className="prow">
            <label>Corners</label>
            <input
              type="range"
              min={0}
              max={60}
              step={1}
              value={st.captions.radius}
              disabled={st.captions.style === "outline"}
              onChange={(e) =>
                upStyle((s) => ({ ...s, captions: { ...s.captions, radius: Number(e.target.value) } }), true)
              }
            />
            <span className="val">{st.captions.radius ? st.captions.radius : "square"}</span>
          </div>
        </details>
      </div>
    );
  return (
    <>
      <div className="psec">
        <h3>Look · whole video</h3>
        {seg(
          "Format",
          spec.format,
          [
            ["9:16", "9:16"],
            ["1:1", "1:1"],
            ["4:5", "4:5"],
            ["16:9", "16:9"],
          ],
          (v) => setSpec((s) => ({ ...s, format: v })),
        )}
        {seg(
          "Mask",
          st.mask,
          [
            ["clean", "Clean"],
            ["phone", "Phone"],
            ["sloppy", "Sloppy"],
          ],
          (v) => upStyle((s) => ({ ...s, mask: v })),
          "Phone = soft halo like a phone app",
        )}
        {seg(
          "Motion",
          st.motion,
          [
            ["none", "Still"],
            ["handheld", "Hand-held"],
            ["shaky", "Shaky"],
          ],
          (v) => upStyle((s) => ({ ...s, motion: v })),
        )}
        {seg(
          "Side change",
          st.transition,
          [
            ["drag", "Awkward drag"],
            ["cut", "Cut"],
          ],
          (v) => upStyle((s) => ({ ...s, transition: v })),
        )}
        {seg(
          "Person",
          st.person.side,
          [
            ["left", "Left"],
            ["center", "Center"],
            ["right", "Right"],
          ],
          (v) => upStyle((s) => ({ ...s, person: { ...s.person, side: v } })),
        )}
        <div className="prow">
          <label>Size</label>
          <input
            type="range"
            min={0.2}
            max={1.2}
            step={0.005}
            value={st.person.height}
            onChange={(e) => upStyle((s) => ({ ...s, person: { ...s.person, height: Number(e.target.value) } }), true)}
          />
          <span className="val">{Math.round(st.person.height * 100)}%</span>
        </div>
        <div className="prow">
          <label>Bg colour</label>
          <input
            type="color"
            className="swatch"
            value={st.bgColor}
            onChange={(e) => upStyle((s) => ({ ...s, bgColor: e.target.value }), true)}
          />
          <span className="muted">around a smaller image, or with no background</span>
        </div>
      </div>
      <div className="psec">
        <h3>Sound · whole video</h3>
        {seg(
          "Room",
          st.audio.room,
          [
            ["off", "Studio (off)"],
            ["room", "Room"],
            ["strong", "Big room"],
          ],
          (v) => upStyle((s) => ({ ...s, audio: { ...s.audio, room: v } })),
        )}
        <div className="prow">
          <label>Loudness</label>
          <input
            type="range"
            min={-24}
            max={-9}
            step={1}
            value={st.audio.loudness}
            onChange={(e) => upStyle((s) => ({ ...s, audio: { ...s.audio, loudness: Number(e.target.value) } }), true)}
          />
          <span className="val">{st.audio.loudness}</span>
        </div>
        <div className="imgcur">
          <span className="ph">
            <Icon n="mic" />
          </span>
          <div className="grow">
            <span className="lbl">Music</span>
            <div className="pr">{music ? music.name : "none"}</div>
          </div>
          <button className="btn sm" onClick={() => setPick({ what: "music" })}>
            {music ? "Change" : "Add"}
          </button>
          {music && (
            <button
              className="iconbtn"
              aria-label="Remove music"
              onClick={() => upStyle((s) => ({ ...s, audio: { ...s.audio, music: null } }))}
            >
              <Icon n="x" />
            </button>
          )}
        </div>
        {music && (
          <div className="prow">
            <label>Music</label>
            <input
              type="range"
              min={-40}
              max={-6}
              step={1}
              value={st.audio.musicVolume}
              onChange={(e) =>
                upStyle((s) => ({ ...s, audio: { ...s.audio, musicVolume: Number(e.target.value) } }), true)
              }
            />
            <span className="val">{st.audio.musicVolume} dB</span>
          </div>
        )}
        {music && (
          <div className="prow">
            <label title="Where the music starts in the track (it fades in)">Music start</label>
            <input
              type="range"
              min={0}
              max={Math.max(0, Math.floor((music.meta.duration || 60) - 10))}
              step={1}
              value={st.audio.musicStart}
              onChange={(e) =>
                upStyle((s) => ({ ...s, audio: { ...s.audio, musicStart: Number(e.target.value) } }), true)
              }
            />
            <span className="val">
              {Math.floor(st.audio.musicStart / 60)}:{String(Math.floor(st.audio.musicStart % 60)).padStart(2, "0")}
            </span>
          </div>
        )}
        {seg(
          "Speed pitch",
          st.audio.pitch,
          [
            ["keep", "Keep voice"],
            ["follow", "Follows speed"],
          ],
          (v) => upStyle((s) => ({ ...s, audio: { ...s.audio, pitch: v } })),
          "When a scene is faster or slower: keep the voice pitch, or let it go higher/lower like a tape",
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={st.audio.sfx.on}
            onChange={(e) =>
              upStyle((s) => ({ ...s, audio: { ...s.audio, sfx: { ...s.audio.sfx, on: e.target.checked } } }))
            }
          />
          Sound effects (made in code)
        </label>
        {st.audio.sfx.on && (
          <>
            <div className="prow">
              <label>Effects</label>
              <div className="seg small wrap">
                {SFX_KINDS.map((k) => {
                  const on = st.audio.sfx.kinds.includes(k);
                  const title = {
                    whoosh: "On scene changes",
                    pop: "When a text appears",
                    riser: "Into the last scene",
                    hit: "At the start",
                  }[k];
                  return (
                    <button
                      key={k}
                      title={title}
                      aria-pressed={on}
                      onClick={() =>
                        upStyle((s) => ({
                          ...s,
                          audio: {
                            ...s.audio,
                            sfx: {
                              ...s.audio.sfx,
                              kinds: on
                                ? s.audio.sfx.kinds.filter((x) => x !== k)
                                : SFX_KINDS.filter((x) => x === k || s.audio.sfx.kinds.includes(x)),
                            },
                          },
                        }))
                      }
                    >
                      {k}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="prow">
              <label>Effects level</label>
              <input
                type="range"
                min={-40}
                max={-6}
                step={1}
                value={st.audio.sfx.volume}
                onChange={(e) =>
                  upStyle(
                    (s) => ({ ...s, audio: { ...s.audio, sfx: { ...s.audio.sfx, volume: Number(e.target.value) } } }),
                    true,
                  )
                }
              />
              <span className="val">{st.audio.sfx.volume} dB</span>
            </div>
            <div className="prow">
              <label>Variant</label>
              <span className="val">#{st.audio.sfx.seed}</span>
              <button
                className="btn sm"
                onClick={() =>
                  upStyle((s) => ({
                    ...s,
                    audio: { ...s.audio, sfx: { ...s.audio.sfx, seed: Math.floor(Math.random() * 1e6) } },
                  }))
                }
              >
                New sounds
              </button>
            </div>
          </>
        )}
        <details className="more">
          <summary>More: voice pitch, voice tone, room shape</summary>
          {st.audio.room !== "off" && (
            <div className="prow">
              <label title="Reverb time">Room size</label>
              <input
                type="range"
                min={0.2}
                max={1.2}
                step={0.01}
                value={st.audio.roomSize ?? ROOM_PRESETS[st.audio.room][0]}
                onChange={(e) =>
                  upStyle((s) => ({ ...s, audio: { ...s.audio, roomSize: Number(e.target.value) } }), true)
                }
              />
              <span className="val">{st.audio.roomSize == null ? "preset" : st.audio.roomSize.toFixed(2) + " s"}</span>
            </div>
          )}
          {st.audio.room !== "off" && (
            <div className="prow">
              <label>Room amount</label>
              <input
                type="range"
                min={0}
                max={1.2}
                step={0.01}
                value={st.audio.roomWet ?? ROOM_PRESETS[st.audio.room][1]}
                onChange={(e) =>
                  upStyle((s) => ({ ...s, audio: { ...s.audio, roomWet: Number(e.target.value) } }), true)
                }
              />
              <span className="val">
                {st.audio.roomWet == null ? "preset" : Math.round(st.audio.roomWet * 100) + "%"}
              </span>
            </div>
          )}
          <div className="prow">
            <label title="Voice pitch in semitones; the speed stays">Voice pitch</label>
            <input
              type="range"
              min={-2}
              max={2}
              step={0.1}
              value={st.audio.pitchShift}
              onChange={(e) =>
                upStyle((s) => ({ ...s, audio: { ...s.audio, pitchShift: Number(e.target.value) } }), true)
              }
            />
            <span className="val">
              {st.audio.pitchShift > 0 ? "+" : ""}
              {st.audio.pitchShift}
            </span>
          </div>
          <div className="prow">
            <label title="Brightness of the voice">Voice tone</label>
            <input
              type="range"
              min={-6}
              max={6}
              step={0.5}
              value={st.audio.eqTilt}
              onChange={(e) => upStyle((s) => ({ ...s, audio: { ...s.audio, eqTilt: Number(e.target.value) } }), true)}
            />
            <span className="val">
              {st.audio.eqTilt > 0 ? "+" : ""}
              {st.audio.eqTilt} dB
            </span>
          </div>
          <div className="prow">
            <label>Room shape</label>
            <span className="val">#{st.audio.roomSeed}</span>
            <button
              className="btn sm"
              onClick={() =>
                upStyle((s) => ({ ...s, audio: { ...s.audio, roomSeed: Math.floor(Math.random() * 1e6) } }))
              }
            >
              New room
            </button>
            <button
              className="btn sm"
              onClick={() =>
                upStyle((s) => ({
                  ...s,
                  audio: { ...s.audio, roomSize: null, roomWet: null, roomSeed: 5, eqTilt: 0, pitchShift: 0 },
                }))
              }
            >
              Reset
            </button>
          </div>
        </details>
      </div>
    </>
  );
}
function Picker({
  pick,
  lib,
  onPick,
  onClose,
}: {
  pick: NonNullable<Pick>;
  lib: ReturnType<typeof useAssets>;
  onPick: (a: Asset | null) => void;
  onClose: () => void;
}) {
  const [query, search] = useState("");
  const [uses, setUses] = useState<Record<
    string,
    {
      n: number;
    }
  > | null>(null);
  const [least, setLeast] = useState(false);
  const isBg = pick.what === "background";
  useEffect(() => {
    if (isBg)
      api
        .photoUses()
        .then(setUses)
        .catch(() => {});
  }, [isBg]);
  const kinds: Kind[] =
    pick.what === "background" ? ["image", "video"] : pick.what === "music" ? ["audio", "video"] : ["video"];
  const title =
    pick.what === "background"
      ? "Pick a background"
      : pick.what === "music"
        ? "Pick music"
        : pick.what === "newScene"
          ? "New scene: pick the talking clip"
          : "Pick the talking clip";
  const list = (lib.assets || []).filter(
    (a) =>
      matches(query, a.name, a.meta.brandDescription) &&
      (kinds.includes(a.kind as Kind) || (a.kind === "unknown" && a.status !== "failed")),
  );
  if (least && uses) list.sort((x, y) => (uses[x.id]?.n ?? 0) - (uses[y.id]?.n ?? 0));
  const accept = pick.what === "background" ? "image/*,video/*" : pick.what === "music" ? "audio/*,video/*" : "video/*";
  return (
    <>
      <div className="scrim on" onClick={onClose} />
      <div className="dialog" role="dialog" aria-label={title}>
        <div className="dhead">
          <h2>{title}</h2>
          <button className="iconbtn" aria-label="Close" onClick={onClose}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody">
          <Uploader
            compact
            accept={accept}
            onAdded={(a) => {
              lib.setAssets((x) => [a, ...(x || [])]);
              lib.load();
              onPick(a);
            }}
          />
          <input
            className="browse-search"
            type="search"
            aria-label="Search media"
            placeholder="Search files or photo descriptions"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {isBg && uses && (
            <label className="gs-least">
              <input type="checkbox" checked={least} onChange={(e) => setLeast(e.target.checked)} /> Least used first
            </label>
          )}
          {lib.assets === null ? (
            <span className="spin" />
          ) : !list.length ? (
            <div className="muted">{query ? "No matches" : "Upload a file to get started."}</div>
          ) : (
            <div className="agrid small">
              {list.map((a) => (
                <AssetTile
                  key={a.id}
                  a={a}
                  uses={isBg && uses ? (uses[a.id]?.n ?? 0) : undefined}
                  onClick={() => onPick(a)}
                />
              ))}
            </div>
          )}
        </div>
        {pick.what === "background" && (
          <div className="dfoot">
            <button className="btn sm" onClick={() => onPick(null)}>
              No background (flat colour)
            </button>
          </div>
        )}
        {(pick.what === "clip" || pick.what === "newScene") && (
          <div className="dfoot">
            <button className="btn sm" onClick={() => onPick(null)}>
              No person (background and captions only)
            </button>
          </div>
        )}
      </div>
    </>
  );
}
