import type { Asset } from "../src/lib/asset.ts";
import { fitLayout } from "../src/lib/fitLayout.ts";
import { sceneIdFor, type Plan, type PlanPreview } from "../src/lib/plan.ts";
import { backgrounds, brandImages } from "./brands.ts";
import { normalizeSpec, rid, specAssets, type Spec } from "../src/lib/spec.ts";
import { vary } from "../src/lib/variations.ts";
import { measureRow } from "./fontWidths.ts";
import { planVariation } from "./variationDirector.ts";
import type { PlanEnv } from "./plans.ts";
import type { Direction } from "../src/lib/editDirection.ts";
export function previewStatus(items: PlanPreview[]) {
  if (items.some((p) => !p.ready && !p.error)) return "assembling";
  return items.some((p) => p.error) ? "attention" : "done";
}
export function renderParams(spec: Spec) {
  const cap = spec.style.captions;
  const needsSF =
    (cap.on && cap.style !== "none" && cap.font.startsWith("sf")) ||
    spec.scenes.some((sc) => sc.texts.some((t) => t.text.trim() && (t.font ?? cap.font).startsWith("sf")));
  return JSON.stringify({ needsSF });
}
async function rotateBody(env: PlanEnv, plan: Plan, spec: Spec, siblings: PlanPreview[]) {
  const { hooks, brandId, segments } = plan.data;
  if (!hooks || !brandId || !siblings.length) return;
  const openings = new Set(hooks.cuts.map((c) => sceneIdFor(plan.id, c.id)));
  const parts = new Map(segments.map((s) => [sceneIdFor(plan.id, s.id), s]));
  const library = await brandImages(env.DB, brandId);
  const shared = spec.scenes.filter((sc) => {
    const part = parts.get(sc.id);
    return (
      sc.clip &&
      sc.background &&
      library.has(sc.background) &&
      !openings.has(sc.id) &&
      !sc.photoCue &&
      !part?.customBackdrop &&
      (!part || part.background === sc.background)
    );
  });
  if (!shared.length) return;
  const earlier = new Set(siblings.map((p) => p.project));
  const { results } = await env.DB.prepare(
    `
    SELECT p.id project, json_extract(s.value,'$.id') scene, json_extract(s.value,'$.background') asset
    FROM projects p, json_each(p.spec,'$.scenes') s
    WHERE p.id IN (SELECT value FROM json_each(?)) AND p.deleted_at IS NULL AND p.archived_at IS NULL
  `,
  )
    .bind(JSON.stringify(hooks.cuts.map((c) => c.project)))
    .all<{
      project: string;
      scene: string;
      asset: string | null;
    }>();
  const batch = results.flatMap((r) => (r.asset && (earlier.has(r.project) || openings.has(r.scene)) ? [r.asset] : []));
  const repeated = shared.filter((sc) => batch.includes(sc.background!));
  if (!repeated.length) return;
  const picks = await backgrounds(
    env,
    brandId,
    repeated.map((sc) => ({
      id: sc.id,
      text: parts.get(sc.id)?.text || sc.captions?.map((c) => c.text).join(" ") || "",
    })),
    {
      batch,
      taken: spec.scenes.flatMap((sc) => (sc.background && !repeated.includes(sc) ? [sc.background] : [])),
    },
  );
  for (const sc of repeated) {
    const next = picks?.get(sc.id);
    if (next && next !== sc.background) {
      sc.background = next;
      sc.bg = { x: 0.5, y: 0.5, zoom: 1 };
    }
  }
}
async function makeCut(env: PlanEnv, plan: Plan, item: PlanPreview, index: number, siblings: PlanPreview[]) {
  const row = await env.DB.prepare(
    "SELECT spec FROM projects WHERE id=? AND rev=? AND deleted_at IS NULL AND archived_at IS NULL",
  )
    .bind(item.project, item.rev)
    .first<{
      spec: string;
    }>();
  if (!row) throw Error("Project changed. Kept your edits.");
  const spec = normalizeSpec(JSON.parse(row.spec));
  await rotateBody(env, plan, spec, siblings);
  const rows = await env.DB.prepare(
    "SELECT id,status,meta FROM assets WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(specAssets(spec)))
    .all<{
      id: string;
      status: string;
      meta: string;
    }>();
  const assets = new Map<string, Asset>();
  for (const a of rows.results) {
    const meta = JSON.parse(a.meta);
    assets.set(a.id, { id: a.id, status: a.status, meta, words: meta.words ?? [] } as Asset);
  }
  if (specAssets(spec).some((id) => assets.get(id)?.status !== "ready"))
    throw Error("A clip or background is unavailable.");
  const treatment = index + 3 * item.rev;
  const response = await planVariation(env, spec, {
    treatment,
    keepOrder: true,
    newBackgrounds: false,
    brief: "Preserve script order. Keep the presenter readable even on wide shots. Match the opening to the headline.",
  });
  const result = await response.json<{
    direction?: Direction;
    error?: string;
  }>();
  if (!result.direction) throw Error(result.error || "Could not plan this variation.");
  const ids = siblings
    .filter((p) => p.job)
    .slice(-4)
    .map((p) => p.job);
  const related = ids.length
    ? (
        await env.DB.prepare("SELECT spec FROM jobs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at")
          .bind(JSON.stringify(ids))
          .all<{
            spec: string;
          }>()
      ).results
    : [];
  const previous = related.map((r) => ({ spec: normalizeSpec(JSON.parse(r.spec)) }));
  const cut = vary(spec, assets, treatment, result.direction, new Map(), previous);
  fitLayout(cut, assets, measureRow);
  return normalizeSpec(cut.spec);
}
export async function advancePreviews(env: PlanEnv, plan: Plan) {
  const db = env.DB;
  const items = plan.data.previews!;
  const save = () =>
    db
      .prepare(
        "UPDATE plans SET data=?,status=?,rev=rev+1,updated_at=?,updated_by='planner' WHERE id=? AND rev=? AND deleted_at IS NULL",
      )
      .bind(JSON.stringify(plan.data), previewStatus(items), Date.now(), plan.id, plan.rev);
  const active = items.filter((p) => p.job && !p.ready && !p.error);
  let changed = false;
  if (active.length) {
    const jobs = await db
      .prepare("SELECT id,status,error FROM jobs WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(active.map((p) => p.job)))
      .all<{
        id: string;
        status: string;
        error: string | null;
      }>();
    for (const p of active) {
      const job = jobs.results.find((j) => j.id === p.job);
      if (job?.status === "running" || job?.status === "queued") continue;
      if (job?.status === "done") p.ready = true;
      else p.error = job?.error || "Preview cancelled or unavailable.";
      changed = true;
    }
  }
  const i = items.findIndex((p) => !p.job && !p.error && !p.ready);
  const item = items[i];
  if (item && (item.lease ?? 0) > Date.now()) return;
  if (!item) {
    if (changed) await save().run();
    return;
  }
  item.lease = Date.now() + 240000;
  item.attempts = (item.attempts ?? 0) + 1;
  if (!(await save().run()).meta.changes) return;
  plan.rev++;
  delete item.lease;
  try {
    if (item.attempts > 3) throw Error("Automatic layout timed out.");
    const spec = await makeCut(env, plan, item, i, items.slice(0, i));
    const job = "j" + rid(11);
    const json = JSON.stringify(spec);
    const previous = item.rev;
    item.job = job;
    item.rev++;
    const result = await db.batch([
      db
        .prepare(
          `INSERT INTO jobs(id,kind,project_id,project_rev,spec,quality,created_by,created_at,params)
        SELECT ?,'render',id,rev+1,?,'preview','planner',?,? FROM projects
        WHERE id=? AND rev=? AND deleted_at IS NULL AND archived_at IS NULL
        AND EXISTS(SELECT 1 FROM plans WHERE id=? AND rev=? AND deleted_at IS NULL)`,
        )
        .bind(job, json, Date.now(), renderParams(spec), item.project, previous, plan.id, plan.rev),
      db
        .prepare(
          `UPDATE projects SET spec=?,rev=rev+1,updated_by='variation',updated_at=?
        WHERE id=? AND rev=? AND EXISTS(SELECT 1 FROM jobs WHERE id=?)`,
        )
        .bind(json, Date.now(), item.project, previous, job),
      db
        .prepare(
          `UPDATE plans SET data=?,rev=rev+1,updated_at=? WHERE id=? AND rev=?
        AND EXISTS(SELECT 1 FROM jobs WHERE id=?)`,
        )
        .bind(JSON.stringify(plan.data), Date.now(), plan.id, plan.rev, job),
    ]);
    if (!result[0].meta.changes) {
      item.rev = previous;
      delete item.job;
      item.error = "Project changed. Kept your edits.";
      await save().run();
    } else {
      return items.some((p) => !p.job && !p.error);
    }
  } catch (e) {
    if (item.job) throw e;
    const message = e instanceof Error ? e.message : "Layout check failed.";
    if (item.attempts >= 3 || !message.includes("Ollama")) item.error = message;
    await save().run();
  }
}
