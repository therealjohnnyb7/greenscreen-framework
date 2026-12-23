import { nextTreatments } from "../lib/videoTree";
import { useEffect, useRef, useState } from "react";
import { api, call, type Asset, type Job, type ProjectSummary } from "../lib/api";
import { FORMATS, type Spec } from "../lib/spec";
import { draw } from "../lib/preview";
import { type Direction } from "../lib/editDirection";
import { describeCut, looks, vary, type Cut } from "../lib/variations";
import { MUSIC_PREFIX, varyMotion, varySound, varySpeed, type Track } from "../lib/soundVariety";
import { fitType, inspectBackground, loadType } from "../lib/variationLayout";
import { reactionFrames } from "../lib/reactionFrames";
import { Icon } from "../icons";
import "../variations.css";
type Saved = {
  id: string;
  name: string;
  rev: number;
  treatment: number;
};
type Draft = {
  cut: Cut;
  treatment: number;
};
type Group = {
  cuts: Saved[];
  related: Saved[];
  rev: number;
};
type Source = {
  spec: Spec;
  rev: number;
  assets: Map<string, Asset>;
  saved: Saved[];
  related: Saved[];
};
const label = (n: number) => looks[n % looks.length];
const error = (e: unknown) => (e as Error).message;
function Brief({ value, change, disabled }: { value: string; change: (v: string) => void; disabled: boolean }) {
  return (
    <label className="var-brief">
      Creative direction · optional
      <textarea
        rows={2}
        maxLength={1000}
        value={value}
        disabled={disabled}
        onChange={(e) => change(e.target.value)}
        placeholder="Keep the opening calm. Punch in on surprising prices and reveal the product when it’s named."
      />
      <small>AI plans every scene using the transcript, overlays, backgrounds and available speaker frames.</small>
    </label>
  );
}
let library: Promise<Track[]> | null = null;
const musicTracks = () =>
  (library ??= api
    .assets("audio")
    .then((list) =>
      list
        .filter((a) => a.status === "ready" && a.name.startsWith(MUSIC_PREFIX) && Number(a.meta.duration) > 0)
        .map((a) => ({ id: a.id, duration: Number(a.meta.duration) })),
    )
    .catch(() => {
      library = null;
      return [];
    }));
