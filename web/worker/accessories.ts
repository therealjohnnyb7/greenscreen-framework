import { parseAccessory } from "../src/lib/accessories.ts";
type Env = {
  DB: D1Database;
};
export const ACCESSORIES_HELP = {
  "GET /api/accessories": "{accessories: [{id,name,image}]}, newest first; image = library asset id",
  "POST /api/accessories":
    "{name, image: library image asset id} -> {accessory}. Select it on a plan with accessories: [{id,name,image}]",
  "PATCH /api/accessories/<id>": "{name}",
  "DELETE /api/accessories/<id>": "remove it from the list (plans that use it keep it; the photo stays in the library)",
};
export async function accessoriesApi(req: Request, env: Env, path: string) {
  const match = path.match(/^\/api\/accessories(?:\/([\w-]{1,64}))?$/);
  if (!match) return null;
  const id = match[1],
    fail = (error: string, status = 400) => Response.json({ ok: false, error }, { status });
  if (!id && req.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id,name,image FROM accessories ORDER BY created_at DESC,rowid DESC",
    ).all();
    return Response.json({ ok: true, accessories: results }, { headers: { "cache-control": "no-store" } });
  }
  if (id && req.method === "DELETE") {
    await env.DB.prepare("DELETE FROM accessories WHERE id=?").bind(id).run();
    return Response.json({ ok: true });
  }
  const old = id
    ? await env.DB.prepare("SELECT id,name,image FROM accessories WHERE id=?").bind(id).first<any>()
    : null;
  if (id && !old) return fail("Accessory not found", 404);
  if (req.method !== (id ? "PATCH" : "POST")) return fail("Method not allowed", 405);
  const b: any = await req.json().catch(() => ({}));
  let item;
  try {
    item = parseAccessory(id ? { ...old, name: b?.name } : { id: crypto.randomUUID(), name: b?.name, image: b?.image });
  } catch (e) {
    return fail((e as Error).message);
  }
  if (id) await env.DB.prepare("UPDATE accessories SET name=? WHERE id=?").bind(item.name, id).run();
  else {
    const image = await env.DB.prepare(
      "SELECT id FROM assets WHERE id=? AND deleted_at IS NULL AND status!='failed' AND type IN ('image/jpeg','image/png','image/webp')",
    )
      .bind(item.image)
      .first();
    if (!image) return fail("Use a JPEG, PNG or WebP photo.");
    await env.DB.prepare("INSERT INTO accessories(id,name,image,created_at) VALUES(?,?,?,?)")
      .bind(item.id, item.name, item.image, Date.now())
      .run();
  }
  return Response.json({ ok: true, accessory: item });
}
