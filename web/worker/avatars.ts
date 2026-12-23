export interface AvEnv {
  DB: D1Database;
}
interface Who {
  name: string;
}
interface AvRow {
  id: string;
  name: string;
  note: string;
  video_prompt: string;
  photos: string;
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
  type: string;
  status: string;
  meta: string;
}
export interface AvatarPhoto {
  id: string;
  name: string;
  status: string;
  url: string;
  thumb: string | null;
  image: string | null;
}
export interface AvatarOut {
  id: string;
  name: string;
  note: string;
  videoPrompt: string;
  photos: string[];
  photo: AvatarPhoto[];
  created_by: string;
  updated_at: number;
  created_at: number;
}
export const MAX_PHOTOS = 10;
const now = () => Date.now();
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const err = (error: string, status = 400) => json({ ok: false, error }, status);
const parse = <T>(s: string | null, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};
const rid = () => {
  const a = "abcdefghijklmnopqrstuvwxyz0123456789";
  return "v" + [...crypto.getRandomValues(new Uint8Array(11))].map((x) => a[x % 36]).join("");
};
const isImage = (a: AssetLite) => a.kind === "image" || (a.kind === "unknown" && (a.type || "").startsWith("image/"));
export const AVATARS_HELP = {
  about:
    "Avatars: Green Screen looks for the planner: name, up to 10 reference photos (library image asset ids, first = main) and a note. Unlinked looks use their own photos and optional videoPrompt. Linked looks use persona photos and prompts instead.",
  endpoints: {
    "GET /api/avatars": "avatars (newest first), each with photo links",
    "POST /api/avatars": "{name, note?, videoPrompt?, photos?: [image asset ids, up to 10]} -> {avatar}",
    "GET /api/avatars/<id>": "{avatar}",
    "PATCH /api/avatars/<id>": "{name?, note?, videoPrompt?, photos?} (photos replaces the list, in order)",
    "DELETE /api/avatars/<id>": "remove the avatar (photos stay in the library; plans that used it keep their clips)",
  },
};
async function photoAssets(env: AvEnv, ids: string[]): Promise<Map<string, AssetLite>> {
  if (!ids.length) return new Map();
  const r = await env.DB.prepare(
    `SELECT id, kind, name, key, type, status, meta FROM assets WHERE deleted_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`,
  )
    .bind(...ids)
    .all<AssetLite>();
  return new Map(r.results.map((a) => [a.id, a]));
}
function photoOut(a: AssetLite): AvatarPhoto {
  const meta = parse<Record<string, any>>(a.meta, {});
  return {
    id: a.id,
    name: a.name,
    status: a.status,
    url: `/media/${a.key}`,
    thumb: meta.thumb_key ? `/media/${meta.thumb_key}` : null,
    image: meta.image_key ? `/media/${meta.image_key}` : null,
  };
}
async function out(env: AvEnv, rows: AvRow[]): Promise<AvatarOut[]> {
  const all = [...new Set(rows.flatMap((r) => parse<string[]>(r.photos, [])))];
  const assets = await photoAssets(env, all);
  return rows.map((r) => {
    const photos = parse<string[]>(r.photos, []).filter((id) => assets.has(id));
    return {
      id: r.id,
      name: r.name,
      note: r.note,
      videoPrompt: r.video_prompt,
      photos,
      photo: photos.map((id) => photoOut(assets.get(id)!)),
      created_by: r.created_by,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  });
}
async function cleanPhotos(env: AvEnv, v: unknown): Promise<string[] | string> {
  if (!Array.isArray(v)) return "photos: a list of image asset ids";
  const ids = [...new Set(v.filter((x) => typeof x === "string" && /^a[a-z0-9]{11}$/.test(x)))] as string[];
  if (ids.length > MAX_PHOTOS) return `up to ${MAX_PHOTOS} photos`;
  const assets = await photoAssets(env, ids);
  const bad = ids.find((id) => !assets.has(id) || !isImage(assets.get(id)!));
  if (bad) return `photo ${bad}: not an image in the library`;
  return ids;
}
const clean = (s: unknown, max: number) => String(s ?? "").slice(0, max);
export async function getAvatar(env: AvEnv, id: string): Promise<AvatarOut | null> {
  const r = await env.DB.prepare("SELECT * FROM avatars WHERE id=? AND deleted_at IS NULL").bind(id).first<AvRow>();
  return r ? (await out(env, [r]))[0] : null;
}
export async function avatarReference(env: AvEnv, id: string) {
  const r = await env.DB.prepare("SELECT photos, video_prompt FROM avatars WHERE id=? AND deleted_at IS NULL")
    .bind(id)
    .first<Pick<AvRow, "photos" | "video_prompt">>();
  return r ? { photos: parse<string[]>(r.photos, []), videoPrompt: r.video_prompt } : null;
}
export async function avatarsApi(req: Request, env: AvEnv, p: string, who: Who): Promise<Response | null> {
  if (!p.startsWith("/api/avatars")) return null;
  const m = req.method;
  const body = async () => (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (p === "/api/avatars" && m === "GET") {
    const r = await env.DB.prepare(
      "SELECT * FROM avatars WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 200",
    ).all<AvRow>();
    return json({ ok: true, avatars: await out(env, r.results) });
  }
  if (p === "/api/avatars" && m === "POST") {
    const b = await body();
    const name = clean(b.name, 80).trim();
    if (!name) return err("name: required");
    const photos = b.photos === undefined ? [] : await cleanPhotos(env, b.photos);
    if (typeof photos === "string") return err(photos);
    const id = rid(),
      t = now();
    await env.DB.prepare(
      "INSERT INTO avatars (id, name, note, video_prompt, photos, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(id, name, clean(b.note, 4000), clean(b.videoPrompt, 4000), JSON.stringify(photos), who.name, who.name, t, t)
      .run();
    const row = await env.DB.prepare("SELECT * FROM avatars WHERE id=?").bind(id).first<AvRow>();
    return json({ ok: true, avatar: (await out(env, [row!]))[0] });
  }
  const mm = p.match(/^\/api\/avatars\/(v[a-z0-9]{11})$/);
  if (!mm) return err("not found", 404);
  const row = await env.DB.prepare("SELECT * FROM avatars WHERE id=? AND deleted_at IS NULL")
    .bind(mm[1])
    .first<AvRow>();
  if (!row) return err("avatar not found", 404);
  if (m === "GET") return json({ ok: true, avatar: (await out(env, [row]))[0] });
  if (m === "PATCH") {
    const b = await body();
    let name = row.name,
      note = row.note,
      photos = parse<string[]>(row.photos, []);
    if (b.name !== undefined) {
      name = clean(b.name, 80).trim();
      if (!name) return err("name: required");
    }
    if (b.note !== undefined) note = clean(b.note, 4000);
    if (b.photos !== undefined) {
      const c = await cleanPhotos(env, b.photos);
      if (typeof c === "string") return err(c);
      photos = c;
    }
    await env.DB.prepare(
      "UPDATE avatars SET name=?, note=?, video_prompt=COALESCE(?, video_prompt), photos=?, updated_by=?, updated_at=? WHERE id=?",
    )
      .bind(
        name,
        note,
        b.videoPrompt === undefined ? null : clean(b.videoPrompt, 4000),
        JSON.stringify(photos),
        who.name,
        now(),
        row.id,
      )
      .run();
    const r2 = await env.DB.prepare("SELECT * FROM avatars WHERE id=?").bind(row.id).first<AvRow>();
    return json({ ok: true, avatar: (await out(env, [r2!]))[0] });
  }
  if (m === "DELETE") {
    await env.DB.prepare("UPDATE avatars SET deleted_at=? WHERE id=?").bind(now(), row.id).run();
    return json({ ok: true });
  }
  return err("method not allowed", 405);
}
