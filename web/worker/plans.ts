import { dressed, wornOutfit } from "../src/lib/wardrobe.ts";
import { equipped, parseAccessories, personRefs } from "../src/lib/accessories.ts";
import { copiedIntro, matchOpening } from "./cameraRoll.ts";
import { creative } from "../src/lib/hooks.ts";
import { planPersona, photoResponse } from "./personas.ts";
import { spokenNumbers } from "../src/lib/spokenNumbers.ts";
import { advancePreviews, previewStatus } from "./planPreviews.ts";
import { planLayout } from "../src/lib/planLayout.ts";
import { withLayout } from "../src/lib/framed.ts";
import { applyStyle } from "../src/lib/videoStyle.ts";
import { writeScript } from "./scriptWriter.ts";
import { brandsApi, backgrounds, brandImages, photoUsage } from "./brands.ts";
import { fileProject, sessionFolder } from "./organise.ts";
import { reviewSpeech, repair } from "./speech.ts";
import { hookProjects, makeBatch } from "./hooks.ts";
import { autoCaptions, normalizeScene, normalizeSpec, rid, type Scene, type Spec } from "../src/lib/spec.ts";
import { avatarReference, getAvatar } from "./avatars.ts";
import {
  clipSettings,
  isClipModel,
  needsTranscriptReview,
  segmentPrompt,
  inFlight,
  newSegment,
  normalizeHookAlts,
  normalizePlanData,
  normalizeSegment,
  normalizeSettings,
  sceneIdFor,
  splitScript,
  type Plan,
  type PlanData,
  type PlanStatus,
  type Segment,
  type Waiting,
  carrySettings,
  splitPlan,
  newPlanSpec,
  clampDur,
  modelLimits,
} from "../src/lib/plan.ts";
export interface PlanEnv {
  DB: D1Database;
  MEDIA: R2Bucket;
  OLLAMA_API_KEY?: string;
  VIDLAB_API_KEY?: string;
}
export interface PlanKit {
  newAsset: (env: any, id: string, name: string, key: string, type: string, size: number, by: string) => Promise<void>;
  queuePrepare: (env: any, assetId: string, by: string) => Promise<void>;
}
interface Who {
  name: string;
}
interface PlanRow {
  id: string;
  name: string;
  data: string;
  rev: number;
  status: string;
  project_id: string | null;
  created_by: string;
  updated_by: string;
  created_at: number;
  updated_at: number;
}
interface AssetLite {
  id: string;
  kind: string;
  name: string;
  key: string;
  status: string;
  error: string | null;
  meta: string;
}
const VL = "https://vidlab.ai/v1";
const now = () => Date.now();
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const err = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
  json({ ok: false, error, ...extra }, status);
