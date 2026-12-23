import { AccessoryPicker } from "./Accessories";
import { equipped, personRefs } from "../lib/accessories";
import { dressed, type Outfit } from "../lib/wardrobe";
import { isLayout, LAYOUTS, LAYOUT_LABEL, type Layout } from "../lib/framed";
import { addedLayout, applyStyle, VIDEO_STYLES, type VideoStyle } from "../lib/videoStyle";
import { usePersonas, PersonaList, PersonaCard, selectedPersona, unlinkedLooks } from "./Persona";
import type { Persona } from "../lib/api";
import { spokenNumbers } from "../lib/spokenNumbers";
import { BatchVariations } from "./Variations";
import { matches } from "./Browse";
import { IntroPicker } from "./CameraRoll";
import { ScriptWriter } from "./ScriptWriter";
import { BrandPicker } from "./PlanBackgrounds";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../App";
import { Icon } from "../icons";
import { api, fmtDur, type Avatar, type Project, type PlanAsset, type PlanQuote } from "../lib/api";
import {
  clipSettings,
  clampDur,
  isClipModel,
  needsTranscriptReview,
  autoDur,
  changeSettings,
  modelLimits,
  segmentPrompt,
  DEFAULT_PROMPT,
  FAST,
  inFlight,
  MODELS,
  newSegment,
  pace,
  splitPlan,
  words,
  type ClipModel,
  type Plan,
  type PlanData,
  type PlanSettings,
  type Segment,
} from "../lib/plan";
import { AssetTile, Uploader, useAssets } from "./Library";
import { Creator } from "./Hooks";
import "../planner.css";
const STATUS_LABEL: Record<Plan["status"], string> = {
  draft: "draft",
  generating: "making clips",
  assembling: "assembling",
  done: "done",
  attention: "needs you",
};
const statusClass = (s: Plan["status"]) =>
  s === "done" ? "pass" : s === "attention" ? "fail" : s === "draft" ? "" : "warn";
