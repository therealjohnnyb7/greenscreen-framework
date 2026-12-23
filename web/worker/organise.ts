import { listPersonas } from "./personas.ts";
import { rid } from "../src/lib/spec.ts";
type Env = {
  DB: D1Database;
  MEDIA?: R2Bucket;
};
type PlanBits = {
  personaId?: number | null;
  avatarId?: string | null;
  brandId?: string | null;
  script?: string;
};
export const ORGANISE_HELP = {
  "GET /api/organise":
    "{roots: {personas: [{id, persona_id, name}], unassigned, tests}, retired}: the top-level folders. Persona roots follow Green Screen (created when missing, renamed with the persona; a persona no longer listed loses its folder: its videos and session folders move to Unassigned, logged, undo with its batch).",
  "POST /api/organise/migrate":
    "{apply?: false} -> {plan: {folders, projects, create}, counts, unassigned}: file existing folders and videos under their persona (look -> persona via avatar_ids), brand and date. Dry run unless apply:true. apply:true -> {batch}: every change is in organise_log.",
  "POST /api/organise/undo":
    "{batch} -> {undone, skipped}: put back each change of that migration batch that nobody has changed since.",
  "GET /api/organise/log?batch=": "the logged changes (newest batch when none given)",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dayLabel(at: number) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "numeric" }).formatToParts(
    new Date(at),
  );
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return `${n("day")} ${MONTHS[n("month") - 1]}`;
}
export function sessionName(persona: string | null, topic: string, at: number) {
  return [persona || "Unassigned", topic || "Session", dayLabel(at)].join(" · ").slice(0, 120);
}
const GENERIC = /^(untitled( plan)?|hooks?|session( pilot)?|new folder|copy|test)$/i;
export function topicFrom(
  text: string,
  brands: {
    name: string;
  }[],
  personas: {
    name: string;
  }[],
) {
  const t = String(text || "");
  const brand = brands.find(
    (b) => b.name.trim() && new RegExp(`(^|[^\\p{L}])${esc(b.name.trim())}($|[^\\p{L}])`, "iu").test(t),
  );
  if (brand) return brand.name.trim();
  let s = t.split(/\s+[—–-]\s+/)[0];
  s = s.replace(/^hook\s*\d+\s*·.*$/i, "");
  for (const p of personas)
    if (p.name.trim())
      s = s.replace(new RegExp(`(^|\\s|·)\\s*${esc(p.name.trim())}(\\s+cuts)?\\s*(?=$|·)`, "giu"), " ");
  s = s
    .replace(/\b(copy|cuts?)\b/gi, " ")
    .replace(/\s*·\s*/g, " · ")
    .replace(/\s+/g, " ")
    .replace(/^[\s·,.:;-]+|[\s·,.:;-]+$/g, "")
    .trim();
  return GENERIC.test(s) ? "" : s.slice(0, 60);
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const firstWords = (script: string, n = 4) =>
  String(script || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, n)
    .join(" ")
    .replace(/[,.:;!?]+$/, "");
export const isTestName = (name: string) => /^\s*test\b/i.test(name) || /\(agent, delete\)/i.test(name);
export interface Retired {
  persona_id: number;
  folder: string;
  name: string;
  folders: number;
  projects: number;
  batch: string;
}
export interface Roots {
  personas: Map<
    number,
    {
      id: string;
      name: string;
    }
  >;
  unassigned: string;
  tests: string;
  retired: Retired[];
}
export async function ensureRoots(env: Env, by = "organise"): Promise<Roots> {
  let people:
    | {
        id: number;
        name: string;
      }[]
    | null = null;
  try {
    people = (await listPersonas(env)).personas.map((p) => ({ id: p.id, name: p.name }));
  } catch {}
  const t = Date.now();
  const writes: D1PreparedStatement[] = [];
  for (const [kind, name] of [
    ["unassigned", "Unassigned"],
    ["tests", "Tests"],
  ] as const)
    writes.push(
      env.DB.prepare(
        `INSERT INTO folders(id,name,parent_id,created_by,created_at,updated_at,kind)
      SELECT ?,?,NULL,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM folders WHERE kind=? AND deleted_at IS NULL)`,
      ).bind("f" + rid(9), name, by, t, t, kind, kind),
    );
  for (const p of people || []) {
    const name =
      String(p.name || `Persona ${p.id}`)
        .trim()
        .slice(0, 120) || `Persona ${p.id}`;
    writes.push(
      env.DB.prepare(
        `INSERT INTO folders(id,name,parent_id,created_by,created_at,updated_at,kind,persona_id)
      SELECT ?,?,NULL,?,?,?,'persona',? WHERE NOT EXISTS (SELECT 1 FROM folders WHERE kind='persona' AND persona_id=? AND deleted_at IS NULL)`,
      ).bind("f" + rid(9), name, by, t, t, p.id, p.id),
      env.DB.prepare(
        "UPDATE folders SET name=?, updated_at=? WHERE kind='persona' AND persona_id=? AND deleted_at IS NULL AND name<>?",
      ).bind(name, t, p.id, name),
    );
  }
  try {
    await env.DB.batch(writes);
  } catch {}
  const rows = (
    await env.DB.prepare(
      "SELECT id,name,kind,persona_id FROM folders WHERE kind IN ('persona','unassigned','tests') AND deleted_at IS NULL",
    ).all<{
      id: string;
      name: string;
      kind: string;
      persona_id: number | null;
    }>()
  ).results;
  const personas = new Map(
    rows
      .filter((r) => r.kind === "persona" && r.persona_id != null)
      .map((r) => [r.persona_id!, { id: r.id, name: r.name }]),
  );
  const unassigned = rows.find((r) => r.kind === "unassigned")!.id;
  const retired: Retired[] = [];
  if (people?.length) {
    const live = new Set(people.map((p) => p.id));
    for (const [pid, f] of [...personas]) {
      if (live.has(pid)) continue;
      try {
        retired.push(await retireRoot(env, pid, f, unassigned, by));
        personas.delete(pid);
      } catch (e) {
        console.log("retire persona folder:", (e as Error).message);
      }
    }
  }
  return { personas, unassigned, tests: rows.find((r) => r.kind === "tests")!.id, retired };
}
async function retireRoot(
  env: Env,
  personaId: number,
  root: {
    id: string;
    name: string;
  },
  unassigned: string,
  by: string,
): Promise<Retired> {
  const at = Date.now(),
    batch = "r" + rid(9),
    reason = `persona ${personaId} (${root.name}) is no longer in Green Screen`;
  const folders = (
    await env.DB.prepare("SELECT id FROM folders WHERE parent_id=? AND deleted_at IS NULL").bind(root.id).all<{
      id: string;
    }>()
  ).results;
  const projects = (
    await env.DB.prepare("SELECT id FROM projects WHERE folder_id=? AND deleted_at IS NULL").bind(root.id).all<{
      id: string;
    }>()
  ).results;
  const nested = await env.DB.prepare(
    `WITH RECURSIVE t(id) AS (SELECT id FROM folders WHERE parent_id=? AND deleted_at IS NULL
      UNION ALL SELECT f.id FROM folders f JOIN t ON f.parent_id=t.id WHERE f.deleted_at IS NULL)
    SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NULL AND folder_id IN (SELECT id FROM t)`,
  )
    .bind(root.id)
    .first<{
      n: number;
    }>();
  const log = (target: string, id: string, field: string, from: unknown, to: unknown) =>
    env.DB.prepare(
      "INSERT INTO organise_log(batch,at,by,target,target_id,field,old_value,new_value,reason) VALUES(?,?,?,?,?,?,?,?,?)",
    ).bind(
      batch,
      at,
      by,
      target,
      id,
      field,
      from == null ? null : String(from),
      to == null ? null : String(to),
      reason,
    );
  const w: D1PreparedStatement[] = [];
  for (const f of folders)
    w.push(
      env.DB.prepare("UPDATE folders SET parent_id=?, updated_at=? WHERE id=? AND parent_id=?").bind(
        unassigned,
        at,
        f.id,
        root.id,
      ),
      log("folder", f.id, "parent_id", root.id, unassigned),
    );
  for (const x of projects)
    w.push(
      env.DB.prepare("UPDATE projects SET folder_id=? WHERE id=? AND folder_id=?").bind(unassigned, x.id, root.id),
      log("project", x.id, "folder_id", root.id, unassigned),
    );
  w.push(
    env.DB.prepare("UPDATE folders SET deleted_at=?, updated_at=? WHERE id=? AND deleted_at IS NULL").bind(
      at,
      at,
      root.id,
    ),
    log("folder", root.id, "retired", null, at),
  );
  await env.DB.batch(w);
  console.log(
    `retired persona folder ${root.id} (${reason}): ${folders.length} folders, ${projects.length + (nested?.n ?? 0)} videos to Unassigned`,
  );
  return {
    persona_id: personaId,
    folder: root.id,
    name: root.name,
    folders: folders.length,
    projects: projects.length + (nested?.n ?? 0),
    batch,
  };
}
async function personaOf(env: Env, d: PlanBits): Promise<number | null> {
  if (d.personaId) return d.personaId;
  if (!d.avatarId) return null;
  try {
    const look = (await listPersonas(env)).avatars.find((a) => a.id === d.avatarId);
    return look && !look.ambiguous ? look.persona_id : null;
  } catch {
    return null;
  }
}
export async function sessionPlace(
  env: Env,
  o: {
    name: string;
    data: PlanBits;
    by: string;
    at?: number;
    parent?: string | null;
    suffix?: string;
  },
) {
  const roots = await ensureRoots(env, o.by);
  const personaId = await personaOf(env, o.data);
  const root = personaId != null ? roots.personas.get(personaId) : undefined;
  const brands = (
    await env.DB.prepare("SELECT id,name FROM brands").all<{
      id: string;
      name: string;
    }>()
  ).results;
  const brand = o.data.brandId ? brands.find((b) => b.id === o.data.brandId)?.name : undefined;
  const topic = brand || topicFrom(o.name, brands, [...roots.personas.values()]) || firstWords(o.data.script || "");
  const at = o.at ?? Date.now();
  return {
    parent: o.parent || root?.id || roots.unassigned,
    name: (sessionName(root?.name ?? null, topic, at) + (o.parent ? o.suffix || "" : "")).slice(0, 120),
    persona_id: root ? personaId : null,
    at,
  };
}
export async function sessionFolder(
  env: Env,
  o: {
    planId: string;
    name: string;
    data: PlanBits;
    by: string;
    at?: number;
  },
) {
  const found = await env.DB.prepare("SELECT id FROM folders WHERE plan_id=? AND kind='session' AND deleted_at IS NULL")
    .bind(o.planId)
    .first<{
      id: string;
    }>();
  if (found) return found.id;
  const place = await sessionPlace(env, o);
  const id = "f" + rid(9);
  await env.DB.prepare(
    `INSERT INTO folders(id,name,parent_id,created_by,created_at,updated_at,kind,persona_id,plan_id)
    VALUES(?,?,?,?,?,?,'session',?,?)`,
  )
    .bind(id, place.name, place.parent, o.by, place.at, place.at, place.persona_id, o.planId)
    .run();
  return id;
}
export async function fileProject(
  env: Env,
  projectId: string,
  plan: {
    id: string;
    name: string;
    data: PlanBits;
  },
  by: string,
) {
  try {
    const folder = await sessionFolder(env, { planId: plan.id, name: plan.name, data: plan.data, by });
    await env.DB.prepare("UPDATE projects SET folder_id=? WHERE id=? AND folder_id IS NULL")
      .bind(folder, projectId)
      .run();
  } catch (e) {
    console.log("organise: could not file", projectId, (e as Error).message);
  }
}
export interface Snapshot {
  folders: {
    id: string;
    name: string;
    parent_id: string | null;
    created_at: number;
    kind: string | null;
    persona_id: number | null;
  }[];
  projects: {
    id: string;
    name: string;
    folder_id: string | null;
    created_at: number;
    archived_at: number | null;
  }[];
  variations: Record<string, string>;
  copies: Record<string, string>;
  hookPlan: Record<string, string>;
  projectPlan: Record<string, string>;
  plans: Record<
    string,
    {
      name: string;
      personaId: number | null;
      avatarId: string | null;
      avatar: string | null;
      brandId: string | null;
      from: string | null;
      hooksSource: string | null;
    }
  >;
  lookPersona: Record<string, number | null>;
  personas: {
    id: number;
    name: string;
  }[];
  brands: {
    id: string;
    name: string;
  }[];
}
export interface MigrationPlan {
  create: {
    id: string;
    name: string;
    parent_id: string;
    kind: "session";
    persona_id: number | null;
    created_at: number;
  }[];
  folders: {
    id: string;
    name: string;
    from: {
      parent_id: string | null;
      name: string;
    };
    to: {
      parent_id: string;
      name: string;
    };
    reason: string;
  }[];
  projects: {
    id: string;
    name: string;
    from: string | null;
    to: string;
    reason: string;
  }[];
}
export function lineage(s: Snapshot, id: string) {
  let persona: number | null | undefined,
    brand: string | null = null;
  const names: string[] = [];
  const seen = new Set<string>();
  for (let cur: string | null = id, depth = 0; cur && !seen.has(cur) && depth < 32; depth++) {
    seen.add(cur);
    const planId: string | undefined = s.hookPlan[cur] ?? s.projectPlan[cur];
    const plan: Snapshot["plans"][string] | undefined = planId ? s.plans[planId] : undefined;
    if (plan) {
      names.push(plan.name);
      brand ??= plan.brandId;
      if (persona === undefined) {
        if (plan.personaId) persona = plan.personaId;
        else if (plan.avatarId) persona = s.lookPersona[plan.avatarId] ?? null;
        else if (plan.avatar) persona = null;
      }
    }
    cur = s.variations[cur] ?? s.copies[cur] ?? plan?.from ?? plan?.hooksSource ?? null;
  }
  return { persona: persona ?? null, brand, names };
}
export function planMigration(
  s: Snapshot,
  roots: {
    personas: Map<number, string>;
    unassigned: string;
    tests: string;
  },
  newId = () => "f" + rid(9),
): MigrationPlan {
  const out: MigrationPlan = { create: [], folders: [], projects: [] };
  const system = new Set([roots.unassigned, roots.tests, ...roots.personas.values()]);
  const personaName = new Map(s.personas.map((p) => [p.id, p.name]));
  const brandName = (id: string | null) => (id && s.brands.find((b) => b.id === id)?.name) || null;
  const own = s.folders.filter((f) => !system.has(f.id) && !f.kind);
  const byId = new Map(s.folders.map((f) => [f.id, f]));
  const live = s.projects;
  const facts = new Map(live.map((p) => [p.id, lineage(s, p.id)]));
  const taken = new Map<string, Set<string>>();
  for (const f of s.folders)
    if (f.parent_id) (taken.get(f.parent_id) ?? taken.set(f.parent_id, new Set()).get(f.parent_id)!).add(f.name);
  const unique = (parent: string, name: string) => {
    const used = taken.get(parent) ?? taken.set(parent, new Set()).get(parent)!;
    let n = name,
      k = 2;
    while (used.has(n)) n = `${name} (${k++})`;
    used.add(n);
    return n;
  };
  const topicOf = (texts: (string | null | undefined)[], brandIds: (string | null)[]) => {
    const counts = new Map<string, number>();
    for (const b of brandIds) if (b && brandName(b)) counts.set(b, (counts.get(b) || 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (top) return brandName(top[0])!;
    for (const t of texts) {
      const x = topicFrom(t || "", s.brands, s.personas);
      if (x) return x;
    }
    return "";
  };
  type Decision = {
    persona: number | null;
    topic: string;
    reason: string;
    tests?: boolean;
    minority?: string[];
  };
  const decided = new Map<string, Decision>();
  const decide = (f: (typeof own)[number]): Decision => {
    if (decided.has(f.id)) return decided.get(f.id)!;
    const inside = live.filter((p) => p.folder_id === f.id);
    const linked = inside.map((p) => ({ p, ...facts.get(p.id)! })).filter((x) => x.persona != null);
    const votes = new Map<number, string[]>();
    for (const x of linked) votes.set(x.persona!, [...(votes.get(x.persona!) || []), x.p.id]);
    const ranked = [...votes].sort((a, b) => b[1].length - a[1].length);
    const parent =
      f.parent_id && byId.get(f.parent_id) && !system.has(f.parent_id)
        ? decide(byId.get(f.parent_id) as (typeof own)[number])
        : null;
    const topic =
      topicOf(
        [f.name, ...linked.flatMap((x) => x.names), ...inside.map((p) => p.name)],
        linked.map((x) => x.brand),
      ) ||
      parent?.topic ||
      "";
    let d: Decision;
    if (isTestName(f.name)) d = { persona: null, topic, reason: "test folder", tests: true };
    else if (!ranked.length)
      d =
        parent && !parent.tests && parent.persona != null
          ? { persona: parent.persona, topic, reason: "inside a " + personaName.get(parent.persona) + " folder" }
          : {
              persona: null,
              topic,
              reason: "no plan or look links its videos to a persona" + (inside.length ? "" : " (empty folder)"),
            };
    else if (ranked.length > 1 && ranked[0][1].length === ranked[1][1].length)
      d = {
        persona: null,
        topic,
        reason:
          "videos from several personas, no majority: " +
          ranked.map(([id, v]) => `${personaName.get(id) ?? id} ${v.length}`).join(", "),
      };
    else
      d = {
        persona: ranked[0][0],
        topic,
        reason: `${ranked[0][1].length} of ${inside.length} videos made with ${personaName.get(ranked[0][0]) ?? "persona " + ranked[0][0]} (plan look → persona)`,
        minority: ranked.slice(1).flatMap(([, v]) => v),
      };
    decided.set(f.id, d);
    return d;
  };
  for (const f of own) decide(f);
  const sessions = new Map<string, string>();
  for (const f of own) {
    const d = decided.get(f.id)!;
    const parent = f.parent_id && !system.has(f.parent_id) ? f.parent_id : null;
    const parentD = parent ? decided.get(parent) : null;
    let to: string,
      name = f.name;
    if (d.tests) to = roots.tests;
    else if (parent && parentD && !parentD.tests && parentD.persona === d.persona) continue;
    else if (d.persona != null && roots.personas.has(d.persona)) {
      to = roots.personas.get(d.persona)!;
      name = sessionName(personaName.get(d.persona) ?? null, d.topic, f.created_at);
    } else to = roots.unassigned;
    if (f.parent_id === to && name === f.name) continue;
    taken.get(f.parent_id || "")?.delete(f.name);
    name = unique(to, name);
    if (d.persona != null) sessions.set(`${d.persona}|${name}`, f.id);
    out.folders.push({
      id: f.id,
      name,
      from: { parent_id: f.parent_id, name: f.name },
      to: { parent_id: to, name },
      reason: d.reason,
    });
  }
  const sessionFor = (persona: number, topic: string, at: number, near?: string) => {
    const key = `${persona}|${sessionName(personaName.get(persona) ?? null, topic, at)}`;
    if (sessions.has(key)) return sessions.get(key)!;
    const child = near && own.find((c) => c.parent_id === near && decided.get(c.id)?.persona === persona);
    if (child) return (sessions.set(key, child.id), child.id);
    const root = roots.personas.get(persona)!;
    const id = newId();
    const name = unique(root, key.slice(key.indexOf("|") + 1));
    out.create.push({ id, name, parent_id: root, kind: "session", persona_id: persona, created_at: at });
    sessions.set(key, id);
    return id;
  };
  for (const p of live) {
    const fx = facts.get(p.id)!;
    const folder = p.folder_id ? byId.get(p.folder_id) : null;
    const inSystem = !!p.folder_id && system.has(p.folder_id);
    if (inSystem) continue;
    if (isTestName(p.name) && !p.archived_at) {
      if (folder && decided.get(folder.id)?.tests) continue;
      out.projects.push({ id: p.id, name: p.name, from: p.folder_id, to: roots.tests, reason: "test video" });
      continue;
    }
    if (folder) {
      const d = decided.get(folder.id);
      if (d?.minority?.includes(p.id) && fx.persona != null && roots.personas.has(fx.persona)) {
        const to = sessionFor(fx.persona, d.topic, p.created_at, folder.id);
        out.projects.push({
          id: p.id,
          name: p.name,
          from: p.folder_id,
          to,
          reason: `made with ${personaName.get(fx.persona)} in a ${personaName.get(d.persona!)} folder`,
        });
      }
      continue;
    }
    if (p.archived_at) continue;
    if (fx.persona != null && roots.personas.has(fx.persona)) {
      const topic = topicOf([...fx.names, p.name], [fx.brand]);
      out.projects.push({
        id: p.id,
        name: p.name,
        from: null,
        to: sessionFor(fx.persona, topic, p.created_at),
        reason: `made with ${personaName.get(fx.persona)} (plan look → persona)`,
      });
    } else
      out.projects.push({
        id: p.id,
        name: p.name,
        from: null,
        to: roots.unassigned,
        reason: fx.names.length
          ? "its plan uses a photo, not a persona or look"
          : "no plan, look or source video links it to a persona",
      });
  }
  return out;
}
async function snapshot(env: Env): Promise<Snapshot> {
  const all = async <T>(sql: string) => (await env.DB.prepare(sql).all<T>()).results;
  const [folders, projects, variations, copies, hooks, plans, brands] = await Promise.all([
    all<Snapshot["folders"][number]>(
      "SELECT id,name,parent_id,created_at,kind,persona_id FROM folders WHERE deleted_at IS NULL",
    ),
    all<Snapshot["projects"][number]>(
      "SELECT id,name,folder_id,created_at,archived_at FROM projects WHERE deleted_at IS NULL",
    ),
    all<{
      project_id: string;
      source_id: string;
    }>("SELECT project_id,source_id FROM project_variations"),
    all<{
      project_id: string;
      source_id: string;
    }>("SELECT project_id,source_id FROM project_copies"),
    all<{
      project_id: string;
      plan_id: string;
    }>("SELECT project_id,plan_id FROM hook_projects"),
    all<{
      id: string;
      name: string;
      project_id: string | null;
      created_at: number;
      personaId: number | null;
      avatarId: string | null;
      avatar: string | null;
      brandId: string | null;
      src: string | null;
      hooksSource: string | null;
    }>(`SELECT id,name,project_id,created_at,json_extract(data,'$.personaId') personaId,json_extract(data,'$.avatarId') avatarId,
        json_extract(data,'$.avatar') avatar,json_extract(data,'$.brandId') brandId,json_extract(data,'$.from') src,
        json_extract(data,'$.hooks.source') hooksSource FROM plans WHERE deleted_at IS NULL ORDER BY created_at`),
    all<{
      id: string;
      name: string;
    }>("SELECT id,name FROM brands"),
  ]);
  const dir = await listPersonas(env);
  const projectPlan: Record<string, string> = {};
  for (const p of plans) if (p.project_id) projectPlan[p.project_id] = p.id;
  return {
    folders,
    projects,
    variations: Object.fromEntries(variations.map((v) => [v.project_id, v.source_id])),
    copies: Object.fromEntries(copies.map((v) => [v.project_id, v.source_id])),
    hookPlan: Object.fromEntries(hooks.map((h) => [h.project_id, h.plan_id])),
    projectPlan,
    plans: Object.fromEntries(
      plans.map((p) => [
        p.id,
        {
          name: p.name,
          personaId: p.personaId,
          avatarId: p.avatarId,
          avatar: p.avatar,
          brandId: p.brandId,
          from: p.src,
          hooksSource: p.hooksSource,
        },
      ]),
    ),
    lookPersona: Object.fromEntries(dir.avatars.map((a) => [a.id, a.ambiguous ? null : a.persona_id])),
    personas: dir.personas.map((p) => ({ id: p.id, name: p.name })),
    brands,
  };
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
export async function organiseApi(
  req: Request,
  env: Env,
  p: string,
  who: {
    name: string;
  },
): Promise<Response | null> {
  if (!p.startsWith("/api/organise")) return null;
  const m = req.method;
  if (p === "/api/organise" && m === "GET") {
    const r = await ensureRoots(env, who.name);
    return json({
      ok: true,
      roots: {
        personas: [...r.personas].map(([persona_id, f]) => ({ id: f.id, persona_id, name: f.name })),
        unassigned: r.unassigned,
        tests: r.tests,
      },
      retired: r.retired,
    });
  }
  if (p === "/api/organise/log" && m === "GET") {
    const batch =
      new URL(req.url).searchParams.get("batch") ||
      (
        await env.DB.prepare("SELECT batch FROM organise_log ORDER BY id DESC LIMIT 1").first<{
          batch: string;
        }>()
      )?.batch ||
      "";
    const rows = (await env.DB.prepare("SELECT * FROM organise_log WHERE batch=? ORDER BY id").bind(batch).all())
      .results;
    return json({ ok: true, batch, log: rows });
  }
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (p === "/api/organise/migrate" && m === "POST") {
    const r = await ensureRoots(env, who.name);
    const s = await snapshot(env);
    const plan = planMigration(s, {
      personas: new Map([...r.personas].map(([k, v]) => [k, v.id])),
      unassigned: r.unassigned,
      tests: r.tests,
    });
    const label = new Map(s.folders.map((f) => [f.id, f.name]));
    for (const c of plan.create) label.set(c.id, c.name);
    for (const f of plan.folders) label.set(f.id, f.name);
    const path = (id: string | null): string => {
      const f = s.folders.find((x) => x.id === id) ?? plan.create.find((x) => x.id === id);
      const moved = plan.folders.find((x) => x.id === id);
      const parent = moved ? moved.to.parent_id : (f?.parent_id ?? null);
      return id ? (parent ? path(parent) + " / " : "") + (label.get(id) ?? id) : "Projects";
    };
    const counts = {
      folders_moved: plan.folders.length,
      folders_created: plan.create.length,
      videos_moved: plan.projects.length,
      to_unassigned:
        plan.folders.filter((f) => f.to.parent_id === r.unassigned).length +
        plan.projects.filter((x) => x.to === r.unassigned).length,
      to_tests:
        plan.folders.filter((f) => f.to.parent_id === r.tests).length +
        plan.projects.filter((x) => x.to === r.tests).length,
    };
    const readable = {
      folders: plan.folders.map((f) => ({ ...f, to_path: path(f.id) })),
      projects: plan.projects.map((x) => ({ ...x, to_path: path(x.to) })),
      create: plan.create.map((c) => ({ ...c, path: path(c.id) })),
    };
    if (b.apply !== true) return json({ ok: true, dry_run: true, counts, plan: readable });
    const batch = "o" + rid(9),
      at = Date.now();
    const log = (target: string, id: string, field: string, from: unknown, to: unknown, reason: string) =>
      env.DB.prepare(
        "INSERT INTO organise_log(batch,at,by,target,target_id,field,old_value,new_value,reason) VALUES(?,?,?,?,?,?,?,?,?)",
      ).bind(
        batch,
        at,
        who.name,
        target,
        id,
        field,
        from == null ? null : String(from),
        to == null ? null : String(to),
        reason,
      );
    const w: D1PreparedStatement[] = [];
    for (const c of plan.create)
      w.push(
        env.DB.prepare(
          "INSERT INTO folders(id,name,parent_id,created_by,created_at,updated_at,kind,persona_id) VALUES(?,?,?,?,?,?,'session',?)",
        ).bind(c.id, c.name, c.parent_id, who.name, c.created_at, at, c.persona_id),
        log("folder", c.id, "created", null, c.parent_id, "new session folder for loose videos"),
      );
    for (const f of plan.folders)
      w.push(
        env.DB.prepare(
          "UPDATE folders SET parent_id=?, name=?, former_name=COALESCE(former_name,?), kind=CASE WHEN ? THEN 'session' ELSE kind END, persona_id=?, updated_at=? WHERE id=? AND deleted_at IS NULL",
        ).bind(
          f.to.parent_id,
          f.to.name,
          f.from.name,
          Number(f.to.parent_id !== r.unassigned && f.to.parent_id !== r.tests),
          [...r.personas].find(([, v]) => v.id === f.to.parent_id)?.[0] ?? null,
          at,
          f.id,
        ),
        log("folder", f.id, "parent_id", f.from.parent_id, f.to.parent_id, f.reason),
        log("folder", f.id, "name", f.from.name, f.to.name, f.reason),
      );
    for (const x of plan.projects)
      w.push(
        env.DB.prepare("UPDATE projects SET folder_id=? WHERE id=? AND deleted_at IS NULL").bind(x.to, x.id),
        log("project", x.id, "folder_id", x.from, x.to, x.reason),
      );
    await env.DB.batch(w);
    return json({ ok: true, batch, counts, plan: readable });
  }
  if (p === "/api/organise/undo" && m === "POST") {
    const batch = String(b.batch || "");
    const rows = (
      await env.DB.prepare("SELECT * FROM organise_log WHERE batch=? AND undone_at IS NULL ORDER BY id DESC")
        .bind(batch)
        .all<{
          id: number;
          target: string;
          target_id: string;
          field: string;
          old_value: string | null;
          new_value: string | null;
        }>()
    ).results;
    if (!rows.length) return json({ ok: false, error: "Nothing to undo in that batch" }, 404);
    let undone = 0;
    const skipped: string[] = [];
    const at = Date.now();
    for (const r of rows) {
      const q =
        r.target === "project" && r.field === "folder_id"
          ? env.DB.prepare("UPDATE projects SET folder_id=? WHERE id=? AND folder_id IS ?").bind(
              r.old_value,
              r.target_id,
              r.new_value,
            )
          : r.field === "parent_id"
            ? env.DB.prepare("UPDATE folders SET parent_id=?, updated_at=? WHERE id=? AND parent_id IS ?").bind(
                r.old_value,
                at,
                r.target_id,
                r.new_value,
              )
            : r.field === "retired"
              ? env.DB.prepare(
                  `UPDATE folders SET deleted_at=NULL, updated_at=? WHERE id=? AND deleted_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM folders o WHERE o.kind='persona' AND o.persona_id=folders.persona_id AND o.deleted_at IS NULL)`,
                ).bind(at, r.target_id)
              : r.field === "name"
                ? env.DB.prepare(
                    "UPDATE folders SET name=?, kind=NULL, persona_id=NULL, former_name=NULL, updated_at=? WHERE id=? AND name=?",
                  ).bind(r.old_value, at, r.target_id, r.new_value)
                : env.DB.prepare(
                    `UPDATE folders SET deleted_at=? WHERE id=? AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM projects WHERE folder_id=? AND deleted_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM folders WHERE parent_id=? AND deleted_at IS NULL)`,
                  ).bind(at, r.target_id, r.target_id, r.target_id);
      const res = await q.run();
      if (res.meta.changes) {
        undone++;
        await env.DB.prepare("UPDATE organise_log SET undone_at=? WHERE id=?").bind(at, r.id).run();
      } else skipped.push(`${r.target} ${r.target_id} ${r.field}`);
    }
    return json({ ok: true, batch, undone, skipped });
  }
  return json({ ok: false, error: "not found" }, 404);
}