const parse = <T>(s: string | null, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};
const cents = (x: number) => Math.round(x * 1000) / 1000;
export const PLANS_HELP = {
  about:
    "Planner: script + reference avatar image -> one VidLab clip per script part (avatar instructions and hook direction precede the plan prompt, {script} = the part). Send also makes the project: one scene per part in script order, no person yet. The clips come back into the library by themselves (checked every minute) and each goes into its own scene when it is prepared. Set brandId for automatic backgrounds or supply a segment background. Speech mismatches appear in segment.speechWarning and do not block placement or previews. After assembly each project gets a variation in script order and a preview. See data.previews for job IDs and errors.",
  endpoints: {
    "POST /api/plans/retake":
      "{project,scene,clip} returns the source script and reference settings. Append /quote with {text,dur,prompt,personaId or avatarId} for a one-scene plan to send.",
    "POST /api/plans/script":
      "{brief, source?, seconds?, settings?, brandId?, style? (mix|reveal|psa|list = that script structure), personaId?, avatarId?, intro?} returns a DeepSeek draft without saving or sending to VidLab.",
    "GET /api/plans/brands/usage": "how many videos use each background: {uses: {asset: {n, last}}}",
    "GET /api/plans/brands":
      "List reusable background libraries. POST {name, images:[{id,description,credit?:{license,by?,source?,url?,licenseUrl?}}], id?,rev?} to create or update (credit = photo source, shown in the gallery).",
    "GET /api/plans": "plans (newest first)",
    "POST /api/plans":
      "{name, brandId?, intro?: {albumId, photoId?, seconds?}, script?, prompt?, personaId?, avatarId? (look, uses persona references when linked), avatar? (one image asset id, when no avatarId), settings?} -> {plan}; the script is split into parts",
    "GET /api/plans/<id>": "{plan, assets (avatar image + clips), avatar (the saved avatar, when avatarId), project}",
    "PATCH /api/plans/<id>":
      "{name?, brandId?, intro?, script?, prompt?, personaId?, avatarId?, avatar?, settings?, hookDraft? ({items,full} saves concepts before acceptance), split? (true = split the script again; only before anything was sent), segments? ([{id?, text, dur, model? (clip override or null to inherit), background?}] in order; parts already sent keep their text)}",
    "POST /api/plans/<id>/quote":
      "{segments?: [ids]} (default: every part not made yet) -> {total, segments [{id, price}], available, enough, estimated_seconds}. Free",
    "POST /api/plans/<id>/send":
      "{max_usd, segments?: [ids], retry?: boolean (one automatic speech repair per audible clip, include the price of audible clips again in max_usd)}: starts the VidLab generations (PAID) and makes/updates the project (a waiting scene per part). Refused when the quote is over max_usd",
    "POST /api/plans/<id>/refresh": "check VidLab now (the cron does it every minute)",
    "POST /api/plans/<id>/assemble":
      "{preserveLayout?: true} skips automatic variations after recovery. Put every clip that is back into the project now, including flagged takes, and make deleted part scenes again (normally automatic)",
    "DELETE /api/plans/<id>/clips/<segment>": "{rev} remove a draft or failed clip and its waiting scenes",
    "DELETE /api/plans/<id>": "remove the plan (clips and project stay)",
    "POST /api/plans/persona":
      "{project or plan, personaId | avatarId (saved look) | avatar (image asset id), name?} -> {plan, project}: New persona. A new plan with the same script parts, prompt and VidLab settings as the plan that made the project (no plan: the parts come from each clip's transcript), and a copy with layout and custom backgrounds kept, library photos rematched and a matching new persona album selected for camera roll intros; its talking-clip scenes wait for the new clips (trim and captions start fresh). With {plan} instead of {project}: copy that plan (and its project, when it has one; a plan without a project gives a plain plan copy, project null; a hook plan gives a new hook plan with the same hooks and body, its first video as project; not for retakes). Nothing is paid: quote and send the new plan as usual.",
  },
  outfit:
    "POST/PATCH outfit (also POST /api/plans/persona): one of the persona's wardrobe looks, {id,name,image} from personas[].outfits, or null = the persona's default photos (the default).",
  accessories:
    "POST/PATCH accessories: up to 5 items from GET /api/accessories, [{id,name,image}]; their photos go to VidLab as extra references and the prompt names them. [] = none. Locked after sending. Copies and hooks keep them.",
  style:
    "video style on POST and PATCH: mix | reveal | psa | list | null (= green screen, the default). Each is a script structure (used by /script) and a layout per clip, set when the script is split or the style changes: mix = every second clip starts with the person alone for 3-4 s; reveal = first clip full frame, then green screen; psa = full frame with a photo card at the proof; list = full frame, one full photo per item, full frame. A clip's own layout: segments[].layout = mix | full | photo | card | null (green screen) until the clip is sent; later scenes[].layout in the project. A full frame clip takes no brand photo.",
  settings:
    "{model: muse-video-2 (default; 720p only, clips of 4-30 s, sound always on) | wan-4-preview | wan-4-prime, resolution (Wan): 480p (default) | 720p | 1080p, aspect: 9:16 (default) | 16:9 | 1:1 | 3:4 | 4:3, sound: true, maxSec: longest clip (15), wps: words per second for the clip length (3.5; clip = words / wps + 1 s)}",
  script:
    "A blank line starts a new clip. Text in {curly brackets} is a direction (e.g. {smirks at the camera}): it is sent to VidLab as written but not counted as words (clip length, pace, split), and a {} group is never cut between clips.",
  segment:
    "{id, text, dur (seconds asked), status draft|queued|running|succeeded|failed, gen (VidLab id), price, error, asset (library clip), placed (scene made), filled (clip in its scene)}",
};
class VlError extends Error {
  constructor(
    msg: string,
    public code: string,
    public status: number,
  ) {
    super(msg);
  }
}
async function vl(
  env: PlanEnv,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<any> {
  if (!env.VIDLAB_API_KEY)
    throw new VlError("VidLab key is not set on the Worker (secret VIDLAB_API_KEY)", "no_key", 500);
  const r = await fetch(VL + path, {
    method,
    headers: {
      authorization: `Bearer ${env.VIDLAB_API_KEY}`,
      ...(body !== undefined && !(body instanceof ArrayBuffer) && !(body instanceof ReadableStream)
        ? { "content-type": "application/json" }
        : {}),
      ...headers,
    },
    body:
      body === undefined
        ? undefined
        : body instanceof ArrayBuffer || body instanceof ReadableStream
          ? (body as BodyInit)
          : JSON.stringify(body),
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok || d.error)
    throw new VlError(d.error?.message || `VidLab HTTP ${r.status}`, d.error?.code || String(r.status), r.status);
  return d.data ?? d;
}
export async function generationReference(env: PlanEnv, data: PlanData) {
  const ref = await personReference(env, data);
  const items = data.accessories ?? [];
  if (!items.length) return ref;
  const n = personRefs(ref.images.length, items.length);
  return {
    images: [...ref.images.slice(0, n), ...(await Promise.all(items.map((a) => avatarUrl(env, a.image))))],
    photos: [...ref.photos.slice(0, n), ...items.map((a) => a.image)],
    videoPrompt: equipped(ref.videoPrompt, n, items),
  };
}
async function personReference(env: PlanEnv, data: PlanData) {
  if (data.personaId || data.avatarId) {
    const person = await planPersona(env, data.personaId, data.avatarId);
    if (person) {
      if (data.outfit) {
        const image = data.outfit.image;
        return {
          images: [await avatarUrl(env, image)],
          photos: [image],
          videoPrompt: dressed(person.prompts.videoPrompt?.trim() || "", data.outfit),
        };
      }
      if (!person.photos.length) throw new VlError("Add reference photos in Green Screen first.", "no_avatar", 400);
      const identity = person.photos;
      const images = await Promise.all(
        identity.map(async (photo) => {
          const image = await photoResponse(env, photo);
          const type = image.headers.get("content-type")!;
          const up = await vl(env, "POST", "/uploads", await image.arrayBuffer(), {
            "content-type": type,
            "x-file-name": `persona-${person.id}-${encodeURIComponent(photo.id)}.${type.split("/")[1]}`,
          });
          if (!up?.url) throw new VlError("Reference upload failed", "bad_avatar", 502);
          return up.url as string;
        }),
      );
      const photos = identity.map((ph) => `persona:${person.id}:${ph.id}`);
      return { images, photos, videoPrompt: person.prompts.videoPrompt?.trim() || "" };
    }
  }
  if (data.outfit) throw new VlError("Select the persona for this outfit.", "no_avatar", 400);
  if (data.avatarId) {
    const ref = await avatarReference(env, data.avatarId);
    if (!ref) throw new VlError("the saved avatar was deleted: pick another one", "no_avatar", 400);
    if (!ref.photos.length)
      throw new VlError("the avatar has no photos yet: add some on the Avatars page", "no_avatar", 400);
    return {
      photos: ref.photos,
      images: await Promise.all(ref.photos.map((id) => avatarUrl(env, id))),
      videoPrompt: ref.videoPrompt,
    };
  }
  if (!data.avatar) throw new VlError("pick the reference avatar first", "no_avatar", 400);
  return { photos: [data.avatar], images: [await avatarUrl(env, data.avatar)], videoPrompt: "" };
}
async function avatarUrl(env: PlanEnv, id: string): Promise<string> {
  const a = await env.DB.prepare(
    "SELECT id, kind, name, key, status, error, meta FROM assets WHERE id=? AND deleted_at IS NULL",
  )
    .bind(id)
    .first<AssetLite>();
  if (!a) throw new VlError("an avatar photo is gone from the library", "no_avatar", 400);
  const meta = parse<Record<string, any>>(a.meta, {});
  for (const key of [meta.image_key, a.key].filter(Boolean) as string[]) {
    const o = await env.MEDIA.get(key);
    if (!o) continue;
    const type = (o.httpMetadata?.contentType || "").split(";")[0];
    if (!["image/jpeg", "image/png", "image/webp"].includes(type)) continue;
    const up = await vl(env, "POST", "/uploads", await o.arrayBuffer(), {
      "content-type": type,
      "x-file-name": `${a.id}.${type.split("/")[1]}`,
    });
    if (up?.url) return up.url;
  }
  throw new VlError(
    a.status === "ready"
      ? "the avatar must be a JPEG, PNG or WebP image"
      : "the avatar image is still being prepared, try again in a moment",
    "bad_avatar",
    400,
  );
}
function genBody(data: PlanData, seg: Segment, ref: Awaited<ReturnType<typeof generationReference>>) {
  const st = clipSettings(data.settings, seg);
  return {
    model: st.model,
    input: {
      prompt: segmentPrompt(data, seg, ref.videoPrompt),
      images: ref.images,
      image_mode: "reference",
      resolution: st.resolution,
      duration: seg.dur,
      aspect_ratio: st.aspect,
      ...(modelLimits(st.model).soundSwitch ? { generate_audio: st.sound } : {}),
    },
  };
}
async function quoteSegs(env: PlanEnv, data: PlanData, segs: Segment[]) {
  const ref = await generationReference(env, data);
  const qs = await Promise.all(segs.map((s) => vl(env, "POST", "/generations/quote", genBody(data, s, ref))));
  const total = cents(qs.reduce((t, q) => t + cents(Number(q.price_usd ?? q.quoted_usd ?? 0)), 0));
  const available = Number(qs[0]?.available_usd ?? NaN);
  return {
    ref,
    total,
    segments: segs.map((s, i) => {
      const { model, sound } = clipSettings(data.settings, s);
      return { id: s.id, model, sound, price: cents(Number(qs[i].price_usd ?? qs[i].quoted_usd ?? 0)) };
    }),
    available: Number.isFinite(available) ? available : null,
    enough: Number.isFinite(available) ? available >= total : null,
    estimated_seconds: Math.max(0, ...qs.map((q) => Number(q.estimated_seconds) || 0)),
  };
}
const planOut = (r: PlanRow): Plan => ({
  id: r.id,
  name: r.name,
  rev: r.rev,
  status: r.status as PlanStatus,
  project_id: r.project_id,
  data: normalizePlanData(parse(r.data, {})),
  created_by: r.created_by,
  updated_by: r.updated_by,
  created_at: r.created_at,
  updated_at: r.updated_at,
});
const getRow = (env: PlanEnv, id: string) =>
  env.DB.prepare("SELECT * FROM plans WHERE id=? AND deleted_at IS NULL").bind(id).first<PlanRow>();
async function mutate(
  env: PlanEnv,
  id: string,
  by: string,
  fn: (p: Plan) =>
    | (Partial<Pick<Plan, "name" | "status" | "project_id">> & {
        data?: PlanData;
      })
    | null,
) {
  for (let i = 0; i < 5; i++) {
    const row = await getRow(env, id);
    if (!row) return null;
    const cur = planOut(row);
    const ch = fn(cur);
    if (!ch) return cur;
    const next = { ...cur, ...ch, data: ch.data ?? cur.data };
    const r = await env.DB.prepare(
      "UPDATE plans SET name=?, data=?, status=?, project_id=?, rev=rev+1, updated_by=?, updated_at=? WHERE id=? AND rev=?",
    )
      .bind(next.name, JSON.stringify(next.data), next.status, next.project_id, by, now(), id, row.rev)
      .run();
    if (r.meta.changes) return planOut((await getRow(env, id))!);
  }
  throw new Error("the plan kept changing, try again");
}
function statusOf(p: Plan): PlanStatus {
  const s = p.data.segments;
  if (!s.length || s.every((x) => x.status === "draft")) return "draft";
  if (s.some(inFlight)) return "generating";
  if (s.some((x) => x.status === "succeeded" && !x.filled)) return "assembling";
  if (s.some((x) => x.status === "failed" || x.status === "draft")) return "attention";
  return p.data.previews?.length ? previewStatus(p.data.previews) : "done";
}
function assembled(
  cur: Plan,
  data: PlanData,
  projects: {
    project: string;
    rev: number;
  }[],
) {
  if (
    !data.previews &&
    !data.retake &&
    cur.status !== "done" &&
    projects.length &&
    statusOf({ ...cur, data }) === "done"
  )
    data.previews = projects;
  return { data, status: statusOf({ ...cur, data }) };
}
const setSegs = (p: Plan, ch: Record<string, Partial<Segment>>): PlanData => ({
  ...p.data,
  segments: p.data.segments.map((s) => (ch[s.id] ? { ...s, ...ch[s.id] } : s)),
});
async function retakeDraft(env: PlanEnv, b: any, by: string, quote: boolean) {
  if (typeof b.project !== "string") return err("Choose a project.");
  const project = await env.DB.prepare("SELECT name,spec FROM projects WHERE id=? AND deleted_at IS NULL")
    .bind(String(b.project))
    .first<{
      name: string;
      spec: string;
    }>();
  if (!project) return err("Project not found", 404);
  const spec = normalizeSpec(JSON.parse(project.spec));
  const index = spec.scenes.findIndex((s) => s.id === b.scene);
  const scene = spec.scenes[index];
  if (!scene?.clip || scene.clip !== b.clip) return err("The talking clip changed. Reopen this scene.", 409);
  const source = await env.DB.prepare(
    `SELECT p.* FROM plans p WHERE p.deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM json_each(p.data,'$.segments') s WHERE json_extract(s.value,'$.asset')=?)
    ORDER BY p.updated_at DESC LIMIT 1`,
  )
    .bind(scene.clip)
    .first<PlanRow>();
  const original = source ? planOut(source).data : null;
  const part = original?.segments.find((s) => s.asset === scene.clip);
  const delivery = original?.hooks?.cuts.find((c) => c.id === part?.id)?.delivery;
  const data = normalizePlanData({
    settings:
      original && part
        ? clipSettings(original.settings, part)
        : (original?.settings ?? { aspect: ASPECT[spec.format] }),
    prompt: original && delivery ? delivery + "\n" + original.prompt : original?.prompt,
    outfit: original?.outfit,
    accessories: original?.accessories,
    personaId: original?.personaId,
    avatarId: original?.avatarId,
    avatar: original?.avatar,
  });
  if (!quote) {
    const clip = await env.DB.prepare("SELECT meta FROM assets WHERE id=? AND deleted_at IS NULL")
      .bind(scene.clip)
      .first<{
        meta: string;
      }>();
    if (!clip) return err("Talking clip unavailable", 404);
    const meta = JSON.parse(clip.meta);
    const end = scene.trim.end ?? meta.duration ?? scene.dur;
    const transcript = (meta.words ?? [])
      .filter((w: { s: number; e: number }) => w.e > scene.trim.start && w.s < end)
      .map((w: { w: string }) => w.w)
      .join(" ");
    const cutWords = (meta.words ?? []).some((w: { s: number; e: number }) => w.e <= scene.trim.start || w.s >= end);
    const useSource = part && !cutWords;
    return json({
      text: useSource ? part.text : transcript,
      dur: clampDur(useSource ? part.dur : Math.ceil(end - scene.trim.start), data.settings),
      settings: data.settings,
      personaId: data.personaId,
      avatarId: data.avatarId,
      avatar: data.avatar,
      prompt: data.prompt,
    });
  }
  const limits = modelLimits(data.settings.model);
  if (
    typeof b.text !== "string" ||
    !b.text.trim() ||
    b.text.length > 4000 ||
    !Number.isInteger(b.dur) ||
    b.dur < limits.min ||
    b.dur > limits.max
  )
    return err(`Enter the scene script and a duration between ${limits.min} and ${limits.max} seconds.`);
  if (typeof b.prompt !== "string" || !b.prompt.trim() || b.prompt.length > 19000)
    return err("Enter the video prompt.");
  data.personaId = normalizePlanData(b).personaId;
  if (data.personaId) {
    data.avatarId = data.avatar = null;
  } else if (b.avatarId) {
    if (typeof b.avatarId !== "string" || !/^v[a-z0-9]{11}$/.test(b.avatarId)) return err("Choose a persona.");
    data.avatarId = b.avatarId;
    data.avatar = null;
  } else data.avatarId = null;
  if (data.personaId !== original?.personaId || data.avatarId !== original?.avatarId) data.outfit = null;
  data.prompt = b.prompt;
  data.script = spokenNumbers(b.text.trim());
  const seg = normalizeSegment({ text: data.script, dur: b.dur }, data.settings);
  data.segments = [seg];
  const q = await quoteSegs(env, data, [seg]);
  if (!Number.isFinite(q.total) || q.total <= 0) return err("VidLab did not return a valid price.", 502);
  data.retake = {
    project: b.project,
    scene: scene.id,
    clip: scene.clip,
    videoPrompt: q.ref.videoPrompt,
    photos: q.ref.photos,
  };
  const id = "l" + rid(9);
  await env.DB.prepare(
    "INSERT INTO plans(id,name,data,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
  )
    .bind(id, project.name + " · scene " + (index + 1), JSON.stringify(data), by, by, now(), now())
    .run();
  return json({ id, total: q.total, enough: q.enough, prompt: segmentPrompt(data, seg, q.ref.videoPrompt) });
}
export async function sceneRetakes(env: PlanEnv, project: string) {
  const rows = await env.DB.prepare(
    `SELECT id,status,json_extract(data,'$.retake.scene') AS scene,
    json_extract(data,'$.retake.clip') AS clip,json_extract(data,'$.segments[0].error') AS error
    FROM plans WHERE deleted_at IS NULL AND status IN ('generating','assembling','attention')
    AND json_extract(data,'$.retake.project')=? ORDER BY updated_at DESC`,
  )
    .bind(project)
    .all<{
      id: string;
      status: string;
      scene: string;
      clip: string;
      error: string | null;
    }>();
  return rows.results;
}
async function finishRetake(env: PlanEnv, plan: Plan, asset: AssetLite | undefined, trim?: Scene["trim"]) {
  const target = plan.data.retake!;
  const seg = plan.data.segments[0];
  if (seg.filled || seg.status !== "succeeded" || !asset || !["ready", "failed"].includes(asset.status)) return plan;
  const failed = asset.status === "failed";
  const row = await env.DB.prepare("SELECT spec,rev FROM projects WHERE id=? AND deleted_at IS NULL")
    .bind(target.project)
    .first<{
      spec: string;
      rev: number;
    }>();
  if (row && !failed) {
    const spec = normalizeSpec(JSON.parse(row.spec));
    const scene = spec.scenes.find((s) => s.id === target.scene);
    if (scene?.clip === target.clip) {
      scene.clip = asset.id;
      scene.trim = trim ?? trimFor(parse(asset.meta, {}));
      scene.captions = null;
      const result = await env.DB.prepare(
        "UPDATE projects SET spec=?,rev=rev+1,updated_by='retake',updated_at=? WHERE id=? AND rev=? AND deleted_at IS NULL",
      )
        .bind(JSON.stringify(spec), now(), target.project, row.rev)
        .run();
      if (!result.meta.changes) return plan;
    }
  }
  return (
    (await mutate(env, plan.id, "planner", (cur) => {
      const change: Partial<Segment> = failed
        ? { status: "failed", error: asset.error || "Clip preparation failed" }
        : { filled: true, placed: true };
      const data = setSegs(cur, { [seg.id]: change });
      return { data, status: statusOf({ ...cur, data }) };
    })) ?? plan
  );
}
async function removeSegment(env: PlanEnv, plan: Plan, segmentId: string, rev: number, by: string) {
  if (plan.rev !== rev || plan.data.retake) return err("This plan changed. Reload before deleting a clip.", 409);
  const segment = plan.data.segments.find((s) => s.id === segmentId);
  if (!segment || !["draft", "failed"].includes(segment.status))
    return err("Only draft or failed clips can be deleted here.", 409);
  const data = structuredClone(plan.data);
  const cut = data.hooks?.cuts.find((c) => c.id === segmentId);
  data.segments = data.segments.filter((s) => s.id !== segmentId);
  if (data.hooks) data.hooks.cuts = data.hooks.cuts.filter((c) => c.id !== segmentId);
  const primary =
    cut?.project === plan.project_id ? (data.hooks?.cuts[0]?.project ?? plan.project_id) : plan.project_id;
  const sourceParts = splitScript(data.script, data.settings);
  if (
    data.hooks ||
    data.from ||
    !data.script.trim() ||
    (sourceParts.length === plan.data.segments.length &&
      sourceParts.every((text, i) => text === plan.data.segments[i].text))
  ) {
    data.script = data.segments
      .filter((s) => !data.hooks?.cuts.some((c) => c.id === s.id) || s.id === data.hooks.cuts[0]?.id)
      .map((s) => s.text)
      .join("\n\n");
  }
  const sid = sceneIdFor(plan.id, segmentId);
  const timestamp = now();
  const status = statusOf({ ...plan, data });
  const statements = [
    env.DB.prepare(
      `UPDATE plans SET data=?,project_id=?,rev=rev+1,status=?,updated_by=?,updated_at=?
      WHERE id=? AND rev=? AND deleted_at IS NULL`,
    ).bind(JSON.stringify(data), primary, status, by, timestamp, plan.id, rev),
  ];
  if (plan.project_id || data.hooks) {
    statements.push(
      env.DB.prepare(
        `UPDATE projects SET spec=json_remove(spec,
      (SELECT '$.scenes[' || s.key || ']' FROM json_each(projects.spec,'$.scenes') s
       WHERE json_extract(s.value,'$.id')=? AND json_extract(s.value,'$.clip') IS NULL LIMIT 1)),
      rev=rev+1,updated_by=?,updated_at=?
      WHERE deleted_at IS NULL AND (id=? OR id IN (SELECT project_id FROM hook_projects WHERE plan_id=?))
      AND EXISTS (SELECT 1 FROM plans WHERE id=? AND rev=? AND updated_at=? AND data=?)
      AND EXISTS (SELECT 1 FROM json_each(projects.spec,'$.scenes') s
       WHERE json_extract(s.value,'$.id')=? AND json_extract(s.value,'$.clip') IS NULL)`,
      ).bind(sid, by, timestamp, plan.project_id, plan.id, plan.id, rev + 1, timestamp, JSON.stringify(data), sid),
    );
  }
  const results = await env.DB.batch(statements);
  if (!results[0].meta.changes) return err("This plan changed. Reload before deleting a clip.", 409);
  return json({ ok: true, ...(await planView(env, planOut((await getRow(env, plan.id))!))) });
}
export async function plansApi(
  req: Request,
  env: PlanEnv,
  kit: PlanKit,
  url: URL,
  p: string,
  who: Who,
): Promise<Response | null> {
  if (!p.startsWith("/api/plans")) return null;
  const m = req.method;
  const body = async <T = any>() => (await req.json().catch(() => ({}))) as T;
  try {
    if (p === "/api/plans/script" && m === "POST") return writeScript(req, env);
    if (p === "/api/plans/brands/usage" && m === "GET")
      return json({
        ok: true,
        uses: Object.fromEntries([...(await photoUsage(env.DB))].map(([id, u]) => [id, { n: u.n, last: u.last }])),
      });
    if (p === "/api/plans/brands") return brandsApi(req, env.DB);
    if (m === "POST" && (p === "/api/plans/retake" || p === "/api/plans/retake/quote"))
      return await retakeDraft(env, await body(), who.name, p.endsWith("/quote"));
    if (p === "/api/plans" && m === "GET") {
      const r = await env.DB.prepare(
        "SELECT * FROM plans WHERE deleted_at IS NULL AND json_extract(data,'$.retake') IS NULL ORDER BY updated_at DESC LIMIT 200",
      ).all<PlanRow>();
      return json({ ok: true, plans: r.results.map(planOut) });
    }
    if (p === "/api/plans" && m === "POST") {
      const b = await body();
      let accessories;
      try {
        accessories = parseAccessories(b.accessories);
      } catch (e) {
        return err((e as Error).message);
      }
      if (b.outfit != null) {
        try {
          b.outfit = wornOutfit(await planPersona(env, b.personaId, b.avatarId), b.outfit);
        } catch (e) {
          return err((e as Error).message);
        }
      }
      const data = normalizePlanData({
        outfit: b.outfit,
        accessories,
        intro: b.intro,
        brandId: b.brandId,
        script: spokenNumbers(String(b.script ?? "").slice(0, 40000)),
        prompt: b.prompt,
        personaId: b.personaId,
        avatar: b.avatar,
        avatarId: b.avatarId,
        settings: b.settings,
        style: b.style,
      });
      if (b.intro != null && !data.intro) return err("Check the camera roll selection.");
      data.segments = splitPlan(data.script, data.settings, data.style);
      const id = "l" + rid(9);
      await env.DB.prepare(
        "INSERT INTO plans (id, name, data, rev, status, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, 1, 'draft', ?, ?, ?, ?)",
      )
        .bind(
          id,
          String(b.name || "Untitled plan").slice(0, 120),
          JSON.stringify(data),
          who.name,
          who.name,
          now(),
          now(),
        )
        .run();
      return json({ ok: true, plan: planOut((await getRow(env, id))!) });
    }
    if (p === "/api/plans/persona" && m === "POST") {
      const out = await persona(env, await body(), who.name);
      return typeof out === "string" ? err(out) : json({ ok: true, ...out });
    }
    const clipPath = p.match(/^\/api\/plans\/(l[a-z0-9]{9})\/clips\/([a-z0-9]{4,20})$/);
    if (clipPath && m === "DELETE") {
      const row = await getRow(env, clipPath[1]);
      if (!row) return err("Plan not found", 404);
      return removeSegment(env, planOut(row), clipPath[2], (await body()).rev, who.name);
    }
    const pm = p.match(/^\/api\/plans\/(l[a-z0-9]{9})(?:\/(quote|send|refresh|assemble))?$/);
    if (!pm) return err("not found", 404);
    const row = await getRow(env, pm[1]);
    if (!row) return err("plan not found", 404);
    const plan = planOut(row);
    const act = pm[2];
    if (plan.data.retake && (m === "PATCH" || m === "DELETE" || act === "assemble"))
      return err("Manage this take from the scene editor.", 409);
    if (!act && m === "GET") return json({ ok: true, ...(await planView(env, plan)) });
    if (!act && m === "DELETE") {
      await env.DB.prepare("UPDATE plans SET deleted_at=? WHERE id=?").bind(now(), plan.id).run();
      return json({ ok: true });
    }
    if (!act && m === "PATCH") {
      const b = await body();
      let outfit: PlanData["outfit"], accessories: PlanData["accessories"];
      try {
        accessories = parseAccessories(b.accessories);
      } catch (e) {
        return err((e as Error).message);
      }
      const target = b.personaId !== undefined || b.avatar !== undefined || b.avatarId !== undefined ? b : plan.data;
      try {
        outfit =
          b.outfit == null ? null : wornOutfit(await planPersona(env, target.personaId, target.avatarId), b.outfit);
      } catch (e) {
        return err((e as Error).message);
      }
      let refused = "";
      const out = await mutate(env, plan.id, who.name, (cur) => {
        const d: PlanData = structuredClone(cur.data);
        if (
          (b.brandId !== undefined && b.brandId !== d.brandId) ||
          (b.personaId !== undefined && b.personaId !== d.personaId) ||
          (b.avatarId !== undefined && b.avatarId !== d.avatarId)
        )
          delete d.intro;
        if (b.intro !== undefined) {
          d.intro = normalizePlanData(b).intro ?? null;
          if (b.intro != null && !d.intro) {
            refused = "Check the camera roll selection.";
            return null;
          }
        }
        if (b.brandId !== undefined) d.brandId = normalizePlanData({ brandId: b.brandId }).brandId;
        if (b.script !== undefined) d.script = String(b.script).slice(0, 40000);
        if (b.prompt !== undefined) d.prompt = String(b.prompt).trim() ? String(b.prompt).slice(0, 19000) : d.prompt;
        if (b.personaId !== undefined || b.avatar !== undefined || b.avatarId !== undefined) {
          const { personaId, avatarId, avatar } = normalizePlanData(b);
          if (personaId !== d.personaId || avatarId !== d.avatarId) d.outfit = null;
          Object.assign(d, { personaId, avatarId, avatar });
        }
        if (b.outfit !== undefined) {
          if (outfit && (d.personaId !== (target.personaId ?? null) || d.avatarId !== (target.avatarId ?? null))) {
            refused = "The persona changed. Refresh and choose the photo again.";
            return null;
          }
          if (d.segments.some((s) => s.status !== "draft")) {
            refused = "The look is locked after sending.";
            return null;
          }
          d.outfit = d.personaId || d.avatarId ? outfit : null;
        }
        if (b.accessories !== undefined) {
          if (d.segments.some((s) => s.status !== "draft")) {
            refused = "Accessories are locked after sending.";
            return null;
          }
          if (accessories!.length) d.accessories = accessories;
          else delete d.accessories;
        }
        if (b.style !== undefined) {
          const style = normalizePlanData(b).style;
          if (b.style && !style) {
            refused = "style: mix | reveal | psa | list | null (green screen)";
            return null;
          }
          if (style !== d.style && !d.hooks && !d.from && b.segments === undefined && !b.split)
            d.segments = applyStyle(style, d.segments);
          if (style) d.style = style;
          else delete d.style;
        }
        if (b.settings !== undefined) d.settings = normalizeSettings({ ...d.settings, ...b.settings });
        if (b.hookDraft !== undefined) {
          const draft = b.hookDraft;
          if (
            !Array.isArray(draft?.items) ||
            JSON.stringify(draft).length > 500000 ||
            draft.items.some((c: any) => typeof c?.text !== "string")
          ) {
            refused = "Invalid or oversized hook draft. Remove unused concepts and retry.";
            return null;
          }
          d.hookDraft = {
            full: draft.full !== false,
            items: draft.items.map((c: any) => ({ ...creative(c), text: c.text, selected: !!c.selected })),
          };
        }
        if (b.hookAlts !== undefined) {
          const alts = normalizeHookAlts(
            (Array.isArray(b.hookAlts) ? b.hookAlts : []).map((a: any) => ({ ...a, by: a?.by || who.name })),
          );
          if (alts.length) d.hookAlts = alts;
          else delete d.hookAlts;
        }
        if (
          d.hooks &&
          (b.split ||
            (b.segments &&
              (b.segments.length !== d.segments.length || d.segments.some((s, i) => b.segments[i]?.id !== s.id))))
        ) {
          refused = "Hook projects have fixed scene assignments";
          return null;
        }
        if (b.split) {
          if (d.segments.some((s) => s.status !== "draft")) {
            refused = "parts were already sent: change them one by one";
            return null;
          }
          if (d.from) {
            refused =
              "this plan remakes a project with a new persona: its parts are tied to scenes, change them one by one";
            return null;
          }
          d.script = spokenNumbers(d.script);
          d.segments = splitPlan(d.script, d.settings, d.style);
        } else if (Array.isArray(b.segments)) {
          const old = new Map(d.segments.map((s) => [s.id, s]));
          const keep = new Set<string>();
          const list: Segment[] = [];
          for (const x of b.segments.slice(0, 60)) {
            if (x?.model != null && !isClipModel(x.model)) {
              refused = "Choose Muse Video 2, Wan 4 Preview or Wan 4 Prime.";
              return null;
            }
            const o = x?.id ? old.get(x.id) : undefined;
            if (o) {
              keep.add(o.id);
              const editable = o.status === "draft" || o.status === "failed";
              list.push(
                editable
                  ? normalizeSegment(
                      {
                        ...o,
                        model: x.model === undefined ? o.model : x.model,
                        background: x.background === undefined ? o.background : x.background,
                        customBackdrop:
                          x.background === undefined || x.background === o.background
                            ? o.customBackdrop
                            : !!x.background,
                        text: x.text ?? o.text,
                        dur: x.dur ?? o.dur,
                        layout: x.layout === undefined || d.hooks || d.from ? o.layout : x.layout,
                      },
                      d.settings,
                    )
                  : o,
              );
            } else
              list.push(
                normalizeSegment(
                  {
                    id: x?.id,
                    model: x?.model,
                    background: x?.background,
                    customBackdrop: !!x?.background,
                    text: x?.text,
                    dur: x?.dur,
                    layout: x?.layout,
                  },
                  d.settings,
                ),
              );
          }
          if (new Set(list.map((s) => s.id)).size !== list.length) {
            refused = "Duplicate clip IDs";
            return null;
          }
          const lost = d.segments.find((s) => !keep.has(s.id) && inFlight(s));
          if (lost) {
            refused = "a part that is being made cannot be removed";
            return null;
          }
          d.segments = list;
        }
        const name = b.name !== undefined ? String(b.name).slice(0, 120) || "Untitled plan" : cur.name;
        const next = { ...cur, name, data: d };
        return { name, data: d, status: statusOf(next) };
      });
      if (refused) return err(refused, 409);
      return json({ ok: true, plan: out });
    }
    if (act === "quote" && m === "POST") {
      const b = await body();
      const segs = pickSegs(plan, b.segments);
      if (!segs.length) return err("nothing to make: every part is made or on its way");
      const q = await quoteSegs(env, plan.data, segs);
      return json({
        ok: true,
        total: q.total,
        segments: q.segments,
        available: q.available,
        enough: q.enough,
        estimated_seconds: q.estimated_seconds,
      });
    }
    if (act === "send" && m === "POST") {
      const b = await body();
      const segs = pickSegs(plan, b.segments);
      if (!segs.length) return err("nothing to send: every part is made or on its way");
      if (segs.some((s) => !s.text.trim())) return err("a part has no text");
      const max = Number(b.max_usd);
      if (!Number.isFinite(max) || max <= 0) return err("max_usd: the most you agree to spend (get it from /quote)");
      const q = await quoteSegs(env, plan.data, segs);
      const allowRetry = b.retry === true && !plan.data.retake;
      if (q.segments.some((x) => !Number.isFinite(x.price) || x.price <= 0)) return err("Invalid VidLab quote.", 502);
      const limit = cents(q.total + (allowRetry ? q.segments.reduce((sum, s) => sum + (s.sound ? s.price : 0), 0) : 0));
      if (limit > max + 0.0001)
        return err(
          `the spending limit required is $${limit.toFixed(3)}, over your $${max.toFixed(3)}: quote again`,
          409,
          { total: q.total },
        );
      if (q.enough === false)
        return err(`not enough VidLab credit: $${q.available?.toFixed(2)} for $${q.total.toFixed(3)}`, 402);
      const explicit = segs.flatMap((s) => (s.background ? [s.background] : []));
      if (explicit.length) {
        const valid = await env.DB.prepare(
          "SELECT id FROM assets WHERE deleted_at IS NULL AND (kind='image' OR type LIKE 'image/%') AND status!='failed' AND id IN (SELECT value FROM json_each(?))",
        )
          .bind(JSON.stringify(explicit))
          .all<{
            id: string;
          }>();
        if (explicit.some((id) => !valid.results.some((a) => a.id === id)))
          return err("A selected background is missing or failed.");
      }
      let cues;
      try {
        cues = await matchOpening(env, plan.data, segs);
      } catch (e) {
        return err((e as Error).message);
      }
      const auto = segs.filter((s) => !s.background && !s.customBackdrop && s.layout !== "full" && !cues.has(s.id));
      const taken = plan.data.segments.flatMap((s) => (s.background ? [s.background] : []));
      for (const cue of cues.values()) taken.push(cue.asset);
      if (plan.data.brandId && auto.length && plan.project_id) {
        const proj = await env.DB.prepare("SELECT spec FROM projects WHERE id=? AND deleted_at IS NULL")
          .bind(plan.project_id)
          .first<{
            spec: string;
          }>();
        if (proj)
          taken.push(
            ...normalizeSpec(JSON.parse(proj.spec)).scenes.flatMap((sc) => (sc.background ? [sc.background] : [])),
          );
      }
      const fits = new Map<
        string,
        {
          n: number;
          topic: string;
        }
      >();
      const picks =
        plan.data.brandId && auto.length
          ? await backgrounds(env, plan.data.brandId, auto, { taken: new Set(taken), fits })
          : new Map<string, string>();
      if (!picks) return err("This brand has no available images. Edit its library before sending.");
      if ((await getRow(env, plan.id))?.rev !== plan.rev)
        return err("Plan changed. Check the clips and quote again.", 409);
      const target = plan.data.retake;
      if (target) {
        if (!Number.isFinite(q.total) || q.total <= 0) return err("VidLab did not return a valid price.", 502);
        if (target.videoPrompt !== q.ref.videoPrompt || JSON.stringify(target.photos) !== JSON.stringify(q.ref.photos))
          return err("The persona changed. Get a fresh price.", 409);
        const claim = await env.DB.prepare(
          `UPDATE plans SET status='generating',updated_at=? WHERE id=? AND status='draft'
                AND EXISTS (SELECT 1 FROM projects p,json_each(p.spec,'$.scenes') s WHERE p.id=? AND p.deleted_at IS NULL
                  AND json_extract(s.value,'$.id')=? AND json_extract(s.value,'$.clip')=?)
                AND NOT EXISTS (SELECT 1 FROM plans WHERE deleted_at IS NULL AND status IN ('generating','assembling')
                  AND json_extract(data,'$.retake.project')=? AND json_extract(data,'$.retake.scene')=?)`,
        )
          .bind(now(), plan.id, target.project, target.scene, target.clip, target.project, target.scene)
          .run();
        if (!claim.meta.changes) return err("Scene changed or a take is already in progress. Reopen the scene.", 409);
      }
      const price = new Map(q.segments.map((x) => [x.id, x.price]));
      const ch: Record<string, Partial<Segment>> = {};
      await Promise.all(
        segs.map(async (s) => {
          const attempt = s.attempt + 1;
          const sentSettings = clipSettings(plan.data.settings, s);
          const retry = allowRetry && sentSettings.sound;
          try {
            const g = await vl(
              env,
              "POST",
              "/generations",
              { ...genBody(plan.data, s, q.ref), max_cost_usd: price.get(s.id) },
              { "idempotency-key": `gs-${plan.id}-${s.id}-${attempt}` },
            );
            ch[s.id] = {
              background: s.background || cues.get(s.id)?.asset || picks.get(s.id),
              photoCue: cues.get(s.id) ?? s.photoCue,
              fits: fits.get(s.id) ?? s.fits,
              sentSettings,
              checkSpeech: sentSettings.sound,
              retryCap: retry ? price.get(s.id) : undefined,
              retrySource: retry ? await fingerprint(plan.data, s, q.ref) : undefined,
              correction: undefined,
              review: undefined,
              speechWarning: undefined,
              previousAsset: undefined,
              gen: g.id,
              status: g.status === "running" ? "running" : "queued",
              attempt,
              price: Number(g.price_usd ?? price.get(s.id)),
              error: null,
              asset: null,
              sent_at: now(),
              done_at: null,
              placed: false,
              filled: false,
            };
          } catch (e) {
            ch[s.id] = { status: "failed", attempt, error: `not sent: ${(e as Error).message}` };
          }
        }),
      );
      await mutate(env, plan.id, who.name, (cur) => {
        const next = { ...cur, data: setSegs(cur, ch) };
        delete next.data.previews;
        return { data: next.data, status: statusOf(next) };
      });
      const out = await sync(env, plan.id, who.name, false);
      const fresh = planOut((await getRow(env, plan.id))!);
      return json({
        ok: true,
        ...(await planView(env, fresh)),
        total: q.total,
        ...(typeof out === "string" ? { warning: out } : {}),
      });
    }
    if (act === "refresh" && m === "POST") {
      await tick(env, kit, plan.id);
      return json({ ok: true, ...(await planView(env, planOut((await getRow(env, plan.id))!))) });
    }
    if (act === "assemble" && m === "POST") {
      const options = await body();
      const out = await sync(env, plan.id, who.name, true, options?.preserveLayout === true);
      if (typeof out === "string") return err(out);
      return json({ ok: true, ...(await planView(env, out)) });
    }
    return err("not found", 404);
  } catch (e) {
    if (e instanceof VlError)
      return err(`VidLab: ${e.message}`, e.status >= 400 && e.status < 500 ? 400 : 502, { code: e.code });
    throw e;
  }
}
function pickSegs(plan: Plan, ids?: unknown) {
  const want = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null;
  return plan.data.segments
    .filter((s) => (want ? want.has(s.id) : true) && (s.status === "draft" || s.status === "failed"))
    .map((s) => ({ ...s, correction: undefined }));
}
async function planView(env: PlanEnv, plan: Plan) {
  const ids = [plan.data.avatar, ...plan.data.segments.flatMap((s) => [s.asset, s.background])].filter(
    Boolean,
  ) as string[];
  const assets = ids.length
    ? (
        await env.DB.prepare(
          `SELECT id, kind, name, key, status, error, meta FROM assets WHERE id IN (SELECT value FROM json_each(?))`,
        )
          .bind(JSON.stringify(ids))
          .all<AssetLite>()
      ).results
    : [];
  const project = plan.project_id
    ? await env.DB.prepare("SELECT id, name, rev, updated_at FROM projects WHERE id=? AND deleted_at IS NULL")
        .bind(plan.project_id)
        .first()
    : null;
  const avatar = plan.data.avatarId ? await getAvatar(env, plan.data.avatarId) : null;
  return {
    plan,
    project,
    avatar,
    assets: assets.map((a) => {
      const meta = parse<Record<string, any>>(a.meta, {});
      return {
        id: a.id,
        kind: a.kind,
        name: a.name,
        status: a.status,
        error: a.error,
        duration: meta.duration ?? null,
        url: `/media/${a.key}`,
        thumb: meta.thumb_key ? `/media/${meta.thumb_key}` : null,
        image: meta.image_key ? `/media/${meta.image_key}` : null,
      };
    }),
  };
}
async function assetIdFor(gen: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("vidlab:" + gen)));
  const a = "abcdefghijklmnopqrstuvwxyz0123456789";
  return "a" + [...d.slice(0, 11)].map((x) => a[x % 36]).join("");
}
async function importClip(env: PlanEnv, kit: PlanKit, plan: Plan, seg: Segment, g: any): Promise<string> {
  const id = await assetIdFor(seg.gen!);
  const have = await env.DB.prepare("SELECT id FROM assets WHERE id=?").bind(id).first();
  if (have) return id;
  let link: string | undefined =
    g.outputs?.find((o: any) => String(o.mime || "").startsWith("video/"))?.url || g.outputs?.[0]?.url;
  let r = link ? await fetch(link) : null;
  if (!r?.ok) {
    r = await fetch(`${VL}/generations/${seg.gen}/content`, {
      headers: { authorization: `Bearer ${env.VIDLAB_API_KEY}` },
      redirect: "follow",
    });
  }
  if (!r.ok || !r.body) throw new Error(`could not download the clip (${r.status})`);
  const type = (r.headers.get("content-type") || "video/mp4").split(";")[0];
  const key = `src/${id}.mp4`;
  const buf = await r.arrayBuffer();
  await env.MEDIA.put(key, buf, { httpMetadata: { contentType: type.startsWith("video/") ? type : "video/mp4" } });
  const n = plan.data.segments.findIndex((s) => s.id === seg.id) + 1;
  await kit.newAsset(
    env,
    id,
    `${plan.name} · part ${n}.mp4`.slice(0, 150),
    key,
    "video/mp4",
    buf.byteLength,
    "planner",
  );
  await kit.queuePrepare(env, id, "planner");
  return id;
}
async function tick(env: PlanEnv, kit: PlanKit, id: string) {
  const row = await getRow(env, id);
  if (!row) return;
  const plan = planOut(row);
  if (plan.data.previews && plan.status === "assembling" && plan.data.segments.every((s) => s.filled)) return;
  const ch: Record<string, Partial<Segment>> = {};
  for (const s of plan.data.segments) {
    if (!s.gen) continue;
    if (inFlight(s) || (s.status === "succeeded" && !s.asset)) {
      try {
        const g = await vl(env, "GET", `/generations/${s.gen}`);
        if (g.status === "succeeded") {
          const asset = await importClip(env, kit, plan, s, g);
          ch[s.id] = { status: "succeeded", asset, price: Number(g.price_usd ?? s.price), error: null, done_at: now() };
        } else if (g.status === "failed" || g.status === "cancelled" || g.status === "canceled") {
          ch[s.id] = { status: "failed", error: g.error?.message || `VidLab: ${g.status}`, price: 0, done_at: now() };
        } else if (g.status === "running" && s.status !== "running") ch[s.id] = { status: "running" };
      } catch (e) {
        if (e instanceof VlError && e.code === "generation_not_found")
          ch[s.id] = { status: "failed", error: "VidLab does not know this job" };
        else console.error("planner tick", plan.id, s.id, e);
      }
    }
  }
  if (Object.keys(ch).length) await updateTakes(env, plan, ch);
  await sync(env, plan.id, "planner", false);
}
export async function plansCron(env: PlanEnv, kit: PlanKit) {
  const r = await env.DB.prepare(
    "SELECT id FROM plans WHERE deleted_at IS NULL AND status IN ('generating','assembling') AND updated_at > ? LIMIT 30",
  )
    .bind(now() - 3 * 86400000)
    .all<{
      id: string;
    }>();
  for (const { id } of r.results) {
    try {
      await tick(env, kit, id);
      for (let n = 0; n < 3; n++) {
        const row = await getRow(env, id);
        if (row?.status !== "assembling") break;
        const plan = planOut(row);
        if (!plan.data.previews || !plan.data.segments.every((s) => s.filled)) break;
        if (!(await advancePreviews(env, plan))) break;
      }
    } catch (e) {
      console.error("planner cron", id, e);
    }
  }
}
function trimFor(meta: Record<string, any>): Scene["trim"] {
  const w: {
    s: number;
    e: number;
  }[] = Array.isArray(meta.words) ? meta.words : [];
  if (!w.length) return { start: 0, end: null };
  const dur = Number(meta.duration) || Infinity;
  const start = w[0].s > 0.6 ? Math.round((w[0].s - 0.25) * 100) / 100 : 0;
  const endT = w[w.length - 1].e + 0.4;
  return { start, end: endT < dur - 0.2 ? Math.round(endT * 100) / 100 : null };
}
async function fingerprint(data: PlanData, s: Segment, ref: Awaited<ReturnType<typeof generationReference>>) {
  return assetIdFor(
    JSON.stringify([clipSettings(data.settings, s), ref.photos, segmentPrompt(data, s, ref.videoPrompt)]),
  );
}
async function updateTakes(env: PlanEnv, plan: Plan, changes: Record<string, Partial<Segment>>) {
  return mutate(env, plan.id, "planner", (cur) => {
    const current: Record<string, Partial<Segment>> = {};
    for (const s of cur.data.segments) {
      const old = plan.data.segments.find((x) => x.id === s.id);
      if (
        old &&
        changes[s.id] &&
        old.gen === s.gen &&
        old.status === s.status &&
        old.asset === s.asset &&
        old.text === s.text &&
        !s.filled
      )
        current[s.id] = changes[s.id];
    }
    if (!Object.keys(current).length) return null;
    const data = setSegs(cur, current);
    return { data, status: statusOf({ ...cur, data }) };
  });
}
async function retrySpeech(env: PlanEnv, plan: Plan, s: Segment, reason: string): Promise<Partial<Segment>> {
  const fix = repair(s, clipSettings(plan.data.settings, s));
  const stop = (detail: string): Partial<Segment> => ({
    status: "succeeded",
    retryCap: undefined,
    review: undefined,
    error: null,
    speechWarning: detail + " " + reason,
  });
  if (!fix) return stop("Check directions or split the line before retrying.");
  if (s.correction || reason.includes("timings")) return stop("Review this take.");
  if (/\[[^\]]+\]/.test(fix.line))
    return stop("Check speaker labels or bracketed directions. Use curly braces for actions.");
  if (plan.data.prompt.split("{script}").length > 2)
    return stop("The prompt repeats the script. Keep one {script} placeholder.");
  if (!s.retryCap) return stop("Review this take. Suggested duration " + fix.dur + "s.");
  const next = { ...s, dur: fix.dur, correction: fix.instruction, attempt: s.attempt + 1 };
  try {
    const q = await quoteSegs(env, plan.data, [next]);
    if ((await fingerprint(plan.data, s, q.ref)) !== s.retrySource) return stop("Generation settings changed.");
    if (!(q.total > 0 && q.total <= s.retryCap) || q.enough === false) return stop("Retry exceeds budget or balance.");
    const waiting = await env.DB.prepare(
      `SELECT 1 FROM projects p,json_each(p.spec,'$.scenes') sc
      WHERE p.deleted_at IS NULL AND (p.id=? OR p.id IN (SELECT project_id FROM hook_projects WHERE plan_id=?))
      AND json_extract(sc.value,'$.id')=? AND json_extract(sc.value,'$.clip') IS NULL LIMIT 1`,
    )
      .bind(plan.project_id, plan.id, sceneIdFor(plan.id, s.id))
      .first();
    if (!waiting) return stop("The scene was removed or filled.");
    const latest = await getRow(env, plan.id);
    if (!latest || latest.rev !== plan.rev) return stop("Plan changed before retry.");
    const g = await vl(
      env,
      "POST",
      "/generations",
      { ...genBody(plan.data, next, q.ref), max_cost_usd: s.retryCap },
      { "idempotency-key": `gs-${plan.id}-${s.id}-${next.attempt}` },
    );
    return {
      text: fix.line,
      gen: g.id,
      status: "queued",
      attempt: next.attempt,
      price: q.total,
      previousAsset: s.asset ?? undefined,
      asset: null,
      dur: fix.dur,
      correction: fix.instruction,
      retryCap: undefined,
      review: `${fix.diagnosis}. Retried with exact dialogue (${s.dur}s → ${fix.dur}s). ${reason}`,
      sent_at: now(),
      done_at: null,
      error: null,
    };
  } catch (e) {
    return stop("Retry failed. " + (e as Error).message);
  }
}
async function sync(
  env: PlanEnv,
  id: string,
  by: string,
  force: boolean,
  preserveLayout = false,
): Promise<Plan | string> {
  const row = await getRow(env, id);
  if (!row) return "plan not found";
  const plan = planOut(row);
  let segs = plan.data.segments;
  if (!segs.some((s) => s.status !== "draft")) return force ? "nothing was sent yet" : plan;
  const ids = segs.map((s) => s.asset).filter(Boolean) as string[];
  const rows = ids.length
    ? (
        await env.DB.prepare(
          `SELECT id, kind, name, key, status, error, meta FROM assets WHERE id IN (SELECT value FROM json_each(?))`,
        )
          .bind(JSON.stringify(ids))
          .all<AssetLite>()
      ).results
    : [];
  const byId = new Map(rows.map((a) => [a.id, a]));
  const checks: Record<string, Partial<Segment>> = {};
  const trims = new Map<string, Scene["trim"]>();
  const correctedWords = new Map<string, Parameters<typeof autoCaptions>[0]>();
  function applySpelling(spec: Spec, scene: Scene) {
    const words = correctedWords.get(scene.clip ?? "");
    if (!words || scene.captions !== null) return;
    const c = spec.style.captions;
    scene.captions = autoCaptions(
      words,
      scene.trim.start,
      scene.trim.end,
      c.maxWords,
      c.maxChars,
      c.lines,
      scene.speed,
    );
  }
  for (const s of segs) {
    const asset = s.asset ? byId.get(s.asset) : undefined;
    const recheck = s.status === "failed" && needsTranscriptReview(s) && !s.filled && asset?.status === "ready";
    if (!asset || (s.status !== "succeeded" && !recheck)) continue;
    if (s.filled) {
      if (force && (s.checkSpeech ?? clipSettings(plan.data.settings, s).sound)) {
        const meta = parse<Record<string, any>>(asset.meta, {});
        const verified = reviewSpeech(s.text, meta.words, Number(meta.duration) || s.dur);
        trims.set(s.id, verified.trim ?? { start: 0, end: null });
      }
      continue;
    }
    if (asset.status === "failed") {
      checks[s.id] = { status: "failed", error: asset.error || "Clip preparation failed" };
      continue;
    }
    if (asset.status !== "ready") continue;
    const meta = parse<Record<string, any>>(asset.meta, {});
    if (!(s.checkSpeech ?? clipSettings(plan.data.settings, s).sound)) continue;
    const result = reviewSpeech(s.text, meta.words, Number(meta.duration) || s.dur);
    if (!result.trim) {
      const change: Partial<Segment> =
        !recheck && s.retryCap
          ? await retrySpeech(env, plan, s, result.error)
          : { status: "succeeded", error: null, review: undefined, speechWarning: result.error, retryCap: undefined };
      if (change.status !== "queued") trims.set(s.id, { start: 0, end: null });
      if (change.status === "queued" || recheck || s.speechWarning !== change.speechWarning) checks[s.id] = change;
    } else {
      trims.set(s.id, result.trim);
      if ("captionWords" in result) correctedWords.set(asset.id, result.captionWords);
      const summary = result.removed ? "Trimmed " + result.removed + " extra word(s)" : "Speech matches";
      const review = (s.correction && !recheck ? s.review?.split(" · ")[0] + " · " : "") + summary;
      if (recheck) checks[s.id] = { status: "succeeded", error: null, review, speechWarning: undefined };
      else if (s.review !== review || s.speechWarning) checks[s.id] = { review, speechWarning: undefined };
    }
  }
  if (Object.keys(checks).length) {
    const fresh = await updateTakes(env, plan, checks);
    if (!fresh) return "Plan removed";
    if (fresh.data.segments.some((s) => s.status === "succeeded" && s.asset !== segs.find((x) => x.id === s.id)?.asset))
      return fresh;
    plan.data = fresh.data;
    segs = fresh.data.segments;
  }
  if (plan.data.retake) return finishRetake(env, plan, byId.get(segs[0]?.asset || ""), trims.get(segs[0].id));
  if (plan.data.hooks) {
    const projects = await hookProjects(env.DB, id);
    if (!projects.length) return "No remaining hook projects";
    const ready = new Map<string, Scene["trim"]>();
    for (const s of segs) {
      const a = s.asset ? byId.get(s.asset) : null;
      if (s.status === "succeeded" && !s.filled && a && a.status === "ready")
        ready.set(sceneIdFor(id, s.id), trims.get(s.id) ?? trimFor(parse(a.meta, {})));
    }
    const updates = [];
    const snapshots = new Map<string, number>();
    for (const project of projects) {
      const spec = normalizeSpec(JSON.parse(project.spec));
      let changed = false;
      for (const scene of spec.scenes) {
        const part = segs.find((s) => sceneIdFor(id, s.id) === scene.id);
        if (part?.background && !part.placed && !part.filled && !scene.background && !scene.clip) {
          scene.background = part.background;
          scene.photoCue = part.photoCue;
          changed = true;
        }
        const trim = ready.get(scene.id);
        if (!trim || scene.clip) continue;
        scene.clip = segs.find((s) => sceneIdFor(id, s.id) === scene.id)!.asset;
        scene.trim = trim;
        applySpelling(spec, scene);
        changed = true;
      }
      snapshots.set(project.id, project.rev + Number(changed));
      if (changed)
        updates.push(
          env.DB.prepare(
            "UPDATE projects SET spec=?,rev=rev+1,updated_by=?,updated_at=? WHERE id=? AND rev=? AND deleted_at IS NULL",
          ).bind(JSON.stringify(spec), "planner", now(), project.id, project.rev),
        );
    }
    if (updates.length && (await env.DB.batch(updates)).some((r) => !r.meta.changes))
      return force ? "Projects changed. Try again." : plan;
    const ch: Record<string, Partial<Segment>> = {};
    for (const s of segs) if (ready.has(sceneIdFor(id, s.id))) ch[s.id] = { filled: true, placed: true };
    for (const s of segs) if (!s.placed && s.status !== "draft" && !ch[s.id]) ch[s.id] = { placed: true };
    if (!Object.keys(ch).length) return plan;
    return (
      (await mutate(env, id, by, (cur) => {
        const data = setSegs(cur, ch);
        const targets = data.hooks!.cuts.flatMap(({ project }) => {
          const rev = snapshots.get(project);
          return rev ? [{ project, rev }] : [];
        });
        return assembled(cur, data, preserveLayout ? [] : targets);
      })) || "Plan removed"
    );
  }
  const proj = plan.project_id
    ? await env.DB.prepare("SELECT id, spec, rev FROM projects WHERE id=? AND deleted_at IS NULL")
        .bind(plan.project_id)
        .first<{
          id: string;
          spec: string;
          rev: number;
        }>()
    : null;
  const spec = proj ? normalizeSpec(parse(proj.spec, {})) : normalizeSpec(newPlanSpec(plan.data));
  const scenes: Scene[] = [...spec.scenes];
  const sceneOf = (s: Segment) => {
    const i = scenes.findIndex((x) => x.id === sceneIdFor(plan.id, s.id));
    return i >= 0 || !s.asset ? i : scenes.findIndex((x) => x.clip === s.asset);
  };
  const ch: Record<string, Partial<Segment>> = {};
  let changed = false;
  segs.forEach((s, k) => {
    if (s.status === "draft") return;
    let i = sceneOf(s);
    if (i < 0) {
      if (s.placed && proj && !force) {
        if (!s.filled && s.status === "succeeded") ch[s.id] = { filled: true };
        return;
      }
      let at = -1;
      for (let j = k - 1; j >= 0 && at < 0; j--) {
        const q = sceneOf(segs[j]);
        if (q >= 0) at = q + 1;
      }
      for (let j = k + 1; j < segs.length && at < 0; j++) {
        const q = sceneOf(segs[j]);
        if (q >= 0) at = q;
      }
      if (at < 0) at = scenes.length;
      scenes.splice(
        at,
        0,
        withLayout(
          normalizeScene({
            ...planLayout(spec.format),
            id: sceneIdFor(plan.id, s.id),
            clip: null,
            dur: s.dur,
            background: s.background,
            photoCue: s.photoCue,
          }),
          s.layout,
        ),
      );
      i = at;
      changed = true;
    }
    const sc = scenes[i];
    if (s.background && !s.placed && !sc.clip && !sc.background) {
      sc.background = s.background;
      sc.photoCue = s.photoCue;
      changed = true;
    }
    const a = s.asset ? byId.get(s.asset) : undefined;
    let filled = s.filled || (!!s.asset && sc.clip === s.asset);
    if (
      !sc.clip &&
      s.status === "succeeded" &&
      a &&
      a.status === "ready" &&
      (trims.has(s.id) || !(s.checkSpeech ?? clipSettings(plan.data.settings, s).sound))
    ) {
      scenes[i] = { ...sc, clip: a.id, trim: trims.get(s.id) ?? trimFor(parse(a.meta, {})) };
      applySpelling(spec, scenes[i]);
      filled = true;
      changed = true;
    } else if (sc.clip && sc.clip !== s.asset && s.status === "succeeded") filled = true;
    if (!s.placed || filled !== s.filled) ch[s.id] = { placed: true, filled };
  });
  let projectId = proj?.id ?? null;
  if (changed || !proj) {
    spec.scenes = normalizeSpec({ scenes }).scenes;
    if (proj) {
      const r = await env.DB.prepare(
        "UPDATE projects SET spec=?, rev=rev+1, updated_by=?, updated_at=? WHERE id=? AND rev=?",
      )
        .bind(JSON.stringify(spec), by, now(), proj.id, proj.rev)
        .run();
      if (!r.meta.changes) return force ? "the project changed at the same time, try again" : plan;
    } else {
      projectId = "p" + sceneIdFor(plan.id, "project").slice(1, 10);
      const old = await env.DB.prepare("SELECT deleted_at FROM projects WHERE id=?").bind(projectId).first<{
        deleted_at: number | null;
      }>();
      if (old?.deleted_at) projectId = "p" + rid(9);
      const r = await env.DB.prepare(
        "INSERT OR IGNORE INTO projects (id, name, spec, rev, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)",
      )
        .bind(projectId, plan.name.slice(0, 120), JSON.stringify(spec), by, by, now(), now())
        .run();
      if (!r.meta.changes && !old) return force ? "try again" : plan;
      if (r.meta.changes) await fileProject(env, projectId, plan, by);
      if (!r.meta.changes) {
        const out = await mutate(env, plan.id, by, () => ({ project_id: projectId }));
        return out || "plan not found";
      }
    }
  }
  const out = await mutate(env, plan.id, by, (cur) => {
    const next = { ...cur, project_id: projectId, data: setSegs(cur, ch) };
    const targets = projectId ? [{ project: projectId, rev: proj ? proj.rev + Number(changed) : 1 }] : [];
    return { project_id: projectId, ...assembled(cur, next.data, preserveLayout ? [] : targets) };
  });
  return out || "plan not found";
}
export async function planLink(
  env: PlanEnv,
  projectId: string,
  scenes: Scene[],
): Promise<{
  id: string;
  name: string;
  waiting: Record<string, Waiting>;
  hooks?: boolean;
  varying?: boolean;
} | null> {
  const row = await env.DB.prepare(
    "SELECT * FROM plans WHERE (project_id=? OR id=(SELECT plan_id FROM hook_projects WHERE project_id=?)) AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1",
  )
    .bind(projectId, projectId)
    .first<PlanRow>();
  if (!row) return null;
  const plan = planOut(row);
  const waiting: Record<string, Waiting> = {};
  const empty = new Set(scenes.filter((x) => !x.clip).map((x) => x.id));
  plan.data.segments.forEach((s, k) => {
    const sid = sceneIdFor(plan.id, s.id);
    if (s.filled || !empty.has(sid)) return;
    waiting[sid] = {
      n: k + 1,
      state: needsTranscriptReview(s)
        ? "review"
        : s.status === "draft"
          ? "draft"
          : s.status === "failed"
            ? "failed"
            : s.status === "succeeded"
              ? "preparing"
              : s.status === "running"
                ? "making"
                : "queued",
    };
  });
  return {
    id: plan.id,
    name: plan.name,
    waiting,
    varying: plan.data.previews?.some((p) => p.project === projectId && !p.job && !p.error),
    hooks: !!plan.data.hooks,
  };
}
const ASPECT: Record<string, PlanData["settings"]["aspect"]> = {
  "9:16": "9:16",
  "16:9": "16:9",
  "1:1": "1:1",
  "4:5": "3:4",
};
async function persona(
  env: PlanEnv,
  b: any,
  by: string,
): Promise<
  | {
      plan: Plan;
      project: {
        id: string;
        name: string;
      } | null;
    }
  | string