const usd = (x: number | null | undefined) => (x == null ? "" : `$${x < 1 ? x.toFixed(3) : x.toFixed(2)}`);
export function PlanEditor({ id }: { id: string }) {
  const { go, toast, features } = useApp();
  const setupRef = useRef<HTMLElement>(null);
  const clipsRef = useRef<HTMLElement>(null);
  const jump = (section: HTMLElement | null) => section?.scrollIntoView({ block: "start" });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [assets, setAssets] = useState<Map<string, PlanAsset>>(new Map());
  const [project, setProject] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [writing, showWriter] = useState(false);
  const [batch, openBatch] = useState(false);
  const [autoRetry, allowRetry] = useState(false);
  const [quote, setQuote] = useState<PlanQuote | null>(null);
  const [busy, setBusy] = useState<"" | "quote" | "send" | "refresh" | "assemble" | "hooks" | "delete">("");
  const [picking, setPicking] = useState(false);
  const [copying, setCopying] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const pending = useRef<Record<string, unknown>>({});
  const timer = useRef<number | null>(null);
  const saving = useRef<Promise<Plan> | null>(null);
  const [personaProject, setPersonaProject] = useState<Project>();
  const [hookSave, setHookSave] = useState<"saving" | "failed" | "saved">("saved");
  const [creatingHooks, setCreatingHooks] = useState<boolean | null>(null);
  const [saved, setSaved] = useState<Avatar | null>(null);
  const take = useCallback(
    (v: {
      plan: Plan;
      assets: PlanAsset[];
      project: {
        id: string;
        name: string;
      } | null;
      avatar?: Avatar | null;
    }) => {
      setPlan(v.plan);
      setAssets(new Map(v.assets.map((a) => [a.id, a])));
      setProject(v.project);
      setSaved(v.avatar ?? null);
    },
    [],
  );
  const load = useCallback(
    () =>
      api.plan(id).then((v) => {
        if (!timer.current && !saving.current) take(v);
      }),
    [id, take],
  );
  useEffect(() => {
    load().catch((e) => toast(e.message));
  }, [load, toast]);
  const live =
    plan?.status === "generating" ||
    plan?.status === "assembling" ||
    [...assets.values()].some((a) => a.status !== "ready" && a.status !== "failed");
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => {
      load().catch(() => {});
    }, 10000);
    return () => clearInterval(t);
  }, [live, load]);
  const edit = (fn: (p: Plan) => Plan, fields: (p: Plan) => Record<string, unknown>) => {
    setPlan((cur) => {
      if (!cur) return cur;
      const next = fn(cur);
      Object.assign(pending.current, fields(next));
      return next;
    });
    setQuote(null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 700);
  };
  const flush = async () => {
    timer.current = null;
    const body = pending.current;
    pending.current = {};
    if (!Object.keys(body).length) return;
    const previous = saving.current;
    const request = (async () => {
      if (previous) await previous;
      return api.patchPlan(id, body);
    })();
    saving.current = request;
    try {
      const result = await request;
      if (!timer.current && saving.current === request) setPlan(result);
      if (body.hookDraft && !pending.current.hookDraft && saving.current === request) setHookSave("saved");
      return result;
    } catch (e) {
      Object.assign(pending.current, { ...body, ...pending.current });
      if (body.hookDraft) setHookSave("failed");
      toast((e as Error).message);
    } finally {
      if (saving.current === request) saving.current = null;
    }
  };
  const flushNow = async () => {
    if (timer.current) clearTimeout(timer.current);
    if (Object.keys(pending.current).length) return flush();
    return saving.current ?? plan;
  };
  const setData = (fn: (d: PlanData) => PlanData, fields: (d: PlanData) => Record<string, unknown>) =>
    edit(
      (p) => ({ ...p, data: fn(p.data) }),
      (p) => fields(p.data),
    );
  const setSettings = (ch: Partial<PlanSettings>) =>
    setData(
      (d) => changeSettings(d, ch),
      (d) => ({ settings: d.settings, segments: segBody(d.segments) }),
    );
  const setSegs = (fn: (s: Segment[]) => Segment[]) =>
    setData(
      (d) => ({ ...d, segments: fn(d.segments) }),
      (d) => ({ segments: segBody(d.segments) }),
    );
  const directory = usePersonas();
  if (!plan)
    return (
      <div className="pad">
        <span className="spin" />
      </div>
    );
  const d = plan.data;
  const limits = modelLimits(d.settings.model);
  const retryCost = quote?.segments.reduce((sum, s) => sum + (s.sound ? s.price : 0), 0) ?? 0;
  const maximum = (quote?.total ?? 0) + retryCost;
  const sent = d.segments.some((s) => s.status !== "draft");
  const canWrite = features.ai && !sent && !d.hooks && !d.from && !creatingHooks;
  const todo = d.segments.filter((s) => s.status === "draft" || s.status === "failed");
  const back = d.segments.filter((s) => s.status === "succeeded");
  const out = d.segments.filter(inFlight);
  const person = selectedPersona(directory.people, d.personaId, d.avatarId);
  const ownPrompt = person
    ? dressed(person.prompts.videoPrompt || "", d.outfit)
    : directory.people && saved && saved.id === d.avatarId
      ? saved.videoPrompt.trim()
      : "";
  const personPhotos = person
    ? d.outfit
      ? 1
      : person.photos.length
    : saved && saved.id === d.avatarId
      ? saved.photos.length
      : 1;
  const videoPrompt = equipped(ownPrompt, personRefs(personPhotos, d.accessories?.length ?? 0), d.accessories);
  const avatar = d.avatar ? assets.get(d.avatar) : null;
  const finished = plan.status === "done";
  const personaDraft = !sent && !!d.from && !!plan.project_id && !!d.segments.length;
  const canCreateHooks =
    features.ai && (finished || (!sent && !d.hooks && (personaDraft || (!d.from && !plan.project_id))));
  const inlineHooks = !!creatingHooks && canCreateHooks && !!d.segments.length;
  const bodyStart = inlineHooks ? d.hooks?.cuts.length || 1 : 0;
  const totalSec = d.segments.reduce((t, s) => t + s.dur, 0);
  const deleteClip = async (s: Segment, i: number) => {
    const cut = d.hooks?.cuts.find((c) => c.id === s.id);
    const impact = cut
      ? "Its project will keep the remaining scenes."
      : d.hooks
        ? "This removes its waiting scene from every linked variation."
        : plan.project_id
          ? "This removes the matching waiting scene from the linked project."
          : "The other clips will stay in order.";
    if (busy || !confirm(`Delete clip ${i + 1}? ${impact}`)) return;
    setBusy("delete");
    setQuote(null);
    try {
      const latest = await flushNow();
      if (!latest) throw Error("Save the plan before deleting a clip.");
      const result = await api.deleteClip(id, s.id, latest.rev);
      take(result);
      if (personaProject) setPersonaProject((await api.project(personaProject.id)).project);
      if (!result.plan.data.segments.length) setCreatingHooks(null);
      toast("Clip deleted.");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const split = () => {
    if (sent) return toast("Clips were already sent: change the parts one by one.");
    if (d.from)
      return toast(
        "This plan remakes a project with a new persona: its parts are tied to scenes. Change them one by one.",
      );
    setSegs(() => splitPlan(d.script, d.settings, d.style));
  };
  const pickStyle = (style?: VideoStyle) =>
    setData(
      (x) => ({ ...x, style, segments: applyStyle(style, x.segments) }),
      (x) => ({ style: x.style ?? null, segments: segBody(x.segments) }),
    );
  const getQuote = async (only?: string) => {
    if (!(await flushNow())) return;
    setQuote(null);
    setBusy("quote");
    try {
      setQuote(await api.quotePlan(id, only ? [only] : undefined));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const send = async () => {
    if (!quote || busy) return;
    setBusy("send");
    try {
      const v = await api.sendPlan(
        id,
        autoRetry ? maximum : quote.total,
        quote.segments.map((s) => s.id),
        autoRetry && retryCost > 0,
      );
      take(v);
      setQuote(null);
      const bad = v.plan.data.segments.filter(
        (s) => s.status === "failed" && quote.segments.some((q) => q.id === s.id),
      );
      if (bad.length || !v.project)
        return toast(
          bad.length
            ? `${bad.length} clip(s) not sent: see the red parts.`
            : `Sent to VidLab, but the project was not made${v.warning ? `: ${v.warning}` : ""}. It is made in a minute.`,
        );
      toast("Sent to VidLab. Layouts and previews will run when clips are ready.");
      if (d.hooks) go({ view: "projects", folder: d.hooks.folder });
      else go({ view: "project", id: v.project.id });
    } catch (e) {
      toast((e as Error).message);
      setQuote(null);
    } finally {
      setBusy("");
    }
  };
  const refresh = async () => {
    setBusy("refresh");
    try {
      take(await api.refreshPlan(id));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const assemble = async () => {
    setBusy("assemble");
    try {
      const v = await api.assemblePlan(id);
      take(v);
      if (v.plan.project_id) go({ view: "project", id: v.plan.project_id });
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const copyForPersona = async (pick: {
    personaId?: number;
    outfit?: Outfit | null;
    avatarId?: string;
    avatar?: string;
  }) => {
    setCopying(false);
    if (!(await flushNow())) return toast("Save the plan first.");
    try {
      const r = await api.personaFromPlan(id, pick);
      toast(`New persona: ${r.plan.name}. Check the prompt, get the price, then send.`);
      go({ view: "plan", id: r.plan.id });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async () => {
    try {
      await api.deletePlan(id);
      go({ view: "plans" });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div
      className="pad pl plan-page"
      aria-busy={busy === "delete"}
      ref={(node) => {
        if (node) node.inert = busy === "delete";
      }}
    >
      <div className="pl-head">
        <button className="iconbtn" aria-label="All plans" onClick={() => go({ view: "plans" })}>
          <Icon n="back" />
        </button>
        <input
          className="edname"
          aria-label="Plan name"
          value={plan.name}
          onChange={(e) => {
            const name = e.target.value;
            edit(
              (p) => ({ ...p, name }),
              (p) => ({ name: p.name }),
            );
          }}
        />
        <span className={"chip " + statusClass(plan.status)}>{STATUS_LABEL[plan.status]}</span>
        <div className="grow" />
        {features.ai && finished && d.hooks && (
          <button className="btn sm" onClick={() => openBatch(true)}>
            <Icon n="flow" />
            Create variations
          </button>
        )}
        {d.hooks && (
          <a className="btn sm" href={`#/f/${d.hooks.folder}`}>
            <Icon n="folder" />
            Open folder
          </a>
        )}
        {!d.retake && (!!plan.project_id || !!d.segments.length) && (
          <button
            className="btn sm"
            disabled={!!busy}
            title="Copy this plan for another persona: same script, prompt, settings and project edits. Nothing is paid until you send."
            onClick={() => setCopying(true)}
          >
            <Icon n="user" />
            New persona
          </button>
        )}
        {project && (
          <button className="btn sm primary" onClick={() => go({ view: "project", id: project.id })}>
            <Icon n="film" />
            Open project
          </button>
        )}
        {confirmDel ? (
          <span className="btnrow">
            <button className="btn sm danger" onClick={remove}>
              Delete plan
            </button>
            <button className="btn sm" onClick={() => setConfirmDel(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button
            className="iconbtn"
            aria-label="Delete plan"
            title="Delete plan (clips and project stay)"
            onClick={() => setConfirmDel(true)}
          >
            <Icon n="trash" />
          </button>
        )}
      </div>

      <nav className="pl-jump" aria-label="Plan sections">
        <button onClick={() => jump(setupRef.current)}>
          <Icon n="list" />
          Setup
        </button>
        <button onClick={() => jump(clipsRef.current)}>
          <Icon n="film" />
          Clips · {d.segments.length}
        </button>
      </nav>
      <div className="pl-grid">
        <section ref={setupRef} className="pl-col pl-setup" aria-label="Plan setup">
          <BrandPicker
            id={d.brandId}
            select={(brandId) => {
              if (brandId !== d.brandId)
                setData(
                  (x) => ({ ...x, brandId, intro: null }),
                  () => ({ brandId, intro: null }),
                );
            }}
          />
          <IntroPicker
            person={person}
            brandId={d.brandId}
            intro={d.intro}
            disabled={sent && !finished}
            change={(intro) =>
              setData(
                (x) => ({ ...x, intro }),
                () => ({ intro }),
              )
            }
          />
          <div className="psec">
            <h3>
              <Icon n="film" />
              Video style
              <span className="grow" />
            </h3>
            <div className="seg small wrap" role="group" aria-label="Video style">
              {[undefined, ...(Object.keys(VIDEO_STYLES) as VideoStyle[])].map((k) => (
                <button
                  key={k ?? "green"}
                  aria-pressed={d.style === k}
                  disabled={sent || !!d.hooks || !!d.from || inlineHooks}
                  onClick={() => pickStyle(k)}
                >
                  {k ? VIDEO_STYLES[k].name : "Green screen"}
                </button>
              ))}
            </div>
            <span className="muted">
              {d.style ? (
                <>
                  {VIDEO_STYLES[d.style].script}. {VIDEO_STYLES[d.style].picture}.
                </>
              ) : (
                "The person cut out over a photo in every clip."
              )}
            </span>
          </div>

          <div className="psec">
            <h3>
              <Icon n="list" />
              <label htmlFor="plan-script">Script</label>
              <span className="grow" />
              <span className="pl-count">{words(d.script)} words</span>
              {canWrite && (
                <button className="btn sm ai-script" aria-expanded={writing} onClick={() => showWriter(!writing)}>
                  <Icon n="sparkle" />
                  {writing ? "Hide AI" : "Write with AI"}
                </button>
              )}
            </h3>
            {canWrite && (
              <div hidden={!writing}>
                <ScriptWriter
                  data={d}
                  apply={(script, lines) => {
                    setData(
                      (x) => ({
                        ...x,
                        script,
                        segments: applyStyle(
                          x.style,
                          lines.map((t) => newSegment(t, x.settings)),
                        ),
                      }),
                      (x) => ({ script: x.script, segments: segBody(x.segments) }),
                    );
                    showWriter(false);
                  }}
                />
              </div>
            )}
            <textarea
              onBlur={(e) => {
                if (e.target.readOnly) return;
                const script = spokenNumbers(e.target.value);
                if (script !== e.target.value)
                  setData(
                    (x) => ({ ...x, script }),
                    () => ({ script }),
                  );
              }}
              readOnly={!!d.hooks || inlineHooks}
              id="plan-script"
              className="pl-script"
              placeholder={"Paste the script.\n\nA blank line starts a new clip. Long parts are split by sentence."}
              value={d.script}
              onChange={(e) => {
                const script = e.target.value;
                setData(
                  (x) => ({ ...x, script }),
                  (x) => ({ script: x.script }),
                );
              }}
            />
            {!sent && !d.hooks && !inlineHooks && (
              <div className="pl-directions">
                <span>
                  Use <code>{"{whispers}"}</code> for actions. Only spoken words count toward duration.
                </span>
              </div>
            )}
            <div className="btnrow">
              {!d.hooks && !inlineHooks && !sent && !d.from && (
                <button
                  className="btn sm primary"
                  disabled={!d.script.trim()}
                  onClick={() => {
                    split();
                    requestAnimationFrame(() => {
                      if (setupRef.current?.offsetLeft === clipsRef.current?.offsetLeft) jump(clipsRef.current);
                    });
                  }}
                >
                  <Icon n="list" />
                  {d.segments.length ? "Split again" : "Split into clips"}
                </button>
              )}
              <span className="muted">
                {d.settings.maxSec}s max · {d.settings.wps} words/s
              </span>
            </div>
            {d.from && (
              <div className="muted">
                Each clip is linked to a scene in the copy. Edit its text in Clips and check that the prompt fits the
                new avatar.
              </div>
            )}
          </div>

          <div className="psec">
            <h3>
              <Icon n="user" />
              Persona
            </h3>
            {directory.error && <div className="note bad">{directory.error}</div>}
            {person && (
              <PersonaCard
                person={person}
                value={d.outfit ?? null}
                locked={sent || !!busy}
                wear={(outfit) =>
                  setData(
                    (x) => ({ ...x, outfit }),
                    () => ({ outfit }),
                  )
                }
              />
            )}
            {d.personaId || person ? (
              <div className="btnrow">
                {!person && directory.people && <span>Persona unavailable</span>}
                <button className="btn sm" disabled={sent} onClick={() => setPicking(true)}>
                  Change
                </button>
              </div>
            ) : d.avatarId ? (
              <div className="pl-avatar">
                {saved?.photo[0] ? (
                  <img src={saved.photo[0].thumb || saved.photo[0].image || saved.photo[0].url} alt={saved.name} />
                ) : (
                  <span className="ph">
                    <Icon n="user" />
                  </span>
                )}
                <div className="grow">
                  <b>{saved ? saved.name : "Avatar was deleted"}</b>
                  {saved && (
                    <div className="muted">
                      {saved.photos.length} reference photo{saved.photos.length === 1 ? "" : "s"}
                    </div>
                  )}
                  {saved && saved.photo.length > 1 && (
                    <div className="pl-strip">
                      {saved.photo.slice(1).map((ph) => (
                        <img key={ph.id} src={ph.thumb || ph.image || ph.url} alt="" />
                      ))}
                    </div>
                  )}
                  {saved?.note && (
                    <div className="avnote" style={{ marginTop: 6 }}>
                      {saved.note}
                    </div>
                  )}
                  <div className="btnrow" style={{ marginTop: 6 }}>
                    <button className="btn sm" disabled={sent} onClick={() => setPicking(true)}>
                      <Icon n="user" />
                      Change
                    </button>
                    {saved && (
                      <a className="linkbtn" href={`#/avatar/${saved.id}`}>
                        Edit avatar
                      </a>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="pl-avatar">
                {avatar ? (
                  <img src={avatar.image || avatar.thumb || avatar.url} alt="Reference avatar" />
                ) : (
                  <span className="ph">
                    <Icon n="user" />
                  </span>
                )}
                <div className="grow">
                  <div className="muted">
                    {avatar ? `${avatar.name} (one photo)` : "Choose who appears in every clip."}
                  </div>
                  {avatar && avatar.status !== "ready" && <span className="chip warn">{avatar.status}</span>}
                  <div className="btnrow" style={{ marginTop: 6 }}>
                    <button className="btn sm" disabled={sent} onClick={() => setPicking(true)}>
                      <Icon n="user" />
                      {avatar ? "Change" : "Pick persona"}
                    </button>
                  </div>
                </div>
              </div>
            )}
            <AccessoryPicker
              value={d.accessories ?? []}
              locked={sent || !!busy}
              change={(accessories) =>
                setData(
                  (x) => ({ ...x, accessories }),
                  () => ({ accessories }),
                )
              }
            />
          </div>

          <div className="psec">
            <details className="pl-settings">
              <summary>
                <Icon n="mic" />
                Prompts
                <span className="grow" />
                <span className="pl-count">
                  {videoPrompt ? "Persona + plan" : d.prompt === DEFAULT_PROMPT ? "Default" : "Custom"}
                </span>
                <Icon n="chev" />
              </summary>
              <div className="pl-options">
                {videoPrompt && !person && saved && (
                  <>
                    <b>Look video prompt</b>
                    <div className="pl-persona-prompt">
                      <div className="muted">{saved.name} · Added first to every clip</div>
                      <pre>{videoPrompt}</pre>
                    </div>
                  </>
                )}
                <label htmlFor="plan-prompt">
                  <b>Plan prompt</b>
                </label>
                <textarea
                  id="plan-prompt"
                  className="pl-prompt"
                  value={d.prompt}
                  disabled={sent && !todo.length}
                  onChange={(e) => {
                    const prompt = e.target.value;
                    setData(
                      (x) => ({ ...x, prompt }),
                      (x) => ({ prompt: x.prompt }),
                    );
                  }}
                />
                <div className="muted">
                  {d.hooks ? "For hooks, the approved direction comes before this prompt. " : "Sent word for word. "}{" "}
                  <code>{"{script}"}</code> is where each clip's part goes.
                  {d.prompt !== DEFAULT_PROMPT && (
                    <>
                      {" "}
                      <button
                        className="linkbtn"
                        onClick={() =>
                          setData(
                            (x) => ({ ...x, prompt: DEFAULT_PROMPT }),
                            (x) => ({ prompt: x.prompt }),
                          )
                        }
                      >
                        Reset
                      </button>
                    </>
                  )}
                </div>
              </div>
            </details>
          </div>

          <div className="psec">
            <details className="pl-settings">
              <summary>
                <Icon n="cpu" />
                Video settings
                <span className="grow" />
                <span className="pl-count">
                  {d.settings.resolution} · {d.settings.aspect}
                </span>
                <Icon n="chev" />
              </summary>
              <div className="pl-options">
                <div className="prow">
                  <label>Model</label>
                  <div className="seg small wrap">
                    {MODELS.map((m) => (
                      <button key={m} aria-pressed={d.settings.model === m} onClick={() => setSettings({ model: m })}>
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="prow">
                  <label>Quality</label>
                  <div className="seg small">
                    {limits.resolutions.map((r) => (
                      <button
                        key={r}
                        aria-pressed={d.settings.resolution === r}
                        onClick={() => setSettings({ resolution: r })}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="prow">
                  <label>Shape</label>
                  <div className="seg small wrap">
                    {(["9:16", "1:1", "3:4", "16:9"] as const).map((r) => (
                      <button key={r} aria-pressed={d.settings.aspect === r} onClick={() => setSettings({ aspect: r })}>
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="prow">
                  <label>Sound</label>
                  {limits.soundSwitch ? (
                    <div className="seg small">
                      <button aria-pressed={d.settings.sound} onClick={() => setSettings({ sound: true })}>
                        On
                      </button>
                      <button aria-pressed={!d.settings.sound} onClick={() => setSettings({ sound: false })}>
                        Off
                      </button>
                    </div>
                  ) : (
                    <span className="muted">Always on with this model</span>
                  )}
                </div>
                <div className="prow">
                  <label>Max clip</label>
                  <input
                    className="num"
                    type="number"
                    min={4}
                    max={limits.max}
                    value={d.settings.maxSec}
                    onChange={(e) =>
                      setSettings({ maxSec: Math.max(4, Math.min(limits.max, Number(e.target.value) || 15)) })
                    }
                  />
                  <span className="muted">s</span>
                  <label style={{ minWidth: 0, marginLeft: 10 }}>Speed</label>
                  <input
                    className="num"
                    type="number"
                    step={0.1}
                    min={1}
                    max={5}
                    value={d.settings.wps}
                    onChange={(e) => setSettings({ wps: Math.max(1, Math.min(5, Number(e.target.value) || 3.5)) })}
                  />
                  <span className="muted">words/s</span>
                </div>
              </div>
            </details>
          </div>
        </section>

        <section ref={clipsRef} className="pl-col pl-clips" aria-label="Clips">
          <div className="psec">
            <h3>
              <Icon n="film" />
              Clips<span className="pl-total">{d.segments.length}</span>
              <span className="grow" />
              {!!d.segments.length && (
                <span className="pl-count">
                  <Icon n="clock" />
                  {fmtDur(totalSec)} {d.hooks ? "across clips" : "total"}
                </span>
              )}
            </h3>
            {sent && (
              <div className="pl-progress">
                <progress max={d.segments.length} value={back.length} aria-label="Clips returned" />
                <span>
                  {back.length} of {d.segments.length} back
                </span>
              </div>
            )}
            {!!d.hookAlts?.length && (
              <details
                open
                className="pl-alts"
                style={{
                  margin: "8px 0 12px",
                  padding: "8px 10px",
                  border: "1px dashed var(--line, #ccc)",
                  borderRadius: 8,
                }}
              >
                <summary>
                  <b>Draft hook alternatives</b>{" "}
                  <span className="pl-count">{d.hookAlts.length} saved · text only, not clips</span>
                </summary>
                <div className="muted" style={{ margin: "4px 0 6px" }}>
                  Other openings for clip 1. They are not quoted, sent or rendered. Clip 1 below is unchanged.
                </div>
                <ol style={{ margin: 0, paddingLeft: 18 }}>
                  {d.hookAlts.map((a) => (
                    <li key={a.id} style={{ marginBottom: 6 }}>
                      <b>{a.name}</b>
                      <div style={{ whiteSpace: "pre-wrap", userSelect: "text" }}>{a.text}</div>
                      {a.note && <div className="muted">{a.note}</div>}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {canCreateHooks && (!!d.segments.length || !!d.script.trim()) && (
              <div className="pl-hook-toggle">
                <div className="grow">
                  <span>
                    {finished
                      ? "Reuse the body with new openings"
                      : personaDraft
                        ? "Share the new avatar across hooks"
                        : "Try alternate openings for clip 1"}
                  </span>
                </div>
                {d.hookDraft &&
                  (hookSave === "failed" ? (
                    <button
                      className="btn sm danger"
                      onClick={() => {
                        setHookSave("saving");
                        void flushNow();
                      }}
                    >
                      Hooks unsaved · Retry
                    </button>
                  ) : (
                    <small role="status">{hookSave === "saving" ? "Saving hooks…" : "Hooks saved"}</small>
                  ))}
                <button
                  className="btn sm"
                  aria-expanded={inlineHooks}
                  disabled={!!busy}
                  onClick={async () => {
                    if (personaDraft && !personaProject) {
                      setBusy("hooks");
                      try {
                        setPersonaProject((await api.project(plan.project_id!)).project);
                      } catch (e) {
                        toast((e as Error).message);
                        return;
                      } finally {
                        setBusy("");
                      }
                    }
                    if (!d.segments.length) split();
                    setQuote(null);
                    setCreatingHooks(!inlineHooks);
                  }}
                >
                  <Icon n="sparkle" />
                  {inlineHooks
                    ? "Hide hooks"
                    : d.hookDraft
                      ? `Show hooks (${d.hookDraft.items.length})`
                      : creatingHooks === false
                        ? "Show hooks"
                        : "Create hooks"}
                </button>
              </div>
            )}
            {canCreateHooks && creatingHooks !== null && !!d.segments.length && (
              <div hidden={!inlineHooks}>
                <Creator
                  key={d.segments[0].text}
                  source={plan}
                  inline={{
                    planId: id,
                    finished,
                    personaProject,
                    draft: (hookDraft, immediate) => {
                      setHookSave("saving");
                      pending.current.hookDraft = hookDraft;
                      setPlan((cur) => cur && { ...cur, data: { ...cur.data, hookDraft } });
                      if (timer.current) clearTimeout(timer.current);
                      if (immediate) void flush();
                      else timer.current = window.setTimeout(flush, 500);
                    },
                    save: async () => {
                      const current = await flushNow();
                      if (!current) throw Error("Save the plan before accepting hooks.");
                      return current.rev;
                    },
                  }}
                />
              </div>
            )}
            {inlineHooks && (
              <h3>
                Shared body <span className="grow" />
                <span className="pl-count">{finished ? "Reused from project" : "Generated once"}</span>
              </h3>
            )}
            {!d.segments.length && (
              <div className="pl-empty">
                <div className="pl-storyboard" aria-hidden="true">
                  <i />
                  <i>
                    <Icon n="film" />
                  </i>
                  <i />
                </div>
                <b>Your clips will appear here</b>
                <span>Split the script into clips or add one by hand.</span>
              </div>
            )}
            {d.hooks && !inlineHooks && (
              <h3 className="pl-group">
                Hooks{" "}
                <span className="pl-count">
                  {d.hooks.cuts.length} variations{d.hooks.source && " · body reused"}
                </span>
              </h3>
            )}
            <ol className="pl-segs">
              {d.segments.map((s, i) =>
                i < bodyStart ? null : (
                  <SegCard
                    person={person}
                    background={s.background ? assets.get(s.background) : undefined}
                    startBody={!inlineHooks && i === d.hooks?.cuts.length}
                    first={i === bodyStart}
                    locked={!!d.hooks || !!d.from || (inlineHooks && finished)}
                    cut={d.hooks?.cuts.find((c) => c.id === s.id)}
                    retry={s.status === "failed" && !busy ? () => getQuote(s.id) : undefined}
                    key={s.id}
                    settings={d.settings}
                    s={s}
                    onModel={
                      busy
                        ? undefined
                        : (model) =>
                            setSegs((list) =>
                              list.map((x) =>
                                x.id === s.id
                                  ? { ...x, model, dur: clampDur(x.dur, clipSettings(d.settings, { model })) }
                                  : x,
                              ),
                            )
                    }
                    n={i + 1}
                    prompt={segmentPrompt(d, s.status === "failed" ? { ...s, correction: undefined } : s, videoPrompt)}
                    asset={s.asset ? assets.get(s.asset) : undefined}
                    onText={(text) =>
                      setSegs((l) =>
                        l.map((x) =>
                          x.id === s.id
                            ? {
                                ...x,
                                text,
                                dur:
                                  x.status === "draft" && x.dur === autoDur(x.text, clipSettings(d.settings, x))
                                    ? autoDur(text, clipSettings(d.settings, x))
                                    : x.dur,
                              }
                            : x,
                        ),
                      )
                    }
                    onLayout={
                      d.hooks || d.from || plan.project_id
                        ? undefined
                        : (layout) => setSegs((l) => l.map((x) => (x.id === s.id ? { ...x, layout } : x)))
                    }
                    onDur={(dur) => setSegs((l) => l.map((x) => (x.id === s.id ? { ...x, dur } : x)))}
                    onRemove={busy ? undefined : () => deleteClip(s, i)}
                    onMove={(to) =>
                      setSegs((l) => {
                        const c = [...l];
                        const [x] = c.splice(i, 1);
                        c.splice(to, 0, x);
                        return c;
                      })
                    }
                    last={i === d.segments.length - 1}
                  />
                ),
              )}
            </ol>
            {!d.hooks && !d.from && !(inlineHooks && finished) && (
              <div className="btnrow">
                <button
                  className="btn sm"
                  onClick={() =>
                    setSegs((l) => [...l, { ...newSegment("", d.settings), layout: addedLayout(d.style) }])
                  }
                >
                  <Icon n="plus" />
                  Add clip
                </button>
              </div>
            )}
          </div>

          {!inlineHooks && (
            <div className="pl-bar">
              {out.length > 0 && (
                <div className="pl-line">
                  <span className="spin" />
                  <span className="grow">
                    {back.length} of {d.segments.length} back · {out.length} generating.
                  </span>
                  <button className="btn sm" disabled={busy === "refresh"} onClick={refresh}>
                    <Icon n="refresh" />
                    Check now
                  </button>
                </div>
              )}
              {plan.status === "assembling" && !d.previews && !out.length && (
                <div className="pl-line">
                  <span className="spin" />
                  <span className="grow">Preparing clips and checking speech…</span>
                </div>
              )}
              {d.previews?.map((preview, i) => (
                <div className="pl-line" key={preview.project}>
                  {!preview.ready && !preview.error && <span className="spin" />}
                  <a className="linkbtn" href={`#/p/${preview.project}`}>
                    {d.hooks ? "Hook " + (i + 1) : "Project"}
                  </a>
                  <span className={preview.error ? "pl-bad" : "grow muted"}>
                    {preview.error ||
                      (preview.ready
                        ? "Preview ready"
                        : preview.job
                          ? "Rendering preview…"
                          : preview.lease
                            ? "Varying and checking layout…"
                            : "Waiting for layout")}
                  </span>
                  {preview.ready && (
                    <a className="btn sm" href={`/api/jobs/${preview.job}/download`}>
                      Download preview
                    </a>
                  )}
                </div>
              ))}
              {!d.previews && todo.length > 0 && (
                <div className="muted">
                  Speech warnings don’t block previews. Each video gets its own layout, red-zone check and preview.
                  Scene order stays fixed.
                </div>
              )}
              {todo.length > 0 &&
                (quote ? (
                  <div className="pl-line">
                    <span className="grow pl-quote">
                      {retryCost > 0 && (
                        <label>
                          <input type="checkbox" checked={autoRetry} onChange={(e) => allowRetry(e.target.checked)} />{" "}
                          Retry mismatches once · {usd(maximum)} maximum
                        </label>
                      )}
                      <b>{usd(quote.total)}</b> for {quote.segments.length} clip{quote.segments.length === 1 ? "" : "s"}
                      {quote.available != null && <> · balance {usd(quote.available)}</>}
                      {quote.estimated_seconds ? <> · about {Math.round(quote.estimated_seconds / 60)} min</> : null}
                      {quote.enough === false && <b className="pl-bad"> · not enough credit</b>}
                    </span>
                    <button className="btn sm" onClick={() => setQuote(null)}>
                      Cancel
                    </button>
                    <button className="btn primary" disabled={!!busy || quote.enough === false} onClick={send}>
                      {busy === "send" ? <span className="spin" /> : <Icon n="send" />}Send {quote.segments.length} ·{" "}
                      {autoRetry && retryCost > 0 ? "up to " + usd(maximum) : usd(quote.total)}
                    </button>
                  </div>
                ) : (
                  <div className="pl-line">
                    <span className="grow muted">
                      {todo.some((s) => !s.text.trim())
                        ? "Add text to empty clips."
                        : `${todo.length} clip${todo.length === 1 ? "" : "s"} to generate`}
                    </span>
                    {!d.personaId && !d.avatar && !d.avatarId ? (
                      <button className="btn primary" onClick={() => setPicking(true)}>
                        <Icon n="user" />
                        Pick persona
                      </button>
                    ) : (
                      <button
                        className="btn primary"
                        disabled={
                          !!busy || (!d.personaId && !d.avatar && !d.avatarId) || todo.some((s) => !s.text.trim())
                        }
                        onClick={() => getQuote()}
                      >
                        {busy === "quote" ? <span className="spin" /> : <Icon n="sparkle" />}Get price
                      </button>
                    )}
                  </div>
                ))}
              {!d.hooks && back.length > 0 && (
                <div className="pl-line">
                  <span className="grow muted">
                    {project ? (
                      <>
                        <b>
                          {back.filter((s) => s.filled).length} of {d.segments.length}
                        </b>{" "}
                        clips processed
                      </>
                    ) : (
                      "Make the project now with the clips that are back?"
                    )}
                  </span>
                  <button
                    className="btn sm"
                    disabled={busy === "assemble"}
                    onClick={assemble}
                    title="Restore deleted scenes and place all prepared clips, including flagged takes"
                  >
                    <Icon n="film" />
                    {project ? "Restore scenes" : "Assemble now"}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {batch && d.hooks && (
        <BatchVariations
          folder={d.hooks.folder}
          projects={d.hooks.cuts.map((c) => ({ id: c.project, name: c.name }))}
          close={(changed) => {
            openBatch(false);
            if (changed) go({ view: "projects", folder: d.hooks!.folder });
          }}
        />
      )}
      {copying && (
        <AvatarPicker
          onClose={() => setCopying(false)}
          onPickPersona={(p, outfit) => copyForPersona({ personaId: p.id, outfit })}
          onPickSaved={(a) => copyForPersona({ avatarId: a.id })}
          onPick={(a) => copyForPersona({ avatar: a.id })}
        />
      )}
      {picking && (
        <AvatarPicker
          onClose={() => setPicking(false)}
          onPickPersona={(p, outfit) => {
            setPicking(false);
            setSaved(null);
            setData(
              (x) => ({ ...x, intro: null, outfit, personaId: p.id, avatarId: null, avatar: null }),
              () => ({ intro: null, outfit, personaId: p.id, avatarId: null, avatar: null }),
            );
          }}
          onPickSaved={(a) => {
            setPicking(false);
            setSaved(a);
            setData(
              (x) => ({ ...x, intro: null, outfit: null, personaId: null, avatar: null, avatarId: a.id }),
              (x) => ({ intro: null, outfit: null, personaId: null, avatar: null, avatarId: x.avatarId }),
            );
          }}
          onPick={(a) => {
            setPicking(false);
            setAssets((m) => new Map(m).set(a.id, a));
            setData(
              (x) => ({ ...x, intro: null, outfit: null, personaId: null, avatar: a.id, avatarId: null }),
              (x) => ({ intro: null, outfit: null, personaId: null, avatar: x.avatar, avatarId: null }),
            );
          }}
        />
      )}
    </div>
  );
}
const segBody = (l: Segment[]) =>
  l.map((s) => ({
    id: s.id,
    text: s.text,
    dur: s.dur,
    model: s.model ?? null,
    background: s.background,
    layout: s.layout ?? null,
  }));
function SegCard({
  person,
  onLayout,
  background,
  startBody,
  first,
  locked,
  cut,
  retry,
  settings,
  onModel,
  s,
  n,
  prompt,
  asset,
  onText,
  onDur,
  onRemove,
  onMove,
  last,
}: {
  person?: Persona;
  onLayout?: (layout?: Layout) => void;
  background?: PlanAsset;
  startBody: boolean;
  first: boolean;
  locked: boolean;
  cut?: {
    project: string;
    name: string;
  };
  retry?: () => void;
  settings: PlanSettings;
  onModel?: (model?: ClipModel) => void;
  s: Segment;
  n: number;
  prompt: string;
  asset?: PlanAsset;
  last: boolean;
  onText: (t: string) => void;
  onDur: (d: number) => void;
  onRemove?: () => void;
  onMove: (to: number) => void;
}) {
  const effective = clipSettings(settings, s);
  const limits = modelLimits(effective.model);
  const editable = s.status === "draft" || s.status === "failed";
  const chip = needsTranscriptReview(s) ? (
    <span className="chip warn">review transcript</span>
  ) : s.status === "succeeded" ? (
    asset && asset.status !== "ready" ? (
      <span className="chip warn">{asset.status === "failed" ? "cut-out failed" : "cutting out"}</span>
    ) : (
      <span className="chip pass">back</span>
    )
  ) : s.status === "failed" ? (
    <span className="chip fail">failed</span>
  ) : s.status === "draft" ? null : (
    <span className="chip warn">{s.status === "running" ? "making" : "queued"}</span>
  );
  return (
    <>
      {startBody && (
        <li className="pl-group">
          Shared body <span className="pl-count">Used in every variation</span>
        </li>
      )}
      <li className={"pl-seg" + (s.status === "failed" ? " bad" : "")}>
        <div className="pl-segtop">
          {cut ? (
            <a className="linkbtn pl-cut" href={`#/p/${cut.project}`}>
              {cut.name} ↗
            </a>
          ) : (
            <span className="pl-n">Clip {String(n).padStart(2, "0")}</span>
          )}
          {chip}
          <span className="pl-count">{words(s.text)} words</span>
          {s.text.trim() && pace(s) > FAST && (
            <span
              className="chip warn"
              title="Faster than about 4 words a second sounds rushed: make the clip longer or split it"
            >
              fast · {pace(s).toFixed(1)} w/s
            </span>
          )}
          <span className="grow" />
          {editable ? (
            <label className="pl-dur">
              <input
                aria-label={`Clip ${n} seconds`}
                className="num"
                type="number"
                min={limits.min}
                max={limits.max}
                value={s.dur}
                onChange={(e) =>
                  onDur(Math.max(limits.min, Math.min(limits.max, Math.round(Number(e.target.value) || limits.min))))
                }
              />
              s
            </label>
          ) : (
            <span className="pl-count">{s.dur} s</span>
          )}
          {s.price != null && s.status !== "draft" && <span className="pl-count">{usd(s.price)}</span>}
          {editable && !locked && (
            <>
              <button className="iconbtn" aria-label="Move up" disabled={first} onClick={() => onMove(n - 2)}>
                <Icon n="up" />
              </button>
              <button className="iconbtn" aria-label="Move down" disabled={last} onClick={() => onMove(n)}>
                <Icon n="chev" />
              </button>
            </>
          )}
          {editable && (
            <button
              className="iconbtn pl-delete-clip"
              title="Delete clip"
              aria-label={`Delete clip ${n}`}
              disabled={!onRemove}
              onClick={onRemove}
            >
              <Icon n="trash" />
            </button>
          )}
        </div>
        <div className="pl-segbody">
          {(asset || background) && (
            <div className="pl-media">
              {asset && (
                <video
                  className="pl-vid"
                  src={asset.url}
                  poster={asset.thumb || undefined}
                  controls
                  preload="none"
                  playsInline
                />
              )}
              {background && (
                <a href={background.url} title={background.name} target="_blank" rel="noreferrer">
                  <img src={background.thumb || background.url} alt={background.name} />
                  <span>Background</span>
                </a>
              )}
            </div>
          )}
          <div className="grow">
            {editable ? (
              <textarea
                aria-label={`Clip ${n} script`}
                value={s.text}
                onBlur={(e) => {
                  const line = spokenNumbers(e.target.value);
                  if (line !== e.target.value) onText(line);
                }}
                placeholder="What’s said in this clip?"
                onChange={(e) => onText(e.target.value)}
              />
            ) : (
              <p className="pl-text">{s.text}</p>
            )}
            {s.review && !needsTranscriptReview(s) && <div className="muted">{s.review}</div>}
            {s.speechWarning && <div className="muted">{s.speechWarning}</div>}
            {s.fits && s.fits.n < 3 && background && (
              <div className="muted">
                {s.fits.n
                  ? `Only ${s.fits.n} brand photo${s.fits.n === 1 ? " shows" : "s show"}`
                  : "No brand photo shows"}{" "}
                “{s.fits.topic}”. {s.fits.n ? "Add more to avoid repeats." : "A general photo was used."}
              </div>
            )}
            {s.error && <div className="pl-bad">{s.error}</div>}
            {retry && (
              <button className="btn sm" onClick={retry}>
                Get retry price
              </button>
            )}
          </div>
        </div>
        <div className="pl-clip-tools">
          {editable ? (
            <label className="pl-look">
              Model
              <select
                aria-label={`Clip ${n} video model`}
                disabled={!onModel}
                value={s.model ?? ""}
                onChange={(e) => onModel?.(isClipModel(e.target.value) ? e.target.value : undefined)}
              >
                <option value="">Plan · {settings.model}</option>
                {MODELS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="muted">{effective.model}</span>
          )}
          {(s.model || !editable) && (
            <span className="muted">
              {effective.resolution} · Sound {effective.sound ? "on" : "off"}
            </span>
          )}
          {editable && onLayout ? (
            <label className="pl-look">
              Look{" "}
              <select
                aria-label={`Clip ${n} look`}
                value={s.layout ?? "green"}
                onChange={(e) => onLayout(isLayout(e.target.value) ? e.target.value : undefined)}
              >
                {(["green", ...LAYOUTS] as const).map((k) => (
                  <option key={k} value={k}>
                    {LAYOUT_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            s.layout && <span className="muted">{LAYOUT_LABEL[s.layout]}</span>
          )}
          <details className="pl-exact">
            <summary>Exact prompt</summary>
            <pre>{prompt}</pre>
          </details>
        </div>
      </li>
    </>
  );
}
export function AvatarPicker({
  onPick,
  onPickSaved,
  onPickPersona,
  onClose,
}: {
  onPickPersona: (p: Persona, outfit: Outfit | null) => void;
  onPick: (a: PlanAsset) => void;
  onPickSaved: (a: Avatar) => void;
  onClose: () => void;
}) {
  const lib = useAssets();
  const [query, search] = useState("");
  const directory = usePersonas();
  const [avs, setAvs] = useState<Avatar[] | null>(null);
  const [one, setOne] = useState(false);
  useEffect(() => {
    api
      .avatars()
      .then(setAvs)
      .catch(() => setAvs([]));
  }, []);
  const visible = unlinkedLooks(directory.people, avs)?.filter((a) => matches(query, a.name, a.note, a.videoPrompt));
  const list = (lib.assets || []).filter(
    (a) =>
      matches(query, a.name, a.meta.brandDescription) &&
      (a.kind === "image" || (a.kind === "unknown" && a.type.startsWith("image/") && a.status !== "failed")),
  );
  const pick = (a: NonNullable<typeof lib.assets>[number]) =>
    onPick({
      id: a.id,
      kind: a.kind,
      name: a.name,
      status: a.status,
      error: a.error,
      duration: null,
      url: a.url,
      thumb: a.thumb,
      image: a.image,
    });
  return (
    <>
      <div className="scrim on" onClick={onClose} />
      <div className="dialog" role="dialog" aria-label="Choose a persona">
        <div className="dhead">
          <h2>Choose a persona</h2>
          <button className="iconbtn" aria-label="Close" onClick={onClose}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody">
          <input
            type="search"
            className="browse-search"
            aria-label="Search avatar options"
            placeholder={one ? "Search photos" : "Search personas"}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {!one ? (
            <>
              <PersonaList directory={directory} query={query} pick={onPickPersona} />
              {!!visible?.length && (
                <>
                  <b>Unlinked looks</b>
                  <div className="pl-avlist">
                    {visible.map((a) => (
                      <button
                        key={a.id}
                        className="pl-avrow"
                        disabled={!a.photos.length}
                        title={a.photos.length ? "" : "This look has no photos yet"}
                        onClick={() => onPickSaved(a)}
                      >
                        {a.photo[0] ? (
                          <img src={a.photo[0].thumb || a.photo[0].image || a.photo[0].url} alt="" />
                        ) : (
                          <span className="ph">
                            <Icon n="user" />
                          </span>
                        )}
                        <span className="grow">
                          <b>{a.name}</b>
                          <br />
                          <span className="muted">
                            {a.photos.length} photo{a.photos.length === 1 ? "" : "s"}
                            {a.note ? ` · ${a.note.slice(0, 80)}` : ""}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="btnrow" style={{ marginTop: 10 }}>
                <button
                  className="linkbtn"
                  onClick={() => {
                    search("");
                    setOne(true);
                  }}
                >
                  Use one library photo instead
                </button>
              </div>
            </>
          ) : (
            <>
              <Uploader
                compact
                accept="image/jpeg,image/png,image/webp"
                onAdded={(a) => {
                  lib.load();
                  pick(a);
                }}
              />
              {lib.assets === null ? (
                <span className="spin" />
              ) : !list.length ? (
                <div className="muted">{query ? "No matching photos" : "Upload a photo to get started."}</div>
              ) : (
                <div className="agrid small">
                  {list.map((a) => (
                    <AssetTile key={a.id} a={a} onClick={() => pick(a)} />
                  ))}
                </div>
              )}
              <button
                className="linkbtn"
                onClick={() => {
                  search("");
                  setOne(false);
                }}
              >
                Back to personas
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
