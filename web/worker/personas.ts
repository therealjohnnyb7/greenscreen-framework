import { parseWardrobe, type Wardrobe } from "../src/lib/wardrobe.ts";
import { parseAlbums, type Album } from "../src/lib/cameraRoll.ts";
type Env = {
  DB: D1Database;
  MEDIA?: R2Bucket;
};
type Photo = {
  id: string | number;
  url: string;
};
type Person = Wardrobe & {
  backstory?: string;
  albums?: Album[];
  id: number;
  rev: number;
  name: string;
  niche: string | null;
  photos: Photo[];
  prompts: Record<string, string>;
  accounts: unknown[];
  avatar_ids: string[];
};
export const PERSONAS_HELP = {
  "GET /api/personas": "Green Screen personas, photos, prompts and linked looks.",
  "POST /api/personas, PATCH /api/personas/:id":
    "Multipart name, niche, notes, videoPrompt, backstory, wardrobe (JSON {outfits:[{id,name,image:photo assetId}]}, one photo per look; it can be sent alone with rev. The photo list is the default look), albums (JSON camera roll), repeated look IDs (look), retained photo IDs (keep), new files (photo). Include rev for edits.",
};
async function directory(env: Env): Promise<Person[]> {
  const { results } = await env.DB.prepare(
    "SELECT id,rev,data FROM personas ORDER BY json_extract(data,'$.name') COLLATE NOCASE,id",
  ).all<{
    id: number;
    rev: number;
    data: string;
  }>();
  return results.map(({ id, rev, data }) => {
    const person: Person = { ...JSON.parse(data), id, rev };
    person.photos = person.photos.map((ph) => ({ id: ph.id, url: `/api/personas/${id}/photos/${ph.id}` }));
    return person;
  });
}
export async function listPersonas(env: Env) {
  const people = await directory(env);
  const { results } = await env.DB.prepare("SELECT id,name FROM avatars WHERE deleted_at IS NULL ORDER BY name").all<{
    id: string;
    name: string;
  }>();
  const avatars = results.map(({ id, name }) => {
    const matches = people.filter((p) => p.avatar_ids.includes(id));
    return { id, name, persona_id: matches.length === 1 ? matches[0].id : null, ambiguous: matches.length > 1 };
  });
  const personas = people.map((p) => ({
    ...p,
    avatars: avatars.filter((a) => a.persona_id === p.id).map(({ id, name }) => ({ id, name })),
  }));
  return { personas, avatars };
}
type Directory = Awaited<ReturnType<typeof listPersonas>>;
export async function planPersona(env: Env, personaId?: number | null, avatarId?: string | null) {
  if (!personaId) return resolvePersona(await listPersonas(env), null, avatarId);
  const person = (await directory(env)).find((p) => p.id === personaId);
  if (!person) throw Error("Unknown persona. Refresh and choose again.");
  return person;
}
function resolvePersona(list: Directory, personaId?: number | null, avatarId?: string | null) {
  const look = list.avatars.find((a) => a.id === avatarId);
  if (look?.ambiguous) throw Error("Multiple personas match this look. Select a persona directly.");
  const linked = look?.persona_id;
  if (personaId && linked && linked !== personaId) throw Error("This look belongs to another persona.");
  const id = personaId ?? linked;
  const person = list.personas.find((p) => p.id === id);
  if (id != null && !person) throw Error("Unknown persona. Refresh and choose again.");
  return person;
}
export async function photoResponse(env: Env, photo: Photo) {
  const object = await env.MEDIA?.get(
    typeof photo.id === "string"
      ? "personas/uploads/" + photo.id
      : photo.url.replace(/^\/api\/personas\/(\d+)\/photos\//, "personas/$1/"),
  );
  if (!object) throw Error("Reference photo missing");
  return new Response(object.body, {
    headers: {
      "content-type": object.httpMetadata?.contentType || "application/octet-stream",
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
    },
  });
}
async function savePerson(req: Request, env: Env, id: number | null) {
  const fail = (error: string, status = 400) => Response.json({ error }, { status });
  const form = await req.formData();
  const field = (key: string) => String(form.get(key) ?? "").trim();
  const name = field("name");
  const wardrobeOnly = id && form.has("wardrobe") && !form.has("name");
  if (!wardrobeOnly && (!name || name.length > 120)) return fail("Enter a name up to 120 characters.");
  const list = await listPersonas(env);
  const old = list.personas.find((p) => p.id === id);
  if (id && (!old || old.rev !== Number(field("rev")))) return fail("Persona changed. Refresh before editing.", 409);
  const avatar_ids = [...new Set(form.getAll("look").map(String))];
  if (
    avatar_ids.some(
      (key) => !list.avatars.some((a) => a.id === key && !a.ambiguous && (!a.persona_id || a.persona_id === id)),
    )
  )
    return fail("A selected look is unavailable.", 409);
  const backstory = form.has("backstory") ? field("backstory") : old?.backstory;
  if (backstory && backstory.length > 3000) return fail("Use up to 3000 characters for the backstory.");
  let wardrobe: Wardrobe = {};
  if (form.has("wardrobe")) {
    try {
      wardrobe = parseWardrobe(JSON.parse(field("wardrobe")));
    } catch (e) {
      return fail((e as Error).message);
    }
    const ids = [...new Set(wardrobe.outfits?.map((o) => o.image))];
    if (
      ids.length &&
      (
        await env.DB.prepare(
          `SELECT count(*) n FROM assets WHERE deleted_at IS NULL
      AND (kind='image' OR type LIKE 'image/%') AND status IN ('queued','preparing','ready')
      AND id IN (SELECT value FROM json_each(?))`,
        )
          .bind(JSON.stringify(ids))
          .first<{
            n: number;
          }>()
      )?.n !== ids.length
    )
      return fail("Remove missing or failed wardrobe photos.");
  }
  if (wardrobeOnly) {
    const result = await env.DB.prepare("UPDATE personas SET data=json_patch(data,?),rev=rev+1 WHERE id=? AND rev=?")
      .bind(JSON.stringify({ ...wardrobe, updated_at: Date.now() }), id, old!.rev)
      .run();
    return result.meta.changes ? Response.json({ ok: true, id }) : fail("Persona changed. Refresh and try again.", 409);
  }
  let albums = old?.albums;
  if (form.has("albums")) {
    try {
      albums = parseAlbums(JSON.parse(field("albums")));
    } catch (e) {
      return fail((e as Error).message);
    }
    const brands = [...new Set(albums.flatMap((a) => (a.brandId ? [a.brandId] : [])))];
    if (
      brands.length &&
      (
        await env.DB.prepare("SELECT count(*) n FROM brands WHERE id IN (SELECT value FROM json_each(?))")
          .bind(JSON.stringify(brands))
          .first<{
            n: number;
          }>()
      )?.n !== brands.length
    )
      return fail("A linked brand is unavailable.");
    const assets = albums.flatMap((a) => a.photos.map((p) => p.id));
    if (
      assets.length &&
      (
        await env.DB.prepare(
          `SELECT count(*) n FROM assets WHERE deleted_at IS NULL AND
        ((kind='image' AND status='ready') OR (status IN ('queued','preparing') AND type LIKE 'image/%'))
        AND id IN (SELECT value FROM json_each(?))`,
        )
          .bind(JSON.stringify(assets))
          .first<{
            n: number;
          }>()
      )?.n !== assets.length
    )
      return fail("Remove missing or failed camera roll photos.");
  }
  const photos = (old?.photos ?? [])
    .filter((ph) => form.getAll("keep").includes(String(ph.id)))
    .map(({ id }) => ({ id }));
  const files = form.getAll("photo");
  if (files.length + photos.length > 10) return fail("Choose up to 10 photos.");
  for (const file of files) {
    if (
      typeof file === "string" ||
      !file.size ||
      file.size > 10000000 ||
      !["image/jpeg", "image/png", "image/webp"].includes(file.type)
    )
      return fail("Use JPEG, PNG or WebP photos up to 10 MB each.");
  }
  for (const file of files) {
    if (typeof file === "string" || !env.MEDIA) throw Error("Photo storage unavailable");
    const key = crypto.randomUUID();
    await env.MEDIA.put("personas/uploads/" + key, file.stream(), { httpMetadata: { contentType: file.type } });
    photos.push({ id: key });
  }
  const { id: _id, rev: _rev, avatars: _avatars, ...previous } = old ?? { accounts: [], platforms: [] };
  const prompts = { ...old?.prompts, videoPrompt: field("videoPrompt") };
  const missing_fields = [...(!photos.length ? ["photos"] : []), ...(!prompts.videoPrompt ? ["videoPrompt"] : [])];
  const data = JSON.stringify({
    ...previous,
    ...wardrobe,
    backstory,
    albums,
    name,
    niche: field("niche"),
    notes: field("notes"),
    prompts,
    photos,
    avatar_ids,
    updated_at: Date.now(),
    missing_fields,
    ready_for_generation: !missing_fields.length,
  });
  const available = `NOT EXISTS (SELECT 1 FROM personas p, json_each(p.data,'$.avatar_ids') a
    WHERE p.id != ? AND a.value IN (SELECT value FROM json_each(?)))`;
  const result = id
    ? await env.DB.prepare(`UPDATE personas SET data=?,rev=rev+1 WHERE id=? AND rev=? AND ${available}`)
        .bind(data, id, old!.rev, id, JSON.stringify(avatar_ids))
        .run()
    : await env.DB.prepare(`INSERT INTO personas(data) SELECT ? WHERE ${available}`)
        .bind(data, 0, JSON.stringify(avatar_ids))
        .run();
  if (!result.meta.changes) return fail("Persona or look changed. Refresh and try again.", 409);
  return Response.json({ ok: true, id: id ?? result.meta.last_row_id });
}
export async function personasApi(req: Request, env: Env, path: string) {
  if (path === "/api/personas" && req.method === "POST") return savePerson(req, env, null);
  const edit = path.match(/^\/api\/personas\/([1-9]\d*)$/);
  if (edit && req.method === "PATCH") return savePerson(req, env, Number(edit[1]));
  if (req.method !== "GET") return Response.json({ error: "Method not allowed" }, { status: 405 });
  if (path === "/api/personas")
    return Response.json({ ok: true, ...(await listPersonas(env)) }, { headers: { "cache-control": "no-store" } });
  const match = path.match(/^\/api\/personas\/(\d+)\/photos\/([^/]+)$/);
  if (!match) return null;
  const photo = (await directory(env))
    .find((p) => p.id === Number(match[1]))
    ?.photos.find((ph) => String(ph.id) === match[2]);
  return photo ? photoResponse(env, photo) : new Response("Photo not found", { status: 404 });
}
