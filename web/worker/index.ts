import { draftPosters } from "./draftPosters.ts";
import { convert } from "./slideshow.ts";
import { listAssetRows } from "./assetList.ts";
import { renderParams } from "./planPreviews.ts";
import { attachUpload, describePending, describePhoto } from "./brandVision.ts";
import { hooksApi } from "./hooks.ts";
import { normalizeSpec, newSpec, specAssets, rid } from "../src/lib/spec.ts";
import { sceneRetakes, planLink, plansApi, plansCron, PLANS_HELP } from "./plans.ts";
import { foldersApi, FOLDERS_HELP } from "./folders.ts";
import { organiseApi, ORGANISE_HELP } from "./organise.ts";
import { personasApi, PERSONAS_HELP } from "./personas.ts";
import { ADMIN_USER, MIN_PASSWORD, basicAuth, passwordReady, sameOrigin, tokenName } from "./auth.ts";
import { features, type IntegrationEnv } from "./integrations.ts";
import { publisherApi, publisherCron, PUBLISHER_HELP } from "./publisher.ts";
import { avatarsApi, AVATARS_HELP, getAvatar } from "./avatars.ts";
import { accessoriesApi, ACCESSORIES_HELP } from "./accessories.ts";
import { similarApi, similarCron, scoresFor, scoreOut, SIMILAR_HELP } from "./similar.ts";
interface Env extends IntegrationEnv {
  ASSETS: Fetcher;
  DB: D1Database;
  MEDIA: R2Bucket;
  ADMIN_PASSWORD?: string;
  AGENT_TOKENS?: string;
  WORKER_TOKENS?: string;
}
interface Who {
  email: string;
  name: string;
  agent: boolean;
  worker: boolean;
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const err = (error: string, status = 400) => json({ ok: false, error }, status);
const now = () => Date.now();
const PART = 50 * 1024 * 1024;
const MAX_SIMPLE = 95 * 1024 * 1024;
const STALE_MS = 6 * 60000;
function signIn(req: Request, env: Env, api: boolean) {
  const bearer = /^Bearer /i.test(req.headers.get("authorization") || "");
  if (!bearer && !passwordReady(env.ADMIN_PASSWORD))
    return err(
      `sign-in is not set up: set the Worker secret ADMIN_PASSWORD (at least ${MIN_PASSWORD} characters)`,
      503,
    );
  const res = api
    ? err("sign in (user admin, or Authorization: Bearer <agent token gsa_…>)", 401)
    : new Response("Sign in to continue.", {
        status: 401,
        headers: { "content-type": "text/plain", "cache-control": "no-store" },
      });
  if (!bearer) res.headers.set("www-authenticate", 'Basic realm="Green Screen", charset="UTF-8"');
  return res;
}
interface AssetRow {
  id: string;
  kind: string;
  name: string;
  key: string;
  type: string;
  size: number;
  status: string;
  error: string | null;
  meta: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}
interface ProjectRow {
  id: string;
  name: string;
  spec: string;
  rev: number;
  created_by: string;
  updated_by: string;
  created_at: number;
  updated_at: number;
  folder_id?: string | null;
  archived_at?: number | null;
}
interface JobRow {
  id: string;
  kind: string;
  asset_id: string | null;
  project_id: string | null;
  project_rev: number | null;
  spec: string | null;
  quality: string;
  params: string;
  status: string;
  progress: number;
  message: string;
  error: string | null;
  result: string | null;
  worker: string | null;
  attempts: number;
  created_by: string;
  created_at: number;
  started_at: number | null;
  heartbeat_at: number | null;
  finished_at: number | null;
}
const parse = <T>(s: string | null, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};
function assetOut(a: AssetRow) {
  const meta = parse<Record<string, any>>(a.meta, {});
  const { words, ...rest } = meta;
  return {
    id: a.id,
    kind: a.kind,
    name: a.name,
    type: a.type,
    size: a.size,
    status: a.status,
    error: a.error,
    meta: rest,
    words: words || [],
    created_by: a.created_by,
    created_at: a.created_at,
    updated_at: a.updated_at,
    url: `/media/${a.key}`,
    thumb: meta.thumb_key ? `/media/${meta.thumb_key}` : null,
    image: meta.image_key ? `/media/${meta.image_key}` : null,
    cutout: meta.cutout_key ? `/media/${meta.cutout_key}?v=${a.updated_at}` : null,
    play: meta.play_key ? `/media/${meta.play_key}?v=${a.updated_at}` : null,
  };
}
function jobOut(j: JobRow) {
  const r = parse<Record<string, any> | null>(j.result, null);
  return {
    id: j.id,
    kind: j.kind,
    asset_id: j.asset_id,
    project_id: j.project_id,
    project_rev: j.project_rev,
    quality: j.quality,
    status: j.status,
    progress: j.progress,
    message: j.message,
    error: j.error,
    worker: j.worker,
    attempts: j.attempts,
    created_by: j.created_by,
    created_at: j.created_at,
    started_at: j.started_at,
    finished_at: j.finished_at,
    result: r ? { ...r, captions: undefined } : null,
    video: r?.output_key ? `/media/${r.output_key}` : null,
    poster: r?.poster_key ? `/media/${r.poster_key}` : null,
    download: r?.output_key ? `/api/jobs/${j.id}/download` : null,
  };
}
function projOut(p: ProjectRow) {
  const spec = normalizeSpec(parse(p.spec, {}));
  return {
    id: p.id,
    folder_id: p.folder_id ?? null,
    name: p.name,
    rev: p.rev,
    spec,
    media_type: spec.slideshow ? "slideshow" : "video",
    created_by: p.created_by,
    updated_by: p.updated_by,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}
const EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
};
function extFor(name: string, type: string) {
  const e = (name.match(/\.([a-z0-9]{2,5})$/i)?.[1] || "").toLowerCase();
  return /^(mp4|mov|m4v|webm|mkv|avi|jpg|jpeg|png|webp|gif|heic|heif|avif|bmp|tif|tiff|mp3|m4a|wav|aac|ogg|flac|opus)$/.test(
    e,
  )
    ? e
    : EXT[type.split(";")[0]] || "bin";
}
const cleanName = (s: string) => (s || "file").replace(/[\u0000-\u001f]/g, "").slice(0, 160);
async function queuePrepare(env: Env, assetId: string, by: string) {
  await env.DB.prepare(
    "UPDATE jobs SET status='cancelled', finished_at=? WHERE kind='prepare' AND asset_id=? AND status='queued'",
  )
    .bind(now(), assetId)
    .run();
  await env.DB.prepare("INSERT INTO jobs (id, kind, asset_id, created_by, created_at) VALUES (?, 'prepare', ?, ?, ?)")
    .bind("j" + rid(11), assetId, by, now())
    .run();
  await env.DB.prepare("UPDATE assets SET status='queued', error=NULL, updated_at=? WHERE id=?")
    .bind(now(), assetId)
    .run();
}
async function newAsset(env: Env, id: string, name: string, key: string, type: string, size: number, by: string) {
  await env.DB.prepare(
    "INSERT INTO assets (id, name, key, type, size, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'uploading', ?, ?, ?)",
  )
    .bind(id, cleanName(name), key, type, size, by, now(), now())
    .run();
}
async function withProgress(env: Env, list: ReturnType<typeof assetOut>[]) {
  if (!list.some((a) => a.status === "preparing")) return list;
  const r = await env.DB.prepare(
    "SELECT asset_id, progress, message FROM jobs WHERE kind='prepare' AND status='running'",
  ).all<{
    asset_id: string;
    progress: number;
    message: string;
  }>();
  const by = new Map(r.results.map((j) => [j.asset_id, j]));
  return list.map((a) => {
    const j = by.get(a.id);
    return j ? { ...a, progress: j.progress, message: j.message } : a;
  });
}
async function getAsset(env: Env, id: string) {
  return env.DB.prepare("SELECT * FROM assets WHERE id=? AND deleted_at IS NULL").bind(id).first<AssetRow>();
}
const EXAMPLE_SPEC = {
  format: "9:16",
  fps: 60,
  style: {
    rife: true,
    size: "max",
    mask: "phone",
    motion: "handheld",
    transition: "drag",
    bgColor: "#000000",
    person: { height: 0.575, side: "right" },
    captions: {
      on: true,
      style: "box",
      size: 58,
      font: "tiktok",
      spacing: 1.07,
      radius: 13,
      lines: 2,
      maxWords: 7,
      maxChars: 22,
    },
    audio: {
      room: "room",
      loudness: -14,
      music: null,
      musicVolume: -17,
      musicStart: 0,
      pitch: "keep",
      roomSize: null,
      roomWet: null,
      roomSeed: 5,
      eqTilt: 0,
      pitchShift: 0,
      sfx: { on: false, volume: -12, seed: 1, kinds: ["whoosh", "pop", "riser"] },
    },
  },
  scenes: [
    {
      clip: "aCLIPID00001",
      background: "aIMAGEID0001",
      side: null,
      height: null,
      nudge: { x: 0, y: 0 },
      rot: 0,
      bg: { x: 0.5, y: 0.5, zoom: 1 },
      trim: { start: 0, end: null },
      speed: 1,
      crop: { l: 0, t: 0, r: 0, b: 0 },
      capPos: null,
      captions: null,
      keys: [],
    },
    {
      clip: "aCLIPID00002",
      background: "aIMAGEID0002",
      side: "left",
      height: null,
      nudge: { x: 0, y: 0 },
      rot: -4,
      bg: { x: 0.5, y: 0.3, zoom: 0.6 },
      trim: { start: 1.2, end: 9.5 },
      speed: 1.2,
      crop: { l: 0.1, t: 0, r: 0, b: 0.15 },
      capPos: { x: 0.5, y: 0.3 },
      captions: [
        { text: "The store quietly changed", s: 0, e: 1.4 },
        { text: "the membership rules", s: 1.4, e: 2.9 },
      ],
      keys: [
        { t: 2.5, x: 0.2, y: -0.1, h: 0.7, ease: "drag" },
        { t: 5, x: 0, y: 0, h: 0.575, r: 3, ease: "smooth" },
      ],
    },
    {
      clip: null,
      background: "aIMAGEID0003",
      dur: 2.5,
      captions: [{ text: "Link in bio", s: 0.2, e: 2.5 }],
      texts: [{ text: "STORE\nHACK", x: 0.5, y: 0.2, s: 0, e: null, size: 110, style: "dark", font: null, rot: -4 }],
    },
  ],
};
const HELP = {
  about:
    "Green Screen: talking-head videos. Upload clips (a person talking) and backgrounds (images or videos); a project is a list of scenes (clip + background; a scene without a clip shows only the background and captions). The render node cuts the person out (RVM), makes the clip 60 fps (RIFE), puts them over the background with a phone-style mask, hand-held motion, an awkward finger drag when they change side, keyframed moves/resizes, Instagram/TikTok-style stepped captions from the transcript, and small-room sound.",
  base: "the address of this Worker (paths below and the media/download links in answers are relative to it)",
  auth: "Authorization: Bearer <agent token gsa_…>. Optional X-Agent-Name: <your name> (shown as the author). The browser signs in with HTTP Basic (user admin).",
  cli: "`greenscreen help | example | upload FILE|URL… | make NAME --scene CLIP[:BG[:SIDE]]… [--render final --out x.mp4] | get P | put P spec.json | patch P '{json}' | render P [--quality preview] [--out x.mp4] | list | assets | jobs | job J | download J out.mp4`",
  flow: [
    "1. Upload: POST /api/assets?name=clip.mp4 (raw body, up to 95 MB), POST /api/assets/from-url {url, name?}, or multipart for big files (POST /api/uploads -> PUT parts -> POST complete).",
    "2. Wait until each asset's status is 'ready' (GET /api/assets/<id>, poll every few seconds): videos get a 60 fps clip, a matte, a cutout frame, a transcript (words) and an editor playback file; images get a normalised JPEG. A 15 s clip takes about 30 s.",
    "3. POST /api/projects {name, spec} (spec: see `spec` and `example_spec`). Change it with PATCH /api/projects/<id> (partial, deep-merged) or PUT (whole spec + rev).",
    "4. POST /api/projects/<id>/render {quality: 'final'|'preview'} -> {job}. Poll GET /api/jobs/<id> until status 'done' (or 'failed': see error), then GET /api/jobs/<id>/download for the MP4. A 30 s final takes about 40 s; preview = half size, 30 fps, faster.",
  ],
  endpoints: {
    "GET /api/help": "this document",
    "GET /api/me": "who you are",
    "GET /api/assets?kind=video|image|audio":
      "library, newest first: up to 2000 per kind (no kind = every kind, each with its own 2000)",
    "GET /api/assets?ids=a1,a2": "those assets only (up to 200 ids, deleted ones left out)",
    "POST /api/assets?name=N":
      "upload one file (raw body, Content-Type = the file's type) -> {asset}; prepared automatically",
    "POST /api/assets/from-url":
      "{url, name?}: copy a public https file (not a web page: download TikTok/IG videos first) -> {asset}",
    "GET /api/assets/<id>":
      "one asset: status (uploading|queued|preparing|ready|failed), progress, kind, meta {w, h, duration, fps, audio}, words [{w, s, e}], url, thumb, image, cutout, play",
    "PATCH /api/assets/<id>": "{name}",
    "POST /api/assets/<id>/prepare": "prepare again (e.g. after a failure)",
    "DELETE /api/assets/<id>": "remove from the library",
    "POST /api/uploads":
      "{name, type, size}: start a multipart upload (files over 95 MB) -> {upload_id, key, part_size, asset_id}",
    "PUT /api/uploads/<upload_id>/<n>?key=K": "part n (1..), raw body of part_size bytes (last part smaller) -> {etag}",
    "POST /api/uploads/<upload_id>/complete": "{key, parts: [{part, etag}]} -> {asset}",
    "POST /api/uploads/<upload_id>/abort": "{key}: cancel",
    "POST /api/projects/<id>/slideshow":
      "{rev, slides?: [{id, headline, detail?, side?, fraction?}]} creates a linked 4:5 slideshow with one still per scene (2–10), writing short copy automatically unless supplied. Export produces a 9:16 MP4 and result.slide_keys in order. GET /api/jobs/<id>/slides downloads the JPEGs as a ZIP.",
    "GET /api/projects":
      "projects (newest first), archived ones too: archived_at set = archived (the UI shows them under Archived)",
    "POST /api/projects": "{name, spec?, folder? (folder id)} -> {project: {id, name, rev, spec}}",
    "GET /api/projects/<id>": "{project, assets (the ones it uses), jobs}",
    "PATCH /api/projects/<id>":
      'partial change, deep-merged into the current spec: {name?, format?, fps?, style?: {...}, scenes?: {\'<0-based index or scene id>\': {...} | null (= delete)}, addScenes?: [scene, ...], rev? (only checked when given)}. Objects merge key by key; arrays (keys, captions) and values replace. Example: {"scenes": {"1": {"keys": [{"t": 2, "x": 0.2, "y": 0, "h": 0.7, "ease": "drag"}]}}}',
    "PUT /api/projects/<id>":
      "{spec?, name?, rev}: replace the whole spec (rev = the rev you read; 409 when it changed)",
    "DELETE /api/projects/<id>": "remove",
    ...FOLDERS_HELP,
    ...ORGANISE_HELP,
    "POST /api/projects/<id>/render":
      "{quality: final|preview} -> {job} (a queued job of the same quality is replaced)",
    "GET /api/jobs/<id>":
      "status (queued|running|done|failed|cancelled), progress 0..1, message, error, result {width, height, fps, duration, size, filename}, video, poster, download",
    "POST /api/jobs/<id>/cancel": "cancel a queued or running job",
    "GET /api/jobs/<id>/download": "the MP4 as an attachment (named after the project, or by the render node)",
    "GET /api/jobs?project=<id>": "recent jobs",
    "GET /media/<key>": "a stored file (Range supported)",
  },
  spec: {
    format: "9:16 (default) | 1:1 | 4:5 | 16:9 (1080 wide; 16:9 = 1920x1080)",
    fps: "60 (default) | 30",
    style: {
      rife: "true (default): make the clip 60 fps with RIFE; false: repeat frames",
      size: "final export quality: max (default: 1080 wide, x264 crf 17, ~35 MB/min) | small (720 wide, crf 23, ~10 MB/min, for downloads). Sends to the publisher always use max",
      mask: "clean | phone (default: soft phone-app halo) | sloppy (blobby, laggy)",
      motion: "none | handheld (default) | shaky",
      transition: "drag (default: awkward finger drag when the person changes side between scenes) | cut",
      bgColor:
        "#rrggbb behind a background smaller than the frame, or when a scene has no background (default #000000)",
      person: "{height: share of frame height (0.575), side: right (default)|left|center}",
      captions:
        "{on (true), style: box (black on white, default)|dark|outline|none, size: px at 1080 wide (58), font: tiktok (TikTok Sans SemiBold, default)|igsans (Instagram Sans Medium)|ig (DM Sans)|sf|sf-bold|sf-heavy, spacing: row pitch x font size (1.07), radius: corner radius px at 1080 wide, 0 = square (13), lines: rows per caption 1..3 (1), maxWords: words per caption (4), maxChars: characters per row (20)}. Boxes are stepped per row like Instagram/TikTok.",
      audio:
        "{room: off|room (default)|strong, loudness: LUFS (-14), music: asset id|null, musicVolume: dB (-17), musicStart: seconds into the track (0; fades in when > 0), pitch: keep (default: scene speed keeps the voice pitch)|follow (tape: faster = higher), roomSize: reverb time s 0.2..1.2|null (preset), roomWet: room amount 0..1.2|null (preset), roomSeed: shape of the room (5), eqTilt: voice brightness dB -6..6 (0), pitchShift: voice pitch in semitones -2..2 at the same speed, formants kept (0), sfx: {on (false), volume: dB (-12), seed: another variant of every sound (1), kinds: [whoosh (scene changes), pop (a text appears), riser (into the last scene, 3+ scenes), hit (video start)] (whoosh,pop,riser)}}. Sound effects are made in code, no samples.",
    },
    scene: {
      clip: "asset id of the talking video | null (= no person: the background and captions only, for dur seconds, silent; type the captions in `captions`)",
      dur: "scene length in seconds when clip is null (0.5..60, default 3); ignored when there is a clip",
      background: "asset id (image or video) | null (= bgColor)",
      side: "right|left|center | null (= style.person.side)",
      layout:
        "how the talking clip is shown: missing = green screen (cut out over the background) | mix (green screen, but the clip alone fills the frame during solo) | full (the clip fills the frame in its own room; background unused) | photo (the background fills the frame, only the voice is heard) | card (full + the background as a small rounded picture)",
      solo: "mix: {s, e} scene seconds the clip fills the frame; default the first 3.5 s",
      frame:
        "mix, full and card: {x, y: 0..1 focus, zoom: 1..3, cuts: [{t, zoom}] = zoom cuts at scene second t}; default {0.5, 0.35, 1, []}. side, height, nudge, rot, crop and keys only work in green screen",
      card: "card: {x, y: centre, w, h: shares of the frame, s, e|null: scene seconds it shows}; default {0.45, 0.755, 0.62, 0.19, 0, null}",
      height: "person height, share of the frame height | null (= style.person.height)",
      nudge: "{x, y}: extra offset, share of the frame width/height",
      rot: "rotation in degrees, -30..30 (+ = clockwise, turns about the centre of the visible clip); default 0",
      bg: "{x, y: 0..1 crop focus (or position when smaller: 0 = left/top, 1 = right/bottom), zoom: 0.1..4 (1 = fills the frame, < 1 = smaller with bgColor around it)}",
      trim: "{start, end|null}: seconds in the clip",
      speakerAdjust:
        "clip colour before compositing, including full-frame footage {brightness, contrast, saturation, warmth, tint, highlights, shadows: -100..100}. Default 0. Blur and vignette are background only.",
      adjust:
        "background adjustments {brightness, contrast, saturation, warmth, tint, highlights, shadows: -100..100, blur, vignette: 0..100}; all 0 (default) = the image as is. Same maths in the editor and the render (src/lib/adjust.ts = render/adjust.py)",
      enter:
        "entry effect at the start of the scene: none (default)|zoom (0.3 s punch-in)|whip (0.25 s side slide + blur)|shake (0.4 s)|flash (0.25 s white)|blur (0.35 s)|glitch (0.23 s RGB split)",
      speed:
        "clip playback speed 0.5..2 (default 1; the voice keeps its pitch unless style.audio.pitch = follow). Scene length = (trim end - start) / speed; captions, keys and texts are in scene time",
      mirror: "true flips only the speaker video horizontally before cropping, including full-frame sections",
      crop: "{l, t, r, b}: share of the clip cut off each edge (0..0.45); the rest stays in place, hard edges",
      capPos: "{x, y} caption centre for this scene, share of the frame | null (= the middle)",
      captions: "null (automatic from the transcript) | [{text, s, e}] seconds in the scene (after trim)",
      texts:
        "text on the screen (not captions), drawn above the captions: [{id?, text (\\n = new row), x, y: centre, share of the frame (0..1), s, e|null: seconds in the scene (null = to the end), size: font px at 1080 wide (16..240, default 72), style: box|dark|outline, font: tiktok|igsans|ig|sf|sf-bold|sf-heavy|null (= the captions font), rot: degrees -45..45}] (up to 20)",
      keys: "keyframes [{t, x, y, h, r?, ease}]: at scene time t the person is at nudge (x, y) with height h and rotation r (degrees; missing = the rotation before). The move ends at t and lasts 0.92 s (ease drag: awkward finger drag with lift/tilt), 0.6 s (smooth) or 0 (jump). Before the first key the scene's nudge/height apply.",
    },
  },
  example_spec: EXAMPLE_SPEC,
  notes: [
    "Everything is optional in a spec: missing fields get the defaults above (POST /api/projects {name, spec: {scenes: [{clip, background}]}} is enough).",
    "Asset ids look like a + 11 characters; project ids p + 9; job ids j + 11.",
    "Renders run on your own render node; while it is offline, jobs wait in the queue and start when it is back.",
  ],
};
async function media(req: Request, env: Env, key: string, download = "") {
  const range = req.headers.get("range");
  const head = await env.MEDIA.head(key);
  if (!head) return err("not found", 404);
  const size = head.size;
  let start = 0,
    end = size - 1,
    partial = false;
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    } else {
      start = Math.max(0, size - Number(m[2]));
    }
    if (start > end || start >= size)
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    partial = true;
  }
  const o = await env.MEDIA.get(key, partial ? { range: { offset: start, length: end - start + 1 } } : undefined);
  if (!o) return err("not found", 404);
  const h = new Headers({
    "content-type": head.httpMetadata?.contentType || "application/octet-stream",
    "accept-ranges": "bytes",
    "content-length": String(end - start + 1),
    "cache-control":
      key.startsWith("out/") || key.startsWith("der/")
        ? "private, max-age=86400"
        : "private, max-age=31536000, immutable",
  });
  if (partial) h.set("content-range", `bytes ${start}-${end}/${size}`);
  if (download) h.set("content-disposition", `attachment; filename="${download}"`);
  return new Response(o.body, { status: partial ? 206 : 200, headers: h });
}
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === "/health") return new Response("ok");
    if (p === "/robots.txt")
      return new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain" } });
    if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 308);
    }
    const auth = req.headers.get("authorization") || "";
    const agentName = (req.headers.get("x-agent-name") || "").replace(/[^\w .@-]/g, "").slice(0, 60);
    let who: Who | null = null;
    if (auth.startsWith("Bearer gsw_")) {
      const name = await tokenName(env.WORKER_TOKENS, auth.slice(7).trim(), "gsw");
      if (name) who = { email: `worker:${name}`, name, agent: true, worker: true };
    } else if (auth.startsWith("Bearer gsa_")) {
      const name = await tokenName(env.AGENT_TOKENS, auth.slice(7).trim(), "gsa");
      if (name)
        who = {
          email: `agent:${name}`,
          name: agentName && agentName !== name ? `${name}:${agentName}` : name,
          agent: true,
          worker: false,
        };
    } else if (await basicAuth(auth, env.ADMIN_PASSWORD))
      who = { email: ADMIN_USER, name: "Admin", agent: false, worker: false };
    if (!who) return signIn(req, env, p.startsWith("/api/") || p.startsWith("/media/"));
    if (!who.agent && req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req))
      return err("cross-site request blocked", 403);
    if (who.worker && !(p.startsWith("/api/worker/") || p.startsWith("/api/uploads") || p.startsWith("/media/")))
      return err("render-node token: worker endpoints only", 403);
    const mk = p.match(/^\/media\/((?:src|der|out)\/[A-Za-z0-9_./-]{3,120})$/);
    if (mk && !mk[1].includes("..")) return media(req, env, mk[1]);
    if (p.startsWith("/api/")) {
      try {
        if (p.startsWith("/api/worker/"))
          return who.worker ? await workerApi(req, env, url, p, who) : err("render-node token needed", 403);
        return await api(req, env, url, p, who, ctx);
      } catch (e) {
        console.error(e);
        return err(`server error: ${(e as Error).message}`, 500);
      }
    }
    const res = await env.ASSETS.fetch(req);
    const isAsset = p.startsWith("/assets/") || p.startsWith("/fonts/");
    if (isAsset && (res.headers.get("content-type") || "").includes("text/html"))
      return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
    const out = new Response(res.body, res);
    out.headers.set("x-robots-tag", "noindex, nofollow");
    out.headers.set("x-frame-options", "DENY");
    out.headers.set("referrer-policy", "same-origin");
    out.headers.set(
      "cache-control",
      p.startsWith("/assets/")
        ? "private, max-age=31536000, immutable"
        : p.startsWith("/fonts/")
          ? "private, max-age=604800"
          : "no-cache",
    );
    return out;
  },
  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(describePending(env));
    ctx.waitUntil(plansCron(env, { newAsset, queuePrepare }));
    ctx.waitUntil(publisherCron(env));
    ctx.waitUntil(similarCron(env));
  },
};
function deepMerge(a: any, b: any): any {
  if (!b || typeof b !== "object" || Array.isArray(b) || !a || typeof a !== "object" || Array.isArray(a)) return b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = deepMerge(a[k], v);
  return out;
}
async function body<T = any>(req: Request): Promise<T> {
  return (await req.json().catch(() => ({}))) as T;
}
async function api(req: Request, env: Env, url: URL, p: string, who: Who, ctx: ExecutionContext): Promise<Response> {
  const m = req.method;
  if (p === "/api" || p === "/api/" || p === "/api/help")
    return json({
      ...HELP,
      planner: PLANS_HELP,
      avatars: AVATARS_HELP,
      accessories: ACCESSORIES_HELP,
      publisher: PUBLISHER_HELP,
      personas: PERSONAS_HELP,
      similar: SIMILAR_HELP,
    });
  if (p === "/api/me") return json({ email: who.email, name: who.name, agent: who.agent, features: features(env) });
  const si = await similarApi(req, env, url, p, who);
  if (si) return si;
  if (p === "/api/assets" && m === "GET") {
    const rows = await listAssetRows<AssetRow>(env.DB, url.searchParams);
    return json({ ok: true, assets: await withProgress(env, rows.map(assetOut)) });
  }
  if (p === "/api/assets" && m === "POST") {
    const len = Number(req.headers.get("content-length") || 0);
    if (!req.body || !len)
      return err("send the file as the raw body with a Content-Length (or use /api/uploads for big files)");
    if (len > MAX_SIMPLE) return err("over 95 MB: use the multipart upload (POST /api/uploads)", 413);
    const name = cleanName(url.searchParams.get("name") || "upload");
    const type = (req.headers.get("content-type") || "application/octet-stream").split(";")[0];
    const id = "a" + rid(11);
    const key = `src/${id}.${extFor(name, type)}`;
    await env.MEDIA.put(key, req.body, { httpMetadata: { contentType: type } });
    await newAsset(env, id, name, key, type, len, who.name);
    await queuePrepare(env, id, who.name);
    return json({ ok: true, asset: assetOut((await getAsset(env, id))!) });
  }
  if (p === "/api/assets/from-url" && m === "POST") {
    const b = await body<{
      url?: string;
      name?: string;
    }>(req);
    let u: URL;
    try {
      u = new URL(String(b.url || ""));
    } catch {
      return err("url: a public https link");
    }
    if (u.protocol !== "https:") return err("url: https only");
    const r = await fetch(u.toString(), {
      headers: { "user-agent": "Mozilla/5.0 (greenscreen importer)" },
      redirect: "follow",
    });
    if (!r.ok || !r.body) return err(`could not fetch the url (${r.status})`, 502);
    const type = (r.headers.get("content-type") || "application/octet-stream").split(";")[0];
    if (type.startsWith("text/html"))
      return err("that link is a web page, not a file (for TikTok/IG links download the video first)");
    const name = cleanName(b.name || decodeURIComponent(u.pathname.split("/").pop() || "") || "import");
    const id = "a" + rid(11);
    const key = `src/${id}.${extFor(name, type)}`;
    const len = Number(r.headers.get("content-length") || 0);
    let size = len;
    if (len) await env.MEDIA.put(key, r.body, { httpMetadata: { contentType: type } });
    else {
      const buf = await r.arrayBuffer();
      if (buf.byteLength > MAX_SIMPLE) return err("file too big for a link import without a size (over 95 MB)", 413);
      size = buf.byteLength;
      await env.MEDIA.put(key, buf, { httpMetadata: { contentType: type } });
    }
    await newAsset(env, id, name, key, type, size, who.name);
    await queuePrepare(env, id, who.name);
    return json({ ok: true, asset: assetOut((await getAsset(env, id))!) });
  }
  const am = p.match(/^\/api\/assets\/(a[a-z0-9]{11})(\/prepare)?$/);
  if (am) {
    const a = await getAsset(env, am[1]);
    if (!a) return err("asset not found", 404);
    if (am[2] && m === "POST") {
      await queuePrepare(env, a.id, who.name);
      return json({ ok: true, asset: assetOut((await getAsset(env, a.id))!) });
    }
    if (m === "GET") return json({ ok: true, asset: (await withProgress(env, [assetOut(a)]))[0] });
    if (m === "PATCH") {
      const b = await body<{
        name?: string;
      }>(req);
      if (b.name)
        await env.DB.prepare("UPDATE assets SET name=?, updated_at=? WHERE id=?")
          .bind(cleanName(b.name), now(), a.id)
          .run();
      return json({ ok: true, asset: assetOut((await getAsset(env, a.id))!) });
    }
    if (m === "DELETE") {
      await env.DB.prepare("UPDATE assets SET deleted_at=? WHERE id=?").bind(now(), a.id).run();
      return json({ ok: true });
    }
  }
  const up = await uploads(req, env, url, p, who);
  if (up) return up;
  const portrait = p.match(/^\/api\/avatars\/(v[a-z0-9]{11})\/portrait$/);
  if (portrait && m === "GET") {
    const avatar = await getAvatar(env, portrait[1]);
    const photo = avatar?.photo[0];
    const path = photo?.thumb || photo?.image || photo?.url;
    if (!path?.startsWith("/media/")) return err("No avatar photo", 404);
    const image = await media(req, env, path.slice(7));
    image.headers.set("cache-control", "private, max-age=300");
    return image;
  }
  const accessory = await accessoriesApi(req, env, p);
  if (accessory) return accessory;
  const av = await avatarsApi(req, env, p, who);
  if (av) return av;
  if (p.startsWith("/api/hooks/")) return hooksApi(req, env, p, who.name);
  if (m === "POST" && p === "/api/plans/brands/add") return attachUpload(req, env.DB);
  const photo = p.match(/^\/api\/plans\/brands\/describe\/(a[a-z0-9]{11})$/);
  if (m === "POST" && photo) return describePhoto(env, photo[1]);
  const pl = await plansApi(req, env, { newAsset, queuePrepare }, url, p, who);
  if (pl) return pl;
  const sent = await publisherApi(req, env, url, p, who, {
    defer: (task) => ctx.waitUntil(task),
    queueRender: async (pid, by) => {
      const row = await env.DB.prepare("SELECT * FROM projects WHERE id=? AND deleted_at IS NULL")
        .bind(pid)
        .first<ProjectRow>();
      return row ? queueRender(env, row, "final", by, true) : "project not found";
    },
  });
  if (sent) return sent;
  if (p.startsWith("/api/personas")) {
    const pe = await personasApi(req, env, p);
    if (pe) return pe;
  }
  const fo = await foldersApi(req, env, p, who);
  if (fo) return fo;
  const og = await organiseApi(req, env, p, who);
  if (og) return og;
  if (p === "/api/projects" && m === "GET") {
    const r = await env.DB.prepare(
      `SELECT p.id,p.name,p.folder_id,p.archived_at,p.rev,p.updated_at,p.updated_by,
      COALESCE(v.source_id,c.source_id,json_extract(l.data,'$.from'),json_extract(l.data,'$.hooks.source')) AS source_id,
      COALESCE(v.source_rev,c.source_rev) AS source_rev,
      CASE WHEN v.project_id IS NOT NULL THEN 'Variation' WHEN c.project_id IS NOT NULL THEN 'Copy'
        WHEN json_extract(l.data,'$.from') IS NOT NULL THEN 'Persona'
        WHEN json_extract(l.data,'$.hooks.source') IS NOT NULL THEN 'Hook' END AS source_kind,
      CASE WHEN json_valid(spec) THEN CASE WHEN json_extract(spec,'$.slideshow')=1 THEN 'slideshow' ELSE 'video' END END AS media_type,
      CASE WHEN json_valid(spec) THEN COALESCE(json_array_length(spec,'$.scenes'),0) ELSE 0 END AS scenes,
      CASE WHEN json_valid(spec) THEN COALESCE(json_extract(spec,'$.format'),'9:16') ELSE '9:16' END AS format
      FROM projects p
      LEFT JOIN project_variations v ON p.id=v.project_id
      LEFT JOIN project_copies c ON p.id=c.project_id
      LEFT JOIN hook_projects h ON p.id=h.project_id
      LEFT JOIN plans l ON l.id=COALESCE(h.plan_id,(SELECT id FROM plans WHERE project_id=p.id ORDER BY created_at DESC LIMIT 1))
      WHERE p.deleted_at IS NULL ORDER BY p.updated_at DESC`,
    ).all<{
      id: string;
    }>();
    const last = await env.DB.prepare(
      `SELECT j.id,j.kind,j.asset_id,j.project_id,j.project_rev,j.quality,j.status,j.progress,
      j.message,j.error,j.worker,j.attempts,j.created_by,j.created_at,j.started_at,j.finished_at,
      CASE WHEN json_valid(j.result) THEN json_remove(j.result,'$.captions') END AS result
      FROM jobs j JOIN (SELECT project_id, MAX(created_at) c FROM jobs WHERE kind='render' AND status='done' GROUP BY project_id) l
      ON l.project_id=j.project_id AND l.c=j.created_at WHERE j.kind='render' AND j.status='done'`,
    ).all<JobRow>();
    const sc = await scoresFor(
      env,
      last.results.map((j) => j.id),
    );
    const byP = new Map(last.results.map((j) => [j.project_id, { ...jobOut(j), similar: scoreOut(sc.get(j.id)) }]));
    const sends = await env.DB.prepare(
      `SELECT project_id id, MAX(CASE WHEN status='published' THEN 2 ELSE 1 END) s FROM publisher_sends
        WHERE status NOT IN ('cancelled','failed','expired','overflow') GROUP BY project_id`,
    ).all<{
      id: string;
      s: number;
    }>();
    const shared = new Map(sends.results.map((x) => [x.id, x.s]));
    const status = (id: string) => (["draft", "exported", "posted"] as const)[shared.get(id) || 0];
    const drafts = await draftPosters(
      env.DB,
      r.results.filter((x) => !byP.get(x.id)?.poster).map((x) => x.id),
    );
    return json({
      ok: true,
      projects: r.results.map((x) => ({
        ...x,
        draft_poster: drafts.get(x.id),
        status: status(x.id),
        last_render: byP.get(x.id) || null,
      })),
    });
  }
  if (p === "/api/projects" && m === "POST") {
    const b = await body<{
      name?: string;
      spec?: unknown;
      folder?: string | null;
    }>(req);
    const spec = b.spec ? normalizeSpec(b.spec) : newSpec();
    const id = "p" + rid(9);
    const name = cleanName(b.name || "Untitled").slice(0, 120);
    const folder =
      typeof b.folder === "string" &&
      /^f[a-z0-9]{9}$/.test(b.folder) &&
      (await env.DB.prepare("SELECT id FROM folders WHERE id=? AND deleted_at IS NULL").bind(b.folder).first())
        ? b.folder
        : null;
    await env.DB.prepare(
      "INSERT INTO projects (id, name, spec, rev, created_by, updated_by, created_at, updated_at, folder_id) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)",
    )
      .bind(id, name, JSON.stringify(spec), who.name, who.name, now(), now(), folder)
      .run();
    return json({
      ok: true,
      project: projOut((await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(id).first<ProjectRow>())!),
    });
  }
  const pm = p.match(/^\/api\/projects\/(p[a-z0-9]{9})(\/render|\/slideshow)?$/);
  if (pm) {
    if (pm[2] && m !== "POST") return err("POST required", 405);
    const row = await env.DB.prepare("SELECT * FROM projects WHERE id=? AND deleted_at IS NULL")
      .bind(pm[1])
      .first<ProjectRow>();
    if (!row) return err("project not found", 404);
    if (pm[2] === "/slideshow" && m === "POST") {
      try {
        const id = await convert(env, row, who.name, await body(req));
        return json({ ok: true, id }, 201);
      } catch (e) {
        return err((e as Error).message);
      }
    }
    if (pm[2] && m === "POST") return render(req, env, row, who);
    if (m === "GET") {
      const pr = projOut(row);
      const ids = specAssets(pr.spec);
      const assets = ids.length
        ? (
            await env.DB.prepare(`SELECT * FROM assets WHERE id IN (${ids.map(() => "?").join(",")})`)
              .bind(...ids)
              .all<AssetRow>()
          ).results.map(assetOut)
        : [];
      const jrows = (
        await env.DB.prepare("SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC LIMIT 20")
          .bind(row.id)
          .all<JobRow>()
      ).results;
      const sc = await scoresFor(
        env,
        jrows.map((j) => j.id),
      );
      const jobs = jrows.map((j) => ({ ...jobOut(j), similar: scoreOut(sc.get(j.id)) }));
      const plan = await planLink(env, row.id, pr.spec.scenes).catch(() => null);
      return json({ ok: true, project: pr, assets, jobs, plan, retakes: await sceneRetakes(env, row.id) });
    }
    if (m === "PUT") {
      const b = await body<{
        spec?: unknown;
        name?: string;
        rev?: number;
      }>(req);
      if (Number(b.rev) !== row.rev)
        return json({ ok: false, error: "changed somewhere else", project: projOut(row) }, 409);
      const spec = b.spec !== undefined ? normalizeSpec(b.spec) : normalizeSpec(parse(row.spec, {}));
      const name = b.name !== undefined ? cleanName(b.name).slice(0, 120) || "Untitled" : row.name;
      const r = await env.DB.prepare(
        "UPDATE projects SET spec=?, name=?, rev=rev+1, updated_by=?, updated_at=? WHERE id=? AND rev=?",
      )
        .bind(JSON.stringify(spec), name, who.name, now(), row.id, row.rev)
        .run();
      if (!r.meta.changes) return err("changed somewhere else", 409);
      return json({
        ok: true,
        project: projOut((await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(row.id).first<ProjectRow>())!),
      });
    }
    if (m === "PATCH") {
      const b = await body<{
        name?: string;
        rev?: number;
        format?: unknown;
        fps?: unknown;
        style?: unknown;
        scenes?: Record<string, unknown>;
        addScenes?: unknown[];
      }>(req);
      if (b.rev !== undefined && Number(b.rev) !== row.rev)
        return json({ ok: false, error: "changed somewhere else", project: projOut(row) }, 409);
      const cur = normalizeSpec(parse(row.spec, {})) as any;
      if (b.format !== undefined) cur.format = b.format;
      if (b.fps !== undefined) cur.fps = b.fps;
      if (b.style !== undefined) cur.style = deepMerge(cur.style, b.style);
      if (b.scenes && typeof b.scenes === "object") {
        const drop = new Set<number>();
        for (const [k, v] of Object.entries(b.scenes)) {
          const i = /^\d+$/.test(k) ? Number(k) : cur.scenes.findIndex((x: any) => x.id === k);
          if (i < 0 || i >= cur.scenes.length)
            return err(`scenes.${k}: no such scene (0-based index or scene id; there are ${cur.scenes.length})`);
          if (v === null) drop.add(i);
          else cur.scenes[i] = deepMerge(cur.scenes[i], v);
        }
        cur.scenes = cur.scenes.filter((_: unknown, i: number) => !drop.has(i));
      }
      if (Array.isArray(b.addScenes)) cur.scenes.push(...b.addScenes);
      const spec = normalizeSpec(cur);
      const name = b.name !== undefined ? cleanName(b.name).slice(0, 120) || "Untitled" : row.name;
      const r = await env.DB.prepare(
        "UPDATE projects SET spec=?, name=?, rev=rev+1, updated_by=?, updated_at=? WHERE id=? AND rev=?",
      )
        .bind(JSON.stringify(spec), name, who.name, now(), row.id, row.rev)
        .run();
      if (!r.meta.changes) return err("changed somewhere else, try again", 409);
      return json({
        ok: true,
        project: projOut((await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(row.id).first<ProjectRow>())!),
      });
    }
    if (m === "DELETE") {
      await env.DB.prepare("UPDATE projects SET deleted_at=? WHERE id=?").bind(now(), row.id).run();
      return json({ ok: true });
    }
  }
  if (p === "/api/jobs" && m === "GET") {
    const pid = url.searchParams.get("project");
    const q = pid
      ? env.DB.prepare("SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC LIMIT 50").bind(pid)
      : env.DB.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 100");
    return json({ ok: true, jobs: (await q.all<JobRow>()).results.map(jobOut) });
  }
  const jm = p.match(/^\/api\/jobs\/(j[a-z0-9]{11})(\/cancel|\/download|\/slides)?$/);
  if (jm) {
    const j = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(jm[1]).first<JobRow>();
    if (!j) return err("job not found", 404);
    if (!jm[2] && m === "GET") return json({ ok: true, job: jobOut(j) });
    if (jm[2] === "/cancel" && m === "POST") {
      if (j.status === "queued" || j.status === "running")
        await env.DB.prepare("UPDATE jobs SET status='cancelled', finished_at=? WHERE id=?").bind(now(), j.id).run();
      return json({ ok: true });
    }
    if (jm[2] === "/slides" && m === "GET") {
      const r = parse<{
        slides_zip?: string;
      }>(j.result, {});
      if (!r.slides_zip) return err("No slideshow export yet", 404);
      return media(req, env, r.slides_zip, `slides-${j.id}.zip`);
    }
    if (jm[2] === "/download" && m === "GET") {
      const r = parse<{
        output_key?: string;
        filename?: string;
      } | null>(j.result, null);
      if (!r?.output_key) return err("no video yet", 404);
      if (r.filename && /^[\w.-]{1,80}$/.test(r.filename)) return media(req, env, r.output_key, r.filename);
      const proj = j.project_id
        ? await env.DB.prepare("SELECT name FROM projects WHERE id=?").bind(j.project_id).first<{
            name: string;
          }>()
        : null;
      const base =
        (proj?.name || "greenscreen")
          .replace(/[^\w .-]+/g, "")
          .trim()
          .replace(/\s+/g, "-")
          .slice(0, 60) || "greenscreen";
      return media(req, env, r.output_key, `${base}${j.quality === "preview" ? "-preview" : ""}.mp4`);
    }
  }
  return err("not found", 404);
}
async function render(req: Request, env: Env, row: ProjectRow, who: Who) {
  const b = await body<{
    quality?: string;
    rev?: number;
  }>(req);
  if (b.rev !== undefined && b.rev !== row.rev) return err("The project changed before rendering.", 409);
  const out = await queueRender(env, row, b.quality === "preview" ? "preview" : "final", who.name);
  return typeof out === "string" ? err(out) : json({ ok: true, job: jobOut(out) });
}
async function queueRender(
  env: Env,
  row: ProjectRow,
  quality: "preview" | "final",
  by: string,
  max = false,
): Promise<JobRow | string> {
  const prepared = await prepareRender(env, row, quality, by, max);
  if (typeof prepared === "string") return prepared;
  await env.DB.batch(prepared.statements);
  return (await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(prepared.id).first<JobRow>())!;
}
async function prepareRender(env: Env, row: ProjectRow, quality: "preview" | "final", by: string, max = false) {
  const spec = normalizeSpec(parse(row.spec, {}));
  if (max) spec.style.size = "max";
  if (!spec.scenes.length) return "the project has no scenes";
  if (spec.slideshow && (spec.scenes.length < 2 || spec.scenes.length > 10 || spec.scenes.some((s) => !s.slide)))
    return "A slideshow needs 2–10 slides with saved layouts.";
  const ids = specAssets(spec);
  const rows = ids.length
    ? (
        await env.DB.prepare(
          `SELECT * FROM assets WHERE id IN (${ids.map(() => "?").join(",")}) AND deleted_at IS NULL`,
        )
          .bind(...ids)
          .all<AssetRow>()
      ).results
    : [];
  const byId = new Map(rows.map((a) => [a.id, a]));
  for (const [i, sc] of spec.scenes.entries()) {
    const c = sc.clip ? byId.get(sc.clip) : null;
    if (sc.clip && !c) return `scene ${i + 1}: the talking clip is gone`;
    if (c && c.status === "failed") return `scene ${i + 1}: the clip failed to prepare (${c.error || "error"})`;
    if (c && c.status === "ready" && c.kind !== "video") return `scene ${i + 1}: the clip is not a video`;
    if (sc.background && !byId.get(sc.background)) return `scene ${i + 1}: the background is gone`;
  }
  const params = renderParams(spec);
  const id = "j" + rid(11);
  return {
    id,
    statements: [
      env.DB.prepare(
        "UPDATE jobs SET status='cancelled', finished_at=? WHERE project_id=? AND kind='render' AND quality=? AND status='queued' AND project_rev<=? AND COALESCE(json_extract(spec,'$.style.size'),'max')=?",
      ).bind(now(), row.id, quality, row.rev, spec.style.size),
      env.DB.prepare(
        "INSERT INTO jobs (id, kind, project_id, project_rev, spec, quality, created_by, created_at, params) VALUES (?, 'render', ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, row.id, row.rev, JSON.stringify(spec), quality, by, now(), params),
    ],
  };
}
async function uploads(req: Request, env: Env, url: URL, p: string, who: Who): Promise<Response | null> {
  const m = req.method;
  if (p === "/api/uploads" && m === "POST") {
    const b = await body<{
      name?: string;
      type?: string;
      size?: number;
      key?: string;
    }>(req);
    const type = String(b.type || "application/octet-stream").split(";")[0];
    let key: string,
      assetId: string | null = null;
    if (who.worker) {
      if (!/^(der|out)\/[A-Za-z0-9_./-]{3,120}$/.test(String(b.key || "")) || String(b.key).includes(".."))
        return err("key: der/… or out/…");
      key = String(b.key);
    } else {
      assetId = "a" + rid(11);
      const name = cleanName(b.name || "upload");
      key = `src/${assetId}.${extFor(name, type)}`;
      await newAsset(env, assetId, name, key, type, Number(b.size) || 0, who.name);
    }
    const mp = await env.MEDIA.createMultipartUpload(key, { httpMetadata: { contentType: type } });
    await env.DB.prepare("INSERT INTO uploads (id, key, asset_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(mp.uploadId, key, assetId, who.name, now())
      .run();
    return json({ ok: true, upload_id: mp.uploadId, key, part_size: PART, asset_id: assetId });
  }
  const um = p.match(/^\/api\/uploads\/([^/]{8,400})\/(\d{1,5}|complete|abort)$/);
  if (!um) return null;
  const upId = decodeURIComponent(um[1]);
  const row = await env.DB.prepare("SELECT * FROM uploads WHERE id=?").bind(upId).first<{
    id: string;
    key: string;
    asset_id: string | null;
  }>();
  if (!row) return err("upload not found", 404);
  const mp = env.MEDIA.resumeMultipartUpload(row.key, row.id);
  if (/^\d+$/.test(um[2]) && m === "PUT") {
    const n = Number(um[2]);
    if (n < 1 || n > 10000) return err("part 1..10000");
    const len = Number(req.headers.get("content-length") || 0);
    if (!req.body || !len) return err("part body with Content-Length");
    const part = await mp.uploadPart(n, req.body);
    return json({ ok: true, part: n, etag: part.etag });
  }
  if (um[2] === "complete" && m === "POST") {
    const b = await body<{
      parts?: {
        part: number;
        etag: string;
      }[];
    }>(req);
    const parts = (b.parts || [])
      .map((x) => ({ partNumber: Number(x.part), etag: String(x.etag) }))
      .sort((a, c) => a.partNumber - c.partNumber);
    if (!parts.length) return err("parts: [{part, etag}]");
    const obj = await mp.complete(parts);
    await env.DB.prepare("DELETE FROM uploads WHERE id=?").bind(row.id).run();
    if (row.asset_id) {
      await env.DB.prepare("UPDATE assets SET size=?, updated_at=? WHERE id=?")
        .bind(obj.size, now(), row.asset_id)
        .run();
      await queuePrepare(env, row.asset_id, who.name);
      return json({ ok: true, asset: assetOut((await getAsset(env, row.asset_id))!) });
    }
    return json({ ok: true, key: row.key, size: obj.size });
  }
  if (um[2] === "abort" && m === "POST") {
    await mp.abort().catch(() => {});
    await env.DB.prepare("DELETE FROM uploads WHERE id=?").bind(row.id).run();
    if (row.asset_id) await env.DB.prepare("UPDATE assets SET deleted_at=? WHERE id=?").bind(now(), row.asset_id).run();
    return json({ ok: true });
  }
  return err("not found", 404);
}
async function workerApi(req: Request, env: Env, url: URL, p: string, who: Who): Promise<Response> {
  const m = req.method;
  if (p === "/api/worker/claim" && m === "POST") {
    const claim = await body<{
      slides?: boolean;
      sf?: boolean;
    }>(req);
    const slides = claim?.slides === true;
    const sf = claim?.sf !== false;
    await env.DB.prepare(
      "UPDATE jobs SET status='queued', worker=NULL WHERE status='running' AND heartbeat_at < ? AND attempts < 3",
    )
      .bind(now() - STALE_MS)
      .run();
    await env.DB.prepare(
      "UPDATE jobs SET status='failed', error='render node stopped answering', finished_at=? WHERE status='running' AND heartbeat_at < ? AND attempts >= 3",
    )
      .bind(now(), now() - STALE_MS)
      .run();
    for (let tries = 0; tries < 3; tries++) {
      const j = await env.DB.prepare(
        `SELECT * FROM jobs WHERE status='queued'
        AND (kind='prepare' OR (
          (?=1 OR COALESCE(json_extract(spec,'$.slideshow'),0)=0)
          AND (?=1 OR COALESCE(json_extract(params,'$.needsSF'),0)=0)
          AND COALESCE(json_extract(params,'$.retryAt'),0) <= ?
          AND (COALESCE(json_extract(params,'$.previous'), '')<>? OR json_extract(params,'$.needsSF')=1
               OR json_extract(params,'$.retryAt')<=?)
        ))
        ORDER BY CASE kind WHEN 'prepare' THEN 0 ELSE 1 END, CASE quality WHEN 'preview' THEN 0 ELSE 1 END, created_at LIMIT 1`,
      )
        .bind(slides ? 1 : 0, sf ? 1 : 0, now(), who.name, now() - 30000)
        .first<JobRow>();
      if (!j) return json({ ok: true, job: null });
      const r = await env.DB.prepare(
        "UPDATE jobs SET status='running', worker=?, attempts=attempts+1, started_at=?, heartbeat_at=?, progress=0, error=NULL, message='starting' WHERE id=? AND status='queued' AND attempts=?",
      )
        .bind(who.name, now(), now(), j.id, j.attempts)
        .run();
      if (!r.meta.changes) continue;
      if (j.kind === "prepare") {
        const a = await getAsset(env, j.asset_id || "");
        if (!a) {
          await env.DB.prepare("UPDATE jobs SET status='cancelled', finished_at=? WHERE id=?").bind(now(), j.id).run();
          continue;
        }
        await env.DB.prepare("UPDATE assets SET status='preparing', updated_at=? WHERE id=?").bind(now(), a.id).run();
        return json({
          ok: true,
          job: {
            id: j.id,
            kind: j.kind,
            params: parse(j.params, {}),
            asset: { id: a.id, key: a.key, size: a.size, name: a.name, type: a.type },
          },
        });
      }
      const spec = normalizeSpec(parse(j.spec, {}));
      const ids = specAssets(spec);
      const rows = ids.length
        ? (
            await env.DB.prepare(`SELECT * FROM assets WHERE id IN (${ids.map(() => "?").join(",")})`)
              .bind(...ids)
              .all<AssetRow>()
          ).results
        : [];
      const assets = Object.fromEntries(
        rows.map((a) => [a.id, { id: a.id, key: a.key, size: a.size, kind: a.kind, meta: parse(a.meta, {}) }]),
      );
      return json({
        ok: true,
        job: {
          id: j.id,
          kind: j.kind,
          quality: j.quality,
          project: { id: j.project_id, rev: j.project_rev, spec },
          assets,
        },
      });
    }
    return json({ ok: true, job: null });
  }
  if (p === "/api/worker/files" && m === "PUT") {
    const key = url.searchParams.get("key") || "";
    if (!/^(der|out)\/[A-Za-z0-9_./-]{3,120}$/.test(key) || key.includes("..")) return err("key: der/… or out/…");
    const len = Number(req.headers.get("content-length") || 0);
    if (!req.body || !len) return err("body with Content-Length");
    await env.MEDIA.put(key, req.body, {
      httpMetadata: { contentType: (req.headers.get("content-type") || "application/octet-stream").split(";")[0] },
    });
    return json({ ok: true, key });
  }
  const jm = p.match(/^\/api\/worker\/jobs\/(j[a-z0-9]{11})\/(progress|done)$/);
  if (jm && m === "POST") {
    const j = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(jm[1]).first<JobRow>();
    if (!j) return err("job not found", 404);
    const b = await body<any>(req);
    if (j.status !== "running" || j.worker !== who.name) return json({ ok: true, cancelled: true });
    const owner = [j.id, who.name, j.attempts] as const;
    if (jm[2] === "progress") {
      await env.DB.prepare(
        "UPDATE jobs SET progress=?, message=?, heartbeat_at=? WHERE id=? AND status='running' AND worker=? AND attempts=?",
      )
        .bind(Number(b.progress) || 0, String(b.message || "").slice(0, 200), now(), ...owner)
        .run();
      return json({ ok: true });
    }
    if (b.ok) {
      const result =
        j.kind === "render"
          ? JSON.stringify({ ...(b.result || {}), seconds: b.seconds })
          : JSON.stringify({ seconds: b.seconds });
      const done = await env.DB.prepare(
        "UPDATE jobs SET status='done', error=NULL, progress=1, message='done', result=?, finished_at=? WHERE id=? AND status='running' AND worker=? AND attempts=?",
      )
        .bind(result, now(), ...owner)
        .run();
      if (!done.meta.changes) return json({ ok: true, cancelled: true });
      if (j.kind === "prepare" && j.asset_id && b.asset) {
        const a = await getAsset(env, j.asset_id);
        if (a) {
          const meta = { ...parse<Record<string, unknown>>(a.meta, {}), ...(b.asset.meta || {}) };
          await env.DB.prepare("UPDATE assets SET kind=?, status='ready', error=NULL, meta=?, updated_at=? WHERE id=?")
            .bind(String(b.asset.kind || a.kind), JSON.stringify(meta), now(), a.id)
            .run();
        }
      }
    } else {
      const e = String(b.error || "failed").slice(0, 1500);
      if (j.kind === "render" && j.attempts < 3) {
        const params = {
          ...parse<Record<string, unknown>>(j.params, {}),
          previous: who.name,
          retryAt: now() + (j.attempts === 1 ? 15000 : 60000),
        };
        const message = `Render attempt ${j.attempts + 1} of 3 queued after ${who.name} failed: ${e.slice(0, 160)}`;
        await env.DB.prepare(
          `UPDATE jobs SET status='queued', worker=NULL, progress=0, message=?, params=?, error=NULL,
          heartbeat_at=NULL WHERE id=? AND status='running' AND worker=? AND attempts=?`,
        )
          .bind(message, JSON.stringify(params), ...owner)
          .run();
        return json({ ok: true });
      }
      const failed = await env.DB.prepare(
        "UPDATE jobs SET status='failed', error=?, finished_at=? WHERE id=? AND status='running' AND worker=? AND attempts=?",
      )
        .bind(e, now(), ...owner)
        .run();
      if (!failed.meta.changes) return json({ ok: true, cancelled: true });
      if (j.kind === "prepare" && j.asset_id)
        await env.DB.prepare("UPDATE assets SET status='failed', error=?, updated_at=? WHERE id=?")
          .bind(e, now(), j.asset_id)
          .run();
    }
    return json({ ok: true });
  }
  return err("not found", 404);
}
