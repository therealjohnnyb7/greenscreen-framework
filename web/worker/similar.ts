import { endpoint, similarReady } from "./integrations.ts";
export interface SimEnv {
  DB: D1Database;
  SIMILAR_URL?: string;
  SIMILAR_TOKEN?: string;
}
type Who = {
  name: string;
};
export interface Score {
  job_id: string;
  project_id: string | null;
  check_id: string;
  grade: number;
  result: "PASS" | "FLAG";
  signal: string | null;
  vs_job: string | null;
  vs_project: string | null;
  vs_name: string | null;
  checked_at: number;
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const OFF = "Uniqueness checks are off. Set SIMILAR_URL and SIMILAR_TOKEN on the Worker.";
const err = (error: string, status = 400) => json({ ok: false, error }, status);
const SIGNALS: Record<string, string> = {
  words_sim: "same words",
  hook_sim: "same hook",
  chroma_sim: "same voice audio",
  sscd_mean: "same picture",
};
async function dash(env: SimEnv, method: string, path: string, body?: unknown) {
  if (!similarReady(env)) throw Object.assign(new Error(OFF), { status: 503 });
  const r = await fetch(endpoint(env.SIMILAR_URL)! + path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      authorization: `Bearer ${env.SIMILAR_TOKEN}`,
      "content-type": "application/json",
      "x-agent-name": "greenscreen",
    },
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok)
    throw Object.assign(new Error(d.error || `similarity service: HTTP ${r.status}`), { status: r.status, data: d });
  return d;
}
function shape(c: any) {
  const items: any[] = c.items || [];
  const at = (n: number | null | undefined) =>
    n === null || n === undefined ? null : items.find((i) => i.n === n) || null;
  const videos = (c.result?.videos || []).map((v: any) => {
    const it = at(v.n),
      vs = at(v.vs_n);
    return {
      name: it?.name ?? null,
      project_id: it?.project ?? null,
      job_id: it?.job ?? null,
      upload: !!it?.key,
      grade: v.grade,
      result: v.result,
      signal: v.signal,
      reason: v.signal ? `${SIGNALS[v.signal] || v.signal} as ${vs?.name ?? "another video"}` : null,
      vs: vs ? { name: vs.name, project_id: vs.project ?? null, job_id: vs.job ?? null } : null,
    };
  });
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    progress: c.progress ?? null,
    error: c.error ?? null,
    created: c.created,
    done: c.done ?? null,
    items: items.map((i) => ({
      n: i.n,
      role: i.role,
      name: i.name,
      project_id: i.project ?? null,
      job_id: i.job ?? null,
    })),
    videos,
    flagged: videos.filter((v: any) => v.result === "FLAG").length,
    pairs: c.result?.pairs?.length
      ? c.result.pairs.map((p: any) => ({ ...p, a: at(p.a)?.job ?? at(p.a)?.name, b: at(p.b)?.job ?? at(p.b)?.name }))
      : [],
    url: typeof c.url === "string" ? c.url : null,
  };
}
async function store(env: SimEnv, c: any, by?: string) {
  const s = shape(c);
  const finished = c.status === "done" || c.status === "error";
  await env.DB.prepare(
    `INSERT INTO similar_checks (id, name, status, created_by, created_at, done_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status, done_at=excluded.done_at, data=excluded.data`,
  )
    .bind(
      s.id,
      s.name,
      s.status,
      by || "",
      s.created || Date.now(),
      finished ? s.done || Date.now() : null,
      JSON.stringify(s),
    )
    .run();
  if (c.status === "done") {
    const now = Date.now();
    const rows = s.videos
      .filter((v: any) => v.job_id)
      .map((v: any) =>
        env.DB.prepare(
          `INSERT INTO job_scores (job_id, project_id, check_id, grade, result, signal, vs_job, vs_project, vs_name, checked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET project_id=excluded.project_id, check_id=excluded.check_id,
        grade=excluded.grade, result=excluded.result, signal=excluded.signal, vs_job=excluded.vs_job, vs_project=excluded.vs_project,
        vs_name=excluded.vs_name, checked_at=excluded.checked_at WHERE excluded.grade >= job_scores.grade OR job_scores.check_id = excluded.check_id`,
        ).bind(
          v.job_id,
          v.project_id,
          s.id,
          v.grade,
          v.result,
          v.signal,
          v.vs?.job_id ?? null,
          v.vs?.project_id ?? null,
          v.vs?.name ?? null,
          now,
        ),
      );
    if (rows.length) await env.DB.batch(rows);
  }
  return s;
}
async function refresh(env: SimEnv, id: string) {
  try {
    return await store(env, (await dash(env, "GET", `/api/similar/checks/${id}`)).check);
  } catch (e: any) {
    if (e.status !== 404) throw e;
    await env.DB.prepare("UPDATE similar_checks SET status='gone', done_at=? WHERE id=?").bind(Date.now(), id).run();
    return null;
  }
}
export async function scoresFor(env: SimEnv, jobIds: string[]): Promise<Map<string, Score>> {
  const out = new Map<string, Score>();
  const ids = [...new Set(jobIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT * FROM job_scores WHERE job_id IN (${part.map(() => "?").join(",")})`)
      .bind(...part)
      .all<Score>();
    for (const s of r.results) out.set(s.job_id, s);
  }
  return out;
}
export const scoreOut = (s: Score | undefined) =>
  s
    ? {
        grade: s.grade,
        result: s.result,
        signal: s.signal,
        check: s.check_id,
        checked_at: s.checked_at,
        reason: s.signal ? `${SIGNALS[s.signal] || s.signal} as ${s.vs_name ?? "another video"}` : null,
        vs: s.vs_job || s.vs_name ? { name: s.vs_name, project_id: s.vs_project, job_id: s.vs_job } : null,
      }
    : null;
export async function similarCron(env: SimEnv) {
  if (!similarReady(env)) return;
  const r = await env.DB.prepare(
    "SELECT id FROM similar_checks WHERE status IN ('queued','running') ORDER BY created_at LIMIT 10",
  ).all<{
    id: string;
  }>();
  for (const c of r.results) await refresh(env, c.id).catch((e) => console.error("similar refresh", c.id, e));
}
const okItem = (x: any) =>
  x &&
  typeof x === "object" &&
  ((typeof x.project === "string" && /^p[a-z0-9]{9}$/.test(x.project)) ||
    (typeof x.folder === "string" && /^f[a-z0-9]{9}$/.test(x.folder)) ||
    (typeof x.job === "string" && /^j[a-z0-9]{11}$/.test(x.job)));
const clean = (x: any) => (x.job ? { job: x.job } : x.project ? { project: x.project } : { folder: x.folder });
export async function similarApi(req: Request, env: SimEnv, url: URL, p: string, who: Who): Promise<Response | null> {
  if (!p.startsWith("/api/similar")) return null;
  const m = req.method;
  try {
    if (p === "/api/similar" && m === "POST") {
      if (!similarReady(env)) return err(OFF, 503);
      const b: any = await req.json().catch(() => ({}));
      const fresh = Array.isArray(b.new) ? b.new : [];
      const against = Array.isArray(b.against) ? b.against : [];
      if (!fresh.length) return err("give at least one item in new: {project} | {folder} | {job}");
      if (![...fresh, ...against].every(okItem))
        return err('each item is {project: "p…"}, {folder: "f…"} or {job: "j…"}');
      const d = await dash(env, "POST", "/api/similar/checks", {
        name: typeof b.name === "string" ? b.name.slice(0, 120) : undefined,
        new: fresh.map(clean),
        against: against.map(clean),
      });
      return json({ ok: true, check: await store(env, d.check, who.name), skipped: d.skipped || [] });
    }
    if (p === "/api/similar" && m === "GET") {
      const lim = Math.min(Number(url.searchParams.get("limit")) || 30, 100);
      const r = await env.DB.prepare("SELECT data FROM similar_checks ORDER BY created_at DESC LIMIT ?").bind(lim).all<{
        data: string;
      }>();
      return json({
        ok: true,
        checks: r.results.map((x) => {
          const c = JSON.parse(x.data);
          delete c.pairs;
          return c;
        }),
      });
    }
    if (p === "/api/similar/scores" && m === "GET") {
      const pid = url.searchParams.get("project");
      const jobs = (url.searchParams.get("jobs") || "").split(",").filter((j) => /^j[a-z0-9]{11}$/.test(j));
      const rows = pid
        ? (
            await env.DB.prepare("SELECT * FROM job_scores WHERE project_id=? ORDER BY checked_at DESC")
              .bind(pid)
              .all<Score>()
          ).results
        : [...(await scoresFor(env, jobs)).values()];
      return json({
        ok: true,
        scores: rows.map((s) => ({ job_id: s.job_id, project_id: s.project_id, ...scoreOut(s) })),
      });
    }
    const cm = p.match(/^\/api\/similar\/([a-z0-9]{6,20})$/);
    if (cm && m === "GET") {
      const row = await env.DB.prepare("SELECT status, data FROM similar_checks WHERE id=?").bind(cm[1]).first<{
        status: string;
        data: string;
      }>();
      if (!row) return err("check not found", 404);
      if (similarReady(env) && (row.status === "queued" || row.status === "running")) {
        const c = await refresh(env, cm[1]);
        if (c) return json({ ok: true, check: c });
      }
      return json({ ok: true, check: JSON.parse(row.data) });
    }
    return err("not found", 404);
  } catch (e: any) {
    return err(e.message, e.status && e.status < 500 ? e.status : 502);
  }
}
export const SIMILAR_HELP = {
  about:
    "Uniqueness score per render: will TikTok / Instagram see these videos as the same video? Off until SIMILAR_URL and SIMILAR_TOKEN are set. The service must answer POST /api/similar/checks and GET /api/similar/checks/<id> (Bearer SIMILAR_TOKEN); it gets project, folder or job ids and reads the videos with its own agent token.",
  endpoints: {
    "POST /api/similar":
      "{name?, new: [ITEM...], against?: [ITEM...]} -> {check, skipped}. ITEM = {project: 'p…'} (newest final render) | {folder: 'f…'} (every project in that folder with a final render) | {job: 'j…'} (one finished render). Each pair of new videos is compared, and each new video with each against video (e.g. what is posted).",
    "GET /api/similar": "recent checks",
    "GET /api/similar/<id>":
      "check: status queued|running|done|error, videos [{name, project_id, job_id, grade, result PASS|FLAG, signal, reason, vs}], pairs (every metric)",
    "GET /api/similar/scores?project=p…|jobs=j…,j…": "saved score per render job",
  },
  scores:
    "Each finished check saves a score on its render jobs; a job keeps its highest grade over all checks (a later check against fewer videos does not clear a FLAG). Projects (GET /api/projects -> last_render.similar) and jobs (GET /api/projects/<id> -> jobs[].similar) carry it: {grade, result, signal, reason, vs, check}. FLAG at grade >= 0.8. Signals: words_sim (same transcript), hook_sim (same first 3 s), chroma_sim (same voice audio, speed and pitch searched), sscd_mean (same picture).",
};
