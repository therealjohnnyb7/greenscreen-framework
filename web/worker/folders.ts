import { planVariation } from "./variationDirector.ts";
import { normalizeSpec, respeed, rid } from "../src/lib/spec.ts";
import { ensureRoots } from "./organise.ts";
export interface FolderEnv {
  DB: D1Database;
  OLLAMA_API_KEY?: string;
  MEDIA?: R2Bucket;
}
interface Who {
  name: string;
}
interface FolderRow {
  id: string;
  parent_id: string | null;
  name: string;
  created_by: string;
  created_at: number;
  updated_at: number;
  kind: string | null;
}
const SYSTEM = new Set(["persona", "unassigned", "tests"]);
const now = () => Date.now();
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const err = (error: string, status = 400) => json({ ok: false, error }, status);
const clean = (s: unknown) =>
  String(s ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .trim()
    .slice(0, 120);
const FID = /^f[a-z0-9]{9}$/;
export const FOLDERS_HELP = {
  "POST /api/folders/<folder>/variations/<project>/plan":
    "{rev,treatment,brief?,avoid?,newBackgrounds?,recentBackgrounds?,batchBackgrounds? (one id per placement across prior drafts, including repeats)} -> Ollama direction for all scenes. Read-only. Scenes with a brand-library background get a different matching image from that library (direction.backgrounds = {sceneId: assetId}; never one image twice, never the current one, images of saved cuts avoided). newBackgrounds:false keeps them.",
  "GET|POST|PUT /api/folders/<folder>/variations/<project>":
    "List active cuts or save a new one with {rev,count,treatment,label,spec}. PUT {rev,spec} edits the selected project in place.",
  "GET /api/folders":
    "folders [{id, name, parent_id, kind (persona | unassigned | tests | session | null), persona_id, former_name, created_at, projects (direct count)}]. Top level = one folder per persona + Unassigned + Tests (made when missing)",
  "POST /api/folders": "{name, parent_id?} -> {folder}",
  "PATCH /api/folders/<id>": "{name?, parent_id?} rename or move a folder. null puts it at the top level",
  "DELETE /api/folders/<id>": "move its contents up one level and remove the folder",
  "POST /api/projects/move": "{ids, folder} move selected videos together",
  "POST /api/projects/<id>/move": "{folder: folder id | null (top level)}",
  "POST /api/projects/<id>/duplicate": "{name?} -> {project}: a copy of the spec (same folder; renders are not copied)",
  "POST /api/projects/<id>/archive":
    "{archived: true (default) | false}: archive = hide from Projects and its folder (listed under Archived, archived_at set); false = restore to where it was",
};
export async function foldersApi(req: Request, env: FolderEnv, p: string, who: Who): Promise<Response | null> {
  const m = req.method;
  const body = async () => (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (p === "/api/folders" && m === "GET") {
    try {
      await ensureRoots(env, who.name);
    } catch (e) {
      console.log("organise roots:", (e as Error).message);
    }
    const r = await env.DB.prepare(
      `SELECT f.id, f.name, f.parent_id, f.created_at, f.updated_at, f.kind, f.persona_id, f.former_name,
        (SELECT COUNT(*) FROM projects p WHERE p.folder_id = f.id AND p.deleted_at IS NULL AND p.archived_at IS NULL) AS projects
      FROM folders f WHERE f.deleted_at IS NULL ORDER BY f.name COLLATE NOCASE`,
    ).all();
    return json({ ok: true, folders: r.results });
  }
  if (p === "/api/folders" && m === "POST") {
    const input = await body();
    const name = clean(input.name) || "New folder";
    const parent = input.parent_id ?? null;
    if (parent !== null && (typeof parent !== "string" || !FID.test(parent))) return err("Invalid parent folder");
    const id = "f" + rid(9);
    const result = await env.DB.prepare(
      `INSERT INTO folders (id,name,parent_id,created_by,created_at,updated_at)
      SELECT ?,?,?,?,?,? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id=? AND deleted_at IS NULL)`,
    )
      .bind(id, name, parent, who.name, now(), now(), parent, parent)
      .run();
    if (!result.meta.changes) return err("Parent folder not found", 404);
    return json({ ok: true, folder: { id, name, parent_id: parent, projects: 0 } });
  }
  const vm = p.match(/^\/api\/folders\/(f[a-z0-9]{9})\/variations\/(p[a-z0-9]{9})(\/plan)?$/);
  if (vm && (m === "GET" || m === "POST" || m === "PUT")) {
    const [, folder, source] = vm;
    const active = "folder_id=? AND archived_at IS NULL AND deleted_at IS NULL";
    const row = await env.DB.prepare(`SELECT name,rev,spec FROM projects WHERE id=? AND ${active}`)
      .bind(source, folder)
      .first<{
        name: string;
        rev: number;
        spec: string;
      }>();
    if (!row) return err("Choose an active project in this folder.", 404);
    if (vm[3]) {
      if (m !== "POST") return err("POST required", 405);
      const input = await body();
      if (input.rev !== row.rev) return err("Source changed. Reopen Variations.", 409);
      const cutSpecs = await env.DB.prepare(
        `SELECT p.spec FROM project_variations v JOIN projects p ON p.id=v.project_id
        WHERE v.source_id=? AND p.deleted_at IS NULL ORDER BY v.treatment DESC LIMIT 8`,
      )
        .bind(source)
        .all<{
          spec: string;
        }>();
      const recent = cutSpecs.results.flatMap((r) =>
        normalizeSpec(JSON.parse(r.spec)).scenes.flatMap((sc) => (sc.background ? [sc.background] : [])),
      );
      const own = Array.isArray(input.recentBackgrounds) ? input.recentBackgrounds.slice(0, 200) : [];
      return planVariation(env, normalizeSpec(JSON.parse(row.spec)), {
        ...input,
        recentBackgrounds: [...own, ...recent],
      });
    }
    const cuts = `SELECT p.id,p.name,p.rev,v.treatment,v.source_rev FROM project_variations v
      JOIN projects p ON p.id=v.project_id WHERE v.source_id=? AND p.folder_id=? AND p.deleted_at IS NULL AND p.archived_at IS NULL`;
    if (m === "GET") {
      const list = await env.DB.prepare(cuts + " ORDER BY v.treatment")
        .bind(source, folder)
        .all();
      const media = (raw: string) =>
        normalizeSpec(JSON.parse(raw))
          .scenes.flatMap((sc) => (sc.clip ? [sc.clip] : []))
          .sort()
          .join(",");
      const signature = media(row.spec);
      const others = await env.DB.prepare(
        `SELECT id,name,rev,spec FROM projects WHERE id<>? AND ${active}
        AND id NOT IN (SELECT project_id FROM project_variations WHERE source_id=?)`,
      )
        .bind(source, folder, source)
        .all<{
          id: string;
          name: string;
          rev: number;
          spec: string;
        }>();
      const related = others.results
        .filter((p) => signature && media(p.spec) === signature)
        .map(({ id, name, rev }) => ({ id, name, rev, treatment: -1 }));
      return json({ cuts: list.results, related, rev: row.rev });
    }
    const b = await body();
    const treatment = Number(b.treatment),
      count = Number(b.count);
    if (b.rev !== row.rev) return err("Source changed. Reopen Variations.", 409);
    if (
      !b.spec ||
      (m === "POST" && (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(treatment) || treatment < 0))
    )
      return err("Invalid variation.");
    const spec = normalizeSpec(b.spec);
    const original = normalizeSpec(JSON.parse(row.spec));
    const originals = new Map(original.scenes.map((sc) => [sc.id, sc]));
    const swapped = spec.scenes.flatMap((sc) =>
      sc.background && originals.has(sc.id) && sc.background !== originals.get(sc.id)!.background
        ? [sc.background]
        : [],
    );
    const images = swapped.length
      ? new Set(
          (
            await env.DB.prepare(
              `SELECT id FROM assets WHERE deleted_at IS NULL AND status='ready'
      AND kind='image' AND id IN (SELECT value FROM json_each(?))`,
            )
              .bind(JSON.stringify(swapped))
              .all<{
                id: string;
              }>()
          ).results.map((a) => a.id),
        )
      : new Set<string>();
    if (
      !spec.scenes.length ||
      spec.scenes.length !== original.scenes.length ||
      spec.scenes.some((sc, i) => {
        const source = originals.get(sc.id);
        if (!source || !originals.delete(sc.id)) return true;
        if (sc.clip && Math.abs(sc.speed / source.speed - 1) > 0.1) return true;
        const before = sc.clip ? respeed(source, sc.speed) : source;
        if ((i === 0 || i === spec.scenes.length - 1) && sc.id !== original.scenes[i].id) return true;
        return (
          sc.clip !== before.clip ||
          (sc.background !== before.background && !(before.background && sc.background && images.has(sc.background))) ||
          sc.speed !== before.speed ||
          JSON.stringify([sc.trim, sc.crop, sc.captions]) !==
            JSON.stringify([before.trim, before.crop, before.captions])
        );
      })
    )
      return err("The source clips changed. Review the project again.", 409);
    if (m === "PUT") {
      const updated = await env.DB.prepare(
        `UPDATE projects SET spec=?, rev=rev+1, updated_by=?, updated_at=?
        WHERE id=? AND rev=? AND ${active}`,
      )
        .bind(JSON.stringify(spec), who.name, now(), source, row.rev, folder)
        .run();
      if (!updated.meta.changes) return err("Project moved or changed. Reopen Variations.", 409);
      return json({ id: source, rev: row.rev + 1 });
    }
    const id = "p" + rid(9),
      t = now();
    const suffix = " · " + clean(b.label).slice(0, 40) + " " + (treatment + 1);
    const name = row.name.slice(0, 120 - suffix.length) + suffix;
    const result = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO projects(id,name,spec,created_by,updated_by,created_at,updated_at,folder_id)
        SELECT ?,?,?,?,?,?,?,folder_id FROM projects WHERE id=? AND rev=? AND ${active}
        AND (SELECT COUNT(*) FROM (${cuts}))=? AND NOT EXISTS(SELECT 1 FROM (${cuts}) WHERE treatment=?)`,
      ).bind(
        id,
        name,
        JSON.stringify(spec),
        who.name,
        who.name,
        t,
        t,
        source,
        row.rev,
        folder,
        source,
        folder,
        count,
        source,
        folder,
        treatment,
      ),
      env.DB.prepare(
        "INSERT INTO project_variations(project_id,source_id,source_rev,treatment) SELECT id,?,?,? FROM projects WHERE id=?",
      ).bind(source, row.rev, treatment, id),
    ]);
    if (!result[0].meta.changes)
      return err("The folder or source changed. Reopen Variations to see the saved cuts.", 409);
    return json({ id, name, rev: 1 });
  }
  const fm = p.match(/^\/api\/folders\/(f[a-z0-9]{9})$/);
  if (fm) {
    const row = await env.DB.prepare("SELECT * FROM folders WHERE id=? AND deleted_at IS NULL")
      .bind(fm[1])
      .first<FolderRow>();
    if (!row) return err("folder not found", 404);
    if (m === "GET") return json({ ok: true, folder: row });
    if (row.kind && SYSTEM.has(row.kind))
      return err("This folder follows personas. Rename, move or delete its session folders instead.", 409);
    if (m === "PATCH") {
      const input = await body();
      const moving = "parent_id" in input;
      const parent = moving ? input.parent_id : null;
      const name = "name" in input ? clean(input.name) : null;
      if (name === "" || (!moving && !name)) return err("Enter a folder name or choose a destination");
      if (parent !== null && (typeof parent !== "string" || !FID.test(parent))) return err("Invalid parent folder");
      const updated = await env.DB.prepare(
        `WITH RECURSIVE ancestors(id,parent_id) AS (
          SELECT id,parent_id FROM folders WHERE id=? AND deleted_at IS NULL
          UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id
        ) UPDATE folders SET name=COALESCE(?,name), parent_id=CASE WHEN ? THEN ? ELSE parent_id END, updated_at=?
          WHERE id=? AND deleted_at IS NULL AND (? IS NULL OR EXISTS (SELECT 1 FROM ancestors))
          AND NOT EXISTS (SELECT 1 FROM ancestors WHERE id=?)
          RETURNING *`,
      )
        .bind(parent, name, Number(moving), parent, now(), row.id, parent, row.id)
        .first<FolderRow>();
      if (!updated) return err("Choose an existing folder outside this folder and its subfolders.", 409);
      return json({ ok: true, folder: updated });
    }
    if (m === "DELETE") {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE projects SET folder_id=(SELECT parent_id FROM folders WHERE id=?) WHERE folder_id=?",
        ).bind(row.id, row.id),
        env.DB.prepare(
          "UPDATE folders SET parent_id=(SELECT parent_id FROM folders WHERE id=?), updated_at=? WHERE parent_id=?",
        ).bind(row.id, now(), row.id),
        env.DB.prepare("UPDATE folders SET deleted_at=? WHERE id=?").bind(now(), row.id),
      ]);
      return json({ ok: true });
    }
    return err("not found", 404);
  }
  if (p === "/api/projects/move" && m === "POST") {
    const { ids, folder } = await body();
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.some((id) => typeof id !== "string") ||
      (folder !== null && (typeof folder !== "string" || !FID.test(folder)))
    )
      return err("Choose videos and a destination");
    const moved = await env.DB.prepare(
      `WITH selected AS (SELECT DISTINCT value AS id FROM json_each(?))
      UPDATE projects SET folder_id=? WHERE id IN (SELECT id FROM selected)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id=? AND deleted_at IS NULL))
        AND NOT EXISTS (SELECT 1 FROM selected s LEFT JOIN projects p ON p.id=s.id
          WHERE p.id IS NULL OR p.deleted_at IS NOT NULL OR p.archived_at IS NOT NULL)`,
    )
      .bind(JSON.stringify(ids), folder, folder, folder)
      .run();
    if (!moved.meta.changes) return err("The destination or selected videos changed. Choose again.", 409);
    return json({ ok: true, folder });
  }
  const pm = p.match(/^\/api\/projects\/(p[a-z0-9]{9})\/(move|duplicate|archive)$/);
  if (pm && m === "POST") {
    const proj = await env.DB.prepare(
      "SELECT id, name, spec, folder_id, rev FROM projects WHERE id=? AND deleted_at IS NULL",
    )
      .bind(pm[1])
      .first<{
        id: string;
        name: string;
        spec: string;
        folder_id: string | null;
        rev: number;
      }>();
    if (!proj) return err("project not found", 404);
    const b = await body();
    if (pm[2] === "archive") {
      const at = b.archived === false ? null : now();
      await env.DB.prepare("UPDATE projects SET archived_at=? WHERE id=?").bind(at, proj.id).run();
      return json({ ok: true, archived_at: at });
    }
    if (pm[2] === "move") {
      const folder = b.folder == null || b.folder === "" ? null : String(b.folder);
      const moved = await env.DB.prepare(
        `UPDATE projects SET folder_id=? WHERE id=? AND deleted_at IS NULL
        AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id=? AND deleted_at IS NULL))`,
      )
        .bind(folder, proj.id, folder, folder)
        .run();
      if (!moved.meta.changes) return err("Project or folder not found", 404);
      return json({ ok: true, folder });
    }
    let spec: unknown = {};
    try {
      spec = JSON.parse(proj.spec);
    } catch {}
    const id = "p" + rid(9);
    const name = clean(b.name) || `${proj.name} copy`.slice(0, 120);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO projects (id, name, spec, rev, created_by, updated_by, created_at, updated_at, folder_id) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)",
      ).bind(id, name, JSON.stringify(normalizeSpec(spec)), who.name, who.name, now(), now(), proj.folder_id),
      env.DB.prepare("INSERT INTO project_copies(project_id,source_id,source_rev) VALUES(?,?,?)").bind(
        id,
        proj.id,
        proj.rev,
      ),
    ]);
    return json({ ok: true, project: { id, name, folder_id: proj.folder_id } });
  }
  return null;
}