> {
  const { personaId, avatarId, avatar } = normalizePlanData(b);
  const selected = personaId ? await planPersona(env, personaId) : null;
  let outfit;
  try {
    outfit = wornOutfit(selected, b.outfit);
  } catch (e) {
    return (e as Error).message;
  }
  const av = avatarId ? await getAvatar(env, avatarId) : null;
  if (avatarId && !av) return "avatar not found";
  if (!selected && !avatarId && !avatar) return "Pick a persona, saved look or image";
  const who = selected?.name || av?.name || "new persona";
  let fromPlan: PlanRow | null = null;
  if (b.plan) {
    fromPlan = await getRow(env, String(b.plan));
    if (!fromPlan) return "plan not found";
    const fp = planOut(fromPlan);
    if (fp.data.retake) return "this is a scene retake: use New persona on its project";
    if (fp.data.hooks) return hookPersona(env, fp, b, by, who);
    if (!fromPlan.project_id) {
      const data = normalizePlanData({
        outfit,
        accessories: fp.data.accessories,
        intro: await copiedIntro(env, fp.data, { personaId, avatarId }),
        brandId: fp.data.brandId,
        style: fp.data.style,
        script: fp.data.script,
        prompt: fp.data.prompt,
        personaId,
        avatarId,
        avatar,
        settings: carrySettings(fp.data.settings, fp.created_at),
      });
      data.segments = fp.data.segments.map((s) => ({
        ...newSegment(s.text, data.settings),
        model: s.model,
        dur: s.dur,
        background: s.photoCue ? null : (s.background ?? null),
        ...(s.layout ? { layout: s.layout } : {}),
        ...(s.customBackdrop ? { customBackdrop: true } : {}),
      }));
      const id = "l" + rid(9);
      const name = (String(b.name || "").trim() || `${fromPlan.name} · ${who}`).slice(0, 120);
      await env.DB.prepare(
        "INSERT INTO plans (id, name, data, rev, status, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, 1, 'draft', ?, ?, ?, ?)",
      )
        .bind(id, name, JSON.stringify(data), by, by, now(), now())
        .run();
      return { plan: planOut((await getRow(env, id))!), project: null };
    }
  }
  const proj = await env.DB.prepare("SELECT id, name, spec, folder_id FROM projects WHERE id=? AND deleted_at IS NULL")
    .bind(String(fromPlan?.project_id || b.project || ""))
    .first<{
      id: string;
      name: string;
      spec: string;
      folder_id: string | null;
    }>();
  if (!proj) return "project not found";
  const spec = normalizeSpec(parse(proj.spec, {}));
  const srcRow =
    fromPlan ||
    (await env.DB.prepare(
      "SELECT * FROM plans WHERE (project_id=? OR id=(SELECT plan_id FROM hook_projects WHERE project_id=?)) AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1",
    )
      .bind(proj.id, proj.id)
      .first<PlanRow>());
  const src = srcRow ? planOut(srcRow) : null;
  const parts: {
    i: number;
    text: string;
    dur: number;
  }[] = [];
  const byPlan = !!src && (!src.data.hooks || !!fromPlan);
  if (src && byPlan) {
    spec.scenes.forEach((sc, i) => {
      const seg = src.data.segments.find(
        (x) => sceneIdFor(src.id, x.id) === sc.id || (!!x.asset && sc.clip === x.asset),
      );
      if (seg && seg.text.trim()) parts.push({ i, text: seg.text, dur: seg.dur });
    });
  }
  if (!byPlan || src?.data.hooks) {
    const ids = [...new Set(spec.scenes.map((sc) => sc.clip).filter(Boolean))] as string[];
    const rows = ids.length
      ? (
          await env.DB.prepare(`SELECT id, meta FROM assets WHERE id IN (${ids.map(() => "?").join(",")})`)
            .bind(...ids)
            .all<{
              id: string;
              meta: string;
            }>()
        ).results
      : [];
    const meta = new Map(rows.map((r) => [r.id, parse<Record<string, any>>(r.meta, {})]));
    spec.scenes.forEach((sc, i) => {
      if (parts.some((x) => x.i === i)) return;
      const m = sc.clip ? meta.get(sc.clip) : null;
      if (!m) return;
      const end = sc.trim.end ?? Number(m.duration || 0);
      const words = (Array.isArray(m.words) ? m.words : []).filter(
        (w: any) => w.s >= sc.trim.start - 0.05 && w.s < end,
      );
      const text = words
        .map((w: any) => String(w.w).trim())
        .filter(Boolean)
        .join(" ");
      if (text) parts.push({ i, text, dur: Math.max(2, Math.min(45, Math.ceil(end - sc.trim.start))) });
    });
  }
  parts.sort((x, y) => x.i - y.i);
  if (!parts.length) return "this project has no talking clips to remake";
  const settings = src
    ? carrySettings(src.data.settings, src.created_at)
    : normalizeSettings({ aspect: ASPECT[spec.format] || "9:16" });
  const intro = src && (await copiedIntro(env, src.data, { personaId, avatarId }));
  const data = normalizePlanData({
    outfit,
    accessories: src?.data.accessories,
    intro,
    brandId: src?.data.brandId,
    style: src?.data.style,
    script: parts.map((x) => x.text).join("\n\n"),
    prompt: src?.data.prompt,
    personaId,
    avatarId,
    avatar,
    settings,
    from: proj.id,
  });
  data.segments = parts.map((x) => ({ ...newSegment(x.text, data.settings), dur: x.dur, placed: true }));
  const planId = "l" + rid(9),
    projectId = "p" + rid(9);
  const name = (String(b.name || "").trim() || `${proj.name} · ${who}`).slice(0, 120);
  let folder = proj.folder_id;
  try {
    folder = await sessionFolder(env, { planId, name: srcRow?.name || proj.name, data, by });
  } catch (e) {
    console.log("organise:", (e as Error).message);
  }
  const library = await brandImages(env.DB, data.brandId);
  const scenes = spec.scenes.map((sc, i) => {
    if (sc.photoCue) sc = { ...sc, background: null, photoCue: undefined };
    const k = parts.findIndex((x) => x.i === i);
    if (k < 0) return sc;
    const seg = data.segments[k];
    if (sc.layout) seg.layout = sc.layout;
    const part = src?.data.segments.find((s) => sceneIdFor(src.id, s.id) === sc.id || (s.asset && s.asset === sc.clip));
    if (part?.model) seg.model = part.model;
    if (sc.background && library.has(sc.background) && !part?.customBackdrop) sc = { ...sc, background: null };
    else if (sc.background) seg.customBackdrop = true;
    return {
      ...sc,
      id: sceneIdFor(planId, seg.id),
      clip: null,
      dur: seg.dur,
      trim: { start: 0, end: null },
      captions: null,
    };
  });
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO projects (id, name, spec, rev, created_by, updated_by, created_at, updated_at, folder_id) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)",
    ).bind(projectId, name, JSON.stringify(normalizeSpec({ ...spec, scenes })), by, by, now(), now(), folder),
    env.DB.prepare(
      "INSERT INTO plans (id, name, data, rev, status, project_id, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, 1, 'draft', ?, ?, ?, ?, ?)",
    ).bind(planId, name, JSON.stringify(data), projectId, by, by, now(), now()),
  ]);
  return { plan: planOut((await getRow(env, planId))!), project: { id: projectId, name } };
}
async function hookPersona(
  env: PlanEnv,
  hp: Plan,
  b: any,
  by: string,
  who: string,
): Promise<
  | {
      plan: Plan;
      project: {
        id: string;
        name: string;
      } | null;
    }
  | string