async function direct(
  path: string,
  source: Pick<Source, "spec" | "assets" | "rev">,
  treatment: number,
  brief: string,
  prior: Draft[],
  samples: Awaited<ReturnType<typeof backgrounds>>,
  strips?: Awaited<ReturnType<typeof reactionFrames>>,
  batch: Draft[] = prior,
): Promise<Draft> {
  const avoid = prior
    .slice(-4)
    .reverse()
    .map(({ cut }) => describeCut(cut))
    .join("\n");
  const { direction } = await call<{
    direction: Direction;
  }>("POST", path + "/plan", {
    rev: source.rev,
    keepOrder: false,
    treatment,
    brief,
    avoid,
    batchBackgrounds: batch.flatMap(({ cut }) => cut.spec.scenes.flatMap((s) => (s.background ? [s.background] : []))),
    recentBackgrounds: [
      ...new Set(prior.flatMap(({ cut }) => cut.spec.scenes.flatMap((s) => (s.background ? [s.background] : [])))),
    ],
    strips: strips ?? (await reactionFrames(source.spec, source.assets)),
  });
  for (const id of new Set(Object.values(direction.backgrounds ?? {}))) {
    if (!source.assets.has(id)) source.assets.set(id, await api.asset(id));
    if (!samples.has(id)) samples.set(id, await inspectBackground(source.assets.get(id)!));
  }
  const cut = vary(
    varyMotion(
      varySpeed(
        source.spec,
        prior.map((p) => p.cut.spec),
      ),
      prior.map((p) => p.cut.spec),
    ),
    source.assets,
    treatment,
    direction,
    samples,
    prior.map((p) => p.cut),
  );
  const total = cut.durations.reduce((a, b) => a + b, 0);
  cut.spec = varySound(
    cut.spec,
    await musicTracks(),
    prior.map((p) => p.cut.spec),
    total,
    batch.map((p) => p.cut.spec),
  );
  fitType(cut, source.assets);
  return { cut, treatment };
}
function Frame({
  spec,
  cut,
  assets,
  index,
  t,
}: {
  spec: Spec;
  cut: Cut;
  assets: Map<string, Asset>;
  index: number;
  t: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [w, h] = FORMATS[spec.format];
  useEffect(() => {
    let active = true;
    const canvas = ref.current!;
    const paint = () => {
      if (!active) return;
      const line = cut.lines[index].find((c) => c.s <= t && c.e >= t);
      draw(
        canvas.getContext("2d")!,
        canvas.width / w,
        spec,
        spec.scenes.find((s) => s.id === cut.spec.scenes[index].id)!,
        assets,
        line?.text || null,
        paint,
        {
          t,
          redzone: true,
          anim: { t, seed: index, fromX: null },
        },
      );
    };
    paint();
    return () => {
      active = false;
    };
  }, [spec, cut, assets, index, t, w]);
  return <canvas ref={ref} width={480} height={Math.round((480 * h) / w)} />;
}
function Review({ source, drafts }: { source: Pick<Source, "spec" | "assets">; drafts: Draft[] }) {
  const [which, choose] = useState(0);
  const [index, scene] = useState(0);
  const [t, seek] = useState(0);
  const { cut } = drafts[Math.min(which, drafts.length - 1)];
  return (
    <div className="var-review">
      <div className="var-choices">
        {drafts.map(({ treatment }, i) => (
          <button key={i} className="btn sm" aria-pressed={i === which} onClick={() => choose(i)}>
            {i + 1} · {label(treatment)}
          </button>
        ))}
      </div>
      <div className="var-intent" aria-live="polite">
        <small>
          Ollama · {cut.direction.images} background images · {cut.direction.speakerImages ?? 0} clips with reaction
          frames
        </small>
        <b>{cut.direction.title}</b>
        <p>{cut.direction.intent}</p>
        <p>
          Scene order {cut.direction.order?.join(" → ")}. {cut.direction.orderReason}
        </p>
      </div>
      <div className="var-pair">
        {[source.spec, cut.spec].map((spec, i) => (
          <div key={i}>
            <b>{i ? "Variation" : "Original"}</b>
            <Frame {...{ spec, cut, assets: source.assets, index, t }} />
          </div>
        ))}
      </div>
      <div className="var-row">
        <select
          aria-label="Preview scene"
          value={index}
          onChange={(e) => {
            scene(+e.target.value);
            seek(0);
          }}
        >
          {cut.durations.map((_, i) => (
            <option key={i} value={i}>
              Scene {i + 1}
              {cut.direction.order?.[i] !== i + 1 ? " (was " + cut.direction.order?.[i] + ")" : ""}
              {cut.spec.scenes[i].rot ? " · " + cut.spec.scenes[i].rot + "°" : ""}
            </option>
          ))}
        </select>
        <input
          className="grow"
          type="range"
          min={0}
          step={0.01}
          max={cut.durations[index]}
          value={t}
          aria-label="Scene time"
          onChange={(e) => seek(+e.target.value)}
        />
        <span>{t.toFixed(1)}s</span>
      </div>
      <p>
        <b>Scene {index + 1} · Ollama’s suggestion</b> {cut.direction.scenes[index].reason}
      </p>
      <div className="var-choices">
        <button className="linkbtn" onClick={() => seek(0)}>
          Start
        </button>
        {cut.spec.scenes[index].keys.map((k) => (
          <button key={k.t} className="linkbtn" onClick={() => seek(k.t)}>
            Move at {k.t.toFixed(1)}s
          </button>
        ))}
      </div>
      <div className="muted">
        {cut.moves} moves · {cut.frames.toLocaleString()} speaker frames checked. Shading shows the red zone. This
        layout preview uses still images and editor fonts. Review the render for final placement.
      </div>
    </div>
  );
}
function Compare({ left, right }: { left: Job; right: Job }) {
  const other = useRef<HTMLVideoElement>(null);
  function sync(v: HTMLVideoElement) {
    const b = other.current!;
    if (Math.abs(b.currentTime - v.currentTime) > 0.09) b.currentTime = v.currentTime;
    b.playbackRate = v.playbackRate;
  }
  return (
    <div className="var-pair">
      <div>
        <b>Original · controls & audio</b>
        <video
          src={left.video!}
          controls
          playsInline
          onPlay={(e) => {
            sync(e.currentTarget);
            void other.current?.play();
          }}
          onPause={() => other.current?.pause()}
          onSeeked={(e) => sync(e.currentTarget)}
          onTimeUpdate={(e) => sync(e.currentTarget)}
        />
      </div>
      <div>
        <b>Variation</b>
        <video src={right.video!} ref={other} muted playsInline />
      </div>
    </div>
  );
}
function useRenderProgress(
  jobs: Record<string, Job>,
  update: React.Dispatch<React.SetStateAction<Record<string, Job>>>,
  fail: (message: string) => void,
) {
  useEffect(() => {
    const running = Object.values(jobs).filter((j) => ["queued", "running"].includes(j.status));
    if (!running.length) return;
    let live = true;
    const timer = setInterval(async () => {
      try {
        const next = await Promise.all(running.map((j) => api.job(j.id)));
        if (live) update((old) => ({ ...old, ...Object.fromEntries(next.map((j) => [j.project_id, j])) }));
      } catch (e) {
        if (live) fail(error(e));
      }
    }, 4000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [jobs]);
}
async function backgrounds(source: Pick<Source, "assets" | "spec">) {
  const samples = new Map();
  for (const asset of source.assets.values())
    if (source.spec.scenes.some((s) => s.background === asset.id))
      samples.set(asset.id, await inspectBackground(asset));
  return samples;
}
export function Variations({
  folder,
  projects,
  initial,
  close,
}: {
  folder: string;
  projects: ProjectSummary[];
  initial?: string;
  close: () => void;
}) {
  const [id, pick] = useState(initial || "");
  const [source, setSource] = useState<Source>();
  const [total, setTotal] = useState(4);
  const [style, setStyle] = useState(-1);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [busy, work] = useState("");
  const [problem, fail] = useState("");
  const [brief, setBrief] = useState("");
  const [quality, setQuality] = useState<"preview" | "final" | "off">("off");
  const [jobs, update] = useState<Record<string, Job>>({});
  const [compare, select] = useState("");
  const [reload, recheck] = useState(0);
  const path = "/api/folders/" + folder + "/variations/" + id;
  const saved = source ? [...source.saved, ...source.related] : [];
  const existing = 1 + saved.length;
  const missing = total - existing;
  const batchSize = Math.min(12, missing);
  useEffect(() => {
    let live = true;
    setSource(undefined);
    setDrafts([]);
    fail("");
    update({});
    select("");
    if (!id) {
      work("");
      return;
    }
    work("Loading source…");
    Promise.all([api.project(id), call<Group>("GET", path)])
      .then(([v, group]) => {
        if (!live) return;
        if (group.rev !== v.project.rev) throw Error("Source changed. Reload the folder.");
        if (Object.keys(v.plan?.waiting || {}).length)
          throw Error("This project is waiting for clips. Finish generation in Plans first.");
        setSource({
          spec: v.project.spec,
          rev: group.rev,
          assets: new Map(v.assets.map((a) => [a.id, a])),
          saved: group.cuts,
          related: group.related,
        });
        setTotal(Math.max(4, group.cuts.length + group.related.length + 2));
        const known: Record<string, Job> = {};
        for (const p of projects) if (p.last_render?.project_rev === p.rev) known[p.id] = p.last_render;
        update(known);
      })
      .catch((e) => {
        if (live) fail(error(e));
      })
      .finally(() => {
        if (live) work("");
      });
    return () => {
      live = false;
    };
  }, [id, path, projects, reload]);
  useRenderProgress(jobs, update, fail);
  async function review() {
    if (!source) return;
    work("Checking layouts…");
    fail("");
    select("");
    const next: Draft[] = [];
    try {
      await loadType();
      const samples = await backgrounds(source);
      const used = new Set(source.saved.map((s) => s.treatment));
      for (let n = 0; next.length < batchSize; n++) {
        if (used.has(n) || (style >= 0 && n % looks.length !== style)) continue;
        work("AI is planning cut " + (next.length + 1) + " of " + batchSize + "…");
        next.push(await direct(path, source, n, brief, [...drafts, ...next], samples));
      }
      setDrafts(next);
    } catch (e) {
      if (next.length) setDrafts(next);
      fail((next.length ? next.length + " cuts ready. " : "") + error(e));
    } finally {
      work("");
    }
  }
  async function render(project: string, rev: number, q: "preview" | "final") {
    const current = await api.project(project);
    if (current.project.rev !== rev) throw Error("Project edited. Reopen Variations for the latest revision.");
    const job =
      current.jobs.find(
        (j) =>
          j.project_rev === rev &&
          (j.quality === q || (q === "preview" && j.quality === "final")) &&
          ["done", "queued", "running"].includes(j.status),
      ) || (await api.render(project, q, rev));
    if (job.project_rev !== rev) throw Error("Project changed while queuing the render.");
    update((old) => ({ ...old, [project]: job }));
  }
  async function save() {
    if (!source) return;
    work("Creating editable cuts…");
    fail("");
    const made: Saved[] = [];
    try {
      for (const d of drafts) {
        const row = await call<Saved>("POST", path, {
          rev: source.rev,
          count: source.saved.length + made.length,
          treatment: d.treatment,
          label: d.cut.direction.title,
          spec: d.cut.spec,
        });
        made.push({ ...row, treatment: d.treatment });
      }
      const result = await call<Group>("GET", path);
      if (!made.every((m) => result.cuts.some((c) => c.id === m.id)))
        throw Error("Folder membership changed. Refresh the list.");
      setSource({ ...source, saved: result.cuts, related: result.related });
      setDrafts([]);
      if (quality !== "off") {
        work("Queuing renders…");
        for (const p of [{ id, rev: source.rev }, ...made]) await render(p.id, p.rev, quality);
      }
    } catch (e) {
      setDrafts([]);
      setSource({ ...source, saved: [...source.saved, ...made] });
      fail(error(e) + " Saved " + made.length + " cuts. Refresh before retrying.");
    } finally {
      work("");
    }
  }
  async function compareCut(row: Saved) {
    if (!source) return;
    work("Finding current renders…");
    fail("");
    try {
      await render(id, source.rev, "preview");
      await render(row.id, row.rev, "preview");
      select(row.id);
    } catch (e) {
      fail(error(e));
    } finally {
      work("");
    }
  }
  const status = (j?: Job) =>
    !j ? "" : j.status === "failed" ? j.error || "Render failed" : j.quality + " · " + j.status;
  return (
    <>
      <div className="scrim on" onClick={busy ? undefined : close} />
      <div className="dialog variations" role="dialog" aria-modal="true" aria-label="Variations">
        <div className="dhead">
          <Icon n="sparkle" />
          <h2>Variations</h2>
          <button className="iconbtn" aria-label="Close" disabled={!!busy} onClick={close}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody">
          <label>
            Source video
            <select disabled={!!busy} value={id} onChange={(e) => pick(e.target.value)}>
              <option value="">Choose one video in this folder</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.scenes} scenes
                </option>
              ))}
            </select>
          </label>
          {!source && !busy && !problem && (
            <p>Make editable cuts in this folder using the same footage. The source stays unchanged.</p>
          )}
          {problem && (
            <div role="alert">
              {problem}{" "}
              <button className="linkbtn" onClick={() => recheck(reload + 1)}>
                Refresh
              </button>
            </div>
          )}
          {source && (
            <>
              <div className="var-row">
                <label>
                  Total videos
                  <input
                    disabled={!!busy}
                    type="number"
                    min={existing + 1}
                    step={1}
                    value={total || ""}
                    onChange={(e) => {
                      setTotal(+e.target.value);
                      setDrafts([]);
                    }}
                  />
                </label>
                <label className="grow">
                  Treatment
                  <select
                    disabled={!!busy}
                    value={style}
                    onChange={(e) => {
                      setStyle(+e.target.value);
                      setDrafts([]);
                    }}
                  >
                    <option value={-1}>Mix treatments</option>
                    {looks.map((l, i) => (
                      <option key={l} value={i}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <Brief
                value={brief}
                disabled={!!busy}
                change={(v) => {
                  setBrief(v);
                  setDrafts([]);
                }}
              />
              <div className="muted">
                Includes the original and {existing - 1} active cuts, including {source.related.length} other videos
                with identical talking clips. Originals stay untouched. Each copy gets its own framing, camera shake,
                captions, speaker color adjustments, varied background zoom and color, a new matching brand background,
                its own speed, music, room sound, sound effects and transitions. The hook stays first and the ending
                last; middle scenes may swap when the script allows.
              </div>
              {saved.length > 0 && (
                <details open={!drafts.length}>
                  <summary>Saved variations · {saved.length}</summary>
                  {saved.map((p) => (
                    <div key={p.id} className="var-row var-saved">
                      <a className="grow" href={`#/p/${p.id}`}>
                        {p.name}
                      </a>
                      <small>{status(jobs[p.id])}</small>
                      <button className="btn sm" disabled={!!busy} onClick={() => compareCut(p)}>
                        Compare
                      </button>
                    </div>
                  ))}
                  {jobs[id] && <small>Original · {status(jobs[id])}</small>}
                  {compare && jobs[id]?.video && jobs[compare]?.video && (
                    <Compare key={compare} left={jobs[id]} right={jobs[compare]} />
                  )}
                  {compare && (!jobs[id]?.video || !jobs[compare]?.video) && (
                    <p>Comparison needs both renders. Keep this panel open to see job updates.</p>
                  )}
                </details>
              )}
              {!!drafts.length && <Review source={source} drafts={drafts} />}
            </>
          )}
        </div>
        <div className="dfoot">
          {busy ? (
            <span role="status">
              <span className="spin" /> {busy}
            </span>
          ) : drafts.length ? (
            <>
              <select
                aria-label="Render quality"
                value={quality}
                onChange={(e) => setQuality(e.target.value as typeof quality)}
              >
                <option value="preview">Render previews · source + cuts</option>
                <option value="final">Render finals · source + cuts</option>
                <option value="off">Save only</option>
              </select>
              <span className="grow" />
              <button className="btn sm" onClick={review}>
                Replan
              </button>
              <button className="btn primary" onClick={save}>
                Create {drafts.length} {drafts.length === 1 ? "variation" : "variations"}
              </button>
            </>
          ) : (
            <>
              <span className="grow muted">
                {source &&
                  (missing > 12
                    ? "Review up to 12 new cuts at a time."
                    : missing > 0
                      ? "Copies stay in this folder."
                      : "Total already reached.")}
              </span>
              <button
                className="btn primary"
                disabled={!source || missing <= 0 || !Number.isSafeInteger(total)}
                onClick={review}
              >
                Review {source && missing > 0 ? batchSize : ""} cuts
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
type Proposal = {
  source: Pick<Source, "spec" | "assets" | "rev">;
  draft: Draft;
};
export function VarySelected({
  folder,
  projects,
  close,
}: {
  folder: string;
  projects: ProjectSummary[];
  close: (applied: boolean) => void;
}) {
  const [style, choose] = useState(-1);
  const [brief, setBrief] = useState("");
  const [quality, setQuality] = useState<"preview" | "final" | "off">("off");
  const [busy, work] = useState("");
  const [proposals, setProposals] = useState<Record<string, Proposal>>({});
  const [selected, select] = useState("");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, number>>({});
  const [applied, finish] = useState(false);
  const [jobs, update] = useState<Record<string, Job>>({});
  const [problem, fail] = useState("");
  useRenderProgress(jobs, update, fail);
  const ready = projects.filter((p) => proposals[p.id]);
  const active = proposals[selected];
  async function review() {
    work("Checking selected videos…");
    fail("");
    setIssues({});
    setProposals({});
    const next: Record<string, Proposal> = {};
    const errors: Record<string, string> = {};
    try {
      await loadType();
      for (const [i, p] of projects.entries()) {
        work(`Ollama is planning video ${i + 1} of ${projects.length}…`);
        try {
          const { project, assets, plan } = await api.project(p.id);
          if (Object.keys(plan?.waiting || {}).length) throw Error("Waiting for generated clips.");
          const source = { spec: project.spec, rev: project.rev, assets: new Map(assets.map((a) => [a.id, a])) };
          const treatment = (style < 0 ? i : i * looks.length + style) + looks.length * (project.rev - 1);
          const path = "/api/folders/" + folder + "/variations/" + p.id;
          const previous = [...Object.values(proposals), ...Object.values(next)].map((p) => p.draft);
          next[p.id] = {
            source,
            draft: await direct(
              path,
              source,
              treatment,
              brief,
              previous,
              await backgrounds(source),
              undefined,
              Object.values(next).map((p) => p.draft),
            ),
          };
        } catch (e) {
          errors[p.id] = error(e);
        }
      }
      setProposals(next);
      setIssues(errors);
      select(Object.keys(next)[0] || "");
    } catch (e) {
      fail(error(e));
    } finally {
      work("");
    }
  }
  async function apply() {
    if (busy || applied || !ready.length) return;
    work("Saving…");
    try {
      for (const [i, p] of ready.entries()) {
        const { source, draft } = proposals[p.id];
        work(`Updating video ${i + 1} of ${ready.length}…`);
        let changed = false;
        try {
          const result = await call<{
            rev: number;
          }>("PUT", "/api/folders/" + folder + "/variations/" + p.id, {
            spec: draft.cut.spec,
            rev: source.rev,
          });
          changed = true;
          setSaved((old) => ({ ...old, [p.id]: result.rev }));
          if (quality !== "off") {
            const job = await api.render(p.id, quality, result.rev);
            update((old) => ({ ...old, [p.id]: job }));
          }
        } catch (e) {
          setIssues((old) => ({ ...old, [p.id]: (changed ? "Saved. Render unavailable. " : "") + error(e) }));
        }
      }
    } finally {
      finish(true);
      work("");
    }
  }
  return (
    <>
      <div className="scrim on" onClick={busy ? undefined : () => close(applied)} />
      <div className="dialog variations" role="dialog" aria-modal="true" aria-label="Vary in place">
        <div className="dhead">
          <Icon n="sparkle" />
          <h2>Vary in place · {projects.length} selected</h2>
          <button className="iconbtn" aria-label="Close" disabled={!!busy} onClick={() => close(applied)}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody">
          {!applied && (
            <>
              <p>
                Each selected video gets its own framing, caption placement, background grade, a different matching
                brand background, speed, music, room sound, sound effects and transitions. The script stays; middle
                scenes may swap. Applying edits replaces the current layouts without backups.
              </p>
              <label>
                Treatment
                <select
                  disabled={!!busy}
                  value={style}
                  onChange={(e) => {
                    choose(+e.target.value);
                    setProposals({});
                    setIssues({});
                  }}
                >
                  <option value={-1}>Mix treatments across videos</option>
                  {looks.map((name, i) => (
                    <option value={i} key={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <Brief
                value={brief}
                disabled={!!busy}
                change={(v) => {
                  setBrief(v);
                  setProposals({});
                  setIssues({});
                }}
              />
            </>
          )}
          {problem && <div role="alert">{problem}</div>}
          <div>
            {projects.map((p) => {
              const proposal = proposals[p.id],
                job = jobs[p.id];
              return (
                <div key={p.id} className="var-row var-saved">
                  {applied ? (
                    <a href={`#/p/${p.id}`} className="grow">
                      {p.name}
                    </a>
                  ) : (
                    <b className="grow">{p.name}</b>
                  )}
                  {proposal && !applied && (
                    <button className="btn sm" aria-pressed={selected === p.id} onClick={() => select(p.id)}>
                      {label(proposal.draft.treatment)}
                    </button>
                  )}
                  {saved[p.id] && <span className="chip pass">Saved · v{saved[p.id]}</span>}
                  {issues[p.id] && <span role="alert">{issues[p.id]}</span>}
                  {job &&
                    (job.video ? (
                      <a href={job.video} target="_blank" rel="noreferrer">
                        Watch render
                      </a>
                    ) : (
                      <small>{job.error || job.status}</small>
                    ))}
                </div>
              );
            })}
          </div>
          {active && !applied && <Review key={selected} source={active.source} drafts={[active.draft]} />}
        </div>
        <div className="dfoot">
          {busy ? (
            <span role="status">{busy}</span>
          ) : applied ? (
            <>
              <span className="grow">
                {Object.keys(saved).length} of {projects.length} updated
              </span>
              <button className="btn primary" onClick={() => close(true)}>
                Done
              </button>
            </>
          ) : ready.length ? (
            <>
              <select
                aria-label="Render quality"
                value={quality}
                onChange={(e) => setQuality(e.target.value as typeof quality)}
              >
                <option value="preview">Render previews</option>
                <option value="final">Render finals</option>
                <option value="off">Save only</option>
              </select>
              <span className="grow muted">
                {projects.length - ready.length ? projects.length - ready.length + " skipped · " : ""}No backups
              </span>
              <button className="btn sm" onClick={review}>
                Replan
              </button>
              <button className="btn primary" onClick={apply}>
                Apply to {ready.length} in place
              </button>
            </>
          ) : (
            <>
              <span className="grow muted">Review before saving</span>
              <button className="btn primary" onClick={review}>
                Preview edits
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
type BatchSource = {
  id: string;
  name: string;
};
type BatchReview = {
  project: BatchSource;
  source: Source;
  drafts: Draft[];
};
export function BatchVariations({
  folder,
  projects,
  close,
}: {
  folder: string;
  projects: BatchSource[];
  close: (changed: boolean) => void;
}) {
  const [count, setCount] = useState(3);
  const [previews, setPreviews] = useState(false);
  const [selected, setSelected] = useState(() => new Set(projects.map((p) => p.id)));
  const [brief, setBrief] = useState("");
  const [reviews, setReviews] = useState<BatchReview[]>([]);
  const [active, pick] = useState(0);
  const [busy, work] = useState("");
  const [problem, fail] = useState("");
  const [saved, setSaved] = useState<
    {
      id: string;
      name: string;
      parent: string;
      error?: string;
    }[]
  >([]);
  const [jobs, update] = useState<Record<string, Job>>({});
  useRenderProgress(jobs, update, fail);
  const sources = projects.filter((p) => selected.has(p.id));
  const total = sources.length * count;
  const path = (id: string) => "/api/folders/" + folder + "/variations/" + id;
  const current = reviews[active];
  const dismiss = () => {
    if (!busy) close(saved.length > 0);
  };
  async function review() {
    work("Checking videos…");
    fail("");
    pick(0);
    setReviews([]);
    const results: BatchReview[] = [];
    try {
      await loadType();
      for (const project of sources) {
        const [v, group] = await Promise.all([api.project(project.id), call<Group>("GET", path(project.id))]);
        if (v.project.rev !== group.rev) throw Error(project.name + " changed. Try again.");
        if (v.plan?.varying || Object.keys(v.plan?.waiting || {}).length)
          throw Error(project.name + " is still assembling.");
        const source: Source = {
          rev: group.rev,
          spec: v.project.spec,
          assets: new Map(v.assets.map((a) => [a.id, a])),
          saved: group.cuts,
          related: group.related,
        };
        const samples = await backgrounds(source);
        const strips = await reactionFrames(source.spec, source.assets);
        const drafts: Draft[] = [];
        for (const treatment of nextTreatments(group.cuts, count)) {
          work("Varying " + project.name + " · " + (results.length * count + drafts.length + 1) + " of " + total);
          drafts.push(
            await direct(path(project.id), source, treatment, brief, drafts, samples, strips, [
              ...results.flatMap((r) => r.drafts),
              ...drafts,
            ]),
          );
        }
        results.push({ project, source, drafts });
      }
      setReviews(results);
    } catch (e) {
      fail(error(e));
    } finally {
      work("");
    }
  }
  async function save() {
    work("Saving variations…");
    fail("");
    const made: typeof saved = [];
    try {
      for (const { project, source, drafts } of reviews) {
        for (const [i, d] of drafts.entries()) {
          work("Saving " + (made.length + 1) + " of " + total);
          const row = await call<Saved>("POST", path(project.id), {
            rev: source.rev,
            count: source.saved.length + i,
            treatment: d.treatment,
            label: d.cut.direction.title,
            spec: d.cut.spec,
          });
          const entry: (typeof saved)[number] = { id: row.id, name: row.name, parent: project.name };
          made.push(entry);
          if (!previews) continue;
          try {
            const job = await api.render(row.id, "preview", row.rev);
            update((old) => ({ ...old, [row.id]: job }));
          } catch (e) {
            entry.error = error(e);
          }
        }
      }
    } catch (e) {
      fail(error(e) + " Review the saved copies before starting another batch.");
    } finally {
      setSaved(made);
      work("");
    }
  }
  return (
    <>
      <div className="scrim on" onClick={dismiss} />
      <div className="dialog variations" role="dialog" aria-modal="true" aria-label="Create variations">
        <div className="dhead">
          <Icon n="flow" />
          <h2>Create variations</h2>
          <button className="iconbtn" aria-label="Close" disabled={!!busy} onClick={dismiss}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody">
          {problem && <div role="alert">{problem}</div>}
          {saved.length ? (
            <>
              <b>{saved.length} new videos saved</b>
              {saved.map((p) => (
                <div key={p.id} className="var-row var-saved">
                  <div className="grow">
                    <small>From {p.parent}</small>
                    <br />
                    <a href={`#/p/${p.id}`}>{p.name}</a>
                  </div>
                  <small>{p.error || jobs[p.id]?.error || jobs[p.id]?.status || "Saved"}</small>
                </div>
              ))}
            </>
          ) : current ? (
            <>
              <label>
                Review variations for
                <select disabled={!!busy} value={active} onChange={(e) => pick(+e.target.value)}>
                  {reviews.map((r, i) => (
                    <option key={r.project.id} value={i}>
                      {r.project.name} · {r.drafts.length} new
                    </option>
                  ))}
                </select>
              </label>
              <Review key={current.project.id} source={current.source} drafts={current.drafts} />
            </>
          ) : (
            <>
              <div className="var-row">
                <label>
                  New variations per video
                  <input
                    type="number"
                    min={1}
                    max={12}
                    step={1}
                    disabled={!!busy}
                    value={count || ""}
                    onChange={(e) => setCount(+e.target.value)}
                  />
                </label>
                <div className="grow">
                  <b>
                    {sources.length} × {count || 0} = {total} new videos
                  </b>
                  <div className="muted">{sources.length + total} including selected originals</div>
                </div>
              </div>
              {projects.map((p) => (
                <label key={p.id} className="var-row var-saved">
                  <input
                    type="checkbox"
                    checked={selected.has(p.id)}
                    disabled={!!busy}
                    onChange={() =>
                      setSelected((old) => {
                        const next = new Set(old);
                        if (next.has(p.id)) next.delete(p.id);
                        else next.add(p.id);
                        return next;
                      })
                    }
                  />
                  <span className="grow">{p.name}</span>
                  <small>{selected.has(p.id) ? "+" + count : "Skipped"}</small>
                </label>
              ))}
              <Brief value={brief} change={setBrief} disabled={!!busy} />
              <p>
                Vary gives each copy its own framing, captions, background treatment, brand backgrounds, speed, music,
                room sound, sound effects and transitions. Originals stay unchanged. Camera motion stays Still and the
                speaker is mirrored in alternate copies.
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={previews}
                  disabled={!!busy}
                  onChange={(e) => setPreviews(e.target.checked)}
                />
                Render previews after saving
              </label>
            </>
          )}
        </div>
        <div className="dfoot">
          {busy ? (
            <span role="status">
              <span className="spin" /> {busy}
            </span>
          ) : saved.length ? (
            <button className="btn primary" onClick={dismiss}>
              Done
            </button>
          ) : current ? (
            <>
              <button className="btn" onClick={() => setReviews([])}>
                Back
              </button>
              <button className="btn primary" onClick={save}>
                Create {total} new videos
              </button>
            </>
          ) : (
            <button
              className="btn primary"
              disabled={!sources.length || count < 1 || count > 12 || !Number.isInteger(count)}
              onClick={review}
            >
              Preview {total} variations
            </button>
          )}
        </div>
      </div>
    </>
  );
}