> {
  const hooks = hp.data.hooks!;
  const items: any[] = [];
  const library = await brandImages(env.DB, hp.data.brandId);
  for (const cut of hooks.cuts) {
    const seg = hp.data.segments.find((x) => x.id === cut.id);
    const row = await env.DB.prepare("SELECT spec FROM projects WHERE id=? AND deleted_at IS NULL")
      .bind(cut.project)
      .first<{
        spec: string;
      }>();
    const scene = row
      ? normalizeSpec(parse(row.spec, {})).scenes.find((sc) => sc.id === sceneIdFor(hp.id, cut.id))
      : null;
    if (!seg?.text.trim()) continue;
    if (scene?.background && library.has(scene.background) && !seg.customBackdrop) scene.background = null;
    items.push({
      text: seg.text,
      model: seg.model ?? null,
      name: cut.name.replace(/^Hook \d+ · /, ""),
      delivery: cut.delivery,
      scene: scene ? { ...scene, dur: seg.dur } : { dur: seg.dur },
    });
  }
  if (!items.length) return "this hook plan has no hooks to copy";
  let draft:
    | {
        plan: Plan;
        project: {
          id: string;
          name: string;
        } | null;
      }
    | string = "the hook videos of this plan were deleted";
  for (const cut of hooks.cuts) {
    const proj = await env.DB.prepare("SELECT id FROM projects WHERE id=? AND deleted_at IS NULL")
      .bind(cut.project)
      .first();
    if (!proj) continue;
    draft = await persona(env, { ...b, plan: undefined, project: cut.project, name: `${hp.name} · ${who}` }, by);
    break;
  }
  if (typeof draft === "string") return draft;
  const tmp = draft.plan,
    tmpProject = draft.project!.id;
  const drop = () =>
    env.DB.batch([
      env.DB.prepare("UPDATE plans SET deleted_at=? WHERE id=?").bind(now(), tmp.id),
      env.DB.prepare("UPDATE projects SET deleted_at=? WHERE id=?").bind(now(), tmpProject),
      env.DB.prepare(
        "UPDATE folders SET deleted_at=? WHERE plan_id=? AND kind='session' AND NOT EXISTS (SELECT 1 FROM projects WHERE folder_id=folders.id AND deleted_at IS NULL)",
      ).bind(now(), tmp.id),
    ]);
  const res = await makeBatch(
    env as any,
    {
      planId: tmp.id,
      planRev: tmp.rev,
      rev: 1,
      items,
      name: (String(b.name || "").trim() || `${hp.name} · ${who}`).slice(0, 100),
    },
    by,
  );
  const out = await res.json<{
    id?: string;
    error?: string;
  }>();
  await drop();
  if (!res.ok || !out.id) return out.error || "could not copy the hooks";
  const plan = planOut((await getRow(env, out.id))!);
  return { plan, project: plan.project_id ? { id: plan.project_id, name: plan.name } : null };
}
