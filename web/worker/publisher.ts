import { fillCopy } from "./publisherCopy.ts";
import { endpoint, publisherReady } from "./integrations.ts";
export interface PublisherEnv {
  OLLAMA_API_KEY?: string;
  DB: D1Database;
  MEDIA: R2Bucket;
  PUBLISHER_URL?: string;
  PUBLISHER_API_KEY?: string;
}
interface Who {
  name: string;
}
export interface PublisherKit {
  defer: (task: Promise<unknown>) => void;
  queueRender: (
    projectId: string,
    by: string,
  ) => Promise<
    | {
        id: string;
      }
    | string
  >;
}
const OFF = "Publishing is off. Set PUBLISHER_URL and PUBLISHER_API_KEY on the Worker.";
const DIRECT_MAX = 95 * 1024 * 1024;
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
const rid = () => "s" + crypto.randomUUID().replace(/-/g, "").slice(0, 11);
const MAX_JOB = `kind='render' AND quality='final' AND json_extract(spec,'$.style.size')='max' AND (status IN ('queued','running')
  OR (status='done' AND json_extract(result,'$.output_key') IS NOT NULL AND json_extract(result,'$.preset')='max'))`;
const DEAD = ["failed", "expired", "overflow", "cancelled"];
export const PUBLISHER_HELP = {
  about:
    "Send final exports to a posting pool of your own publisher service. Off until PUBLISHER_URL and PUBLISHER_API_KEY are set (GET /api/me -> features.publisher). Blank titles and captions are generated from the exported scenes. A slideshow sends its ordered photos and vertical video together in one pool item. Videos always go at Max quality: a project with no Max export of its current version is exported first (the send waits, the page can close).",
  service:
    "What the service at PUBLISHER_URL must answer (Bearer PUBLISHER_API_KEY): GET /api/pools; POST /api/uploads/direct?type=video|image (raw body) -> {key}; GET /m/<key>; POST /api/pools/<id>/items (Idempotency-Key); GET /api/pools/<id>/items?ids=a,b; DELETE /api/pools/<id>/items/<item>.",
  endpoints: {
    "GET /api/publisher/pools":
      "{pools: [{id, name, status (active | paused), waiting, accounts: [name]}]}: the pools Green Screen can send to.",
    "POST /api/publisher/queue":
      "{pool, items: [{project, rev? (default: current), job? (a done final export instead of project; one below Max quality is exported again), title? (YouTube title / first line, max 100), caption? (max 2200), score? (higher = posted first)}] (1-100)} -> {batch, results: [{project, send?, result: queued | already in pool | failed, error?}]}",
    "GET /api/publisher/sends?project=<id>":
      "this project's sends, newest first: {id, job_id, pool_name, title, caption, status (queued: export running | sending | waiting: in the pool | assigned: given to an account, post planned | published | failed | expired | overflow | cancelled), account, post_at, permalink, note}",
    "GET /api/publisher/activity": "your sends still on their way, and the last 24 hours of finished ones",
    "POST /api/publisher/sends/<id>/cancel":
      "take a send out: before it reaches the publisher, or while it still waits in the pool",
  },
};
class PublisherError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
async function call(
  env: PublisherEnv,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<any> {
  const base = endpoint(env.PUBLISHER_URL);
  if (!base || !env.PUBLISHER_API_KEY) throw new PublisherError(503, OFF);
  const raw = body instanceof ReadableStream;
  const r = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${env.PUBLISHER_API_KEY}`,
      ...(body && !raw ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body == null ? undefined : raw ? (body as ReadableStream) : JSON.stringify(body),
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new PublisherError(r.status, `Publisher: ${d.error || `HTTP ${r.status}`}`.slice(0, 300));
  return d;
}
const retryable = (e: unknown) => !(e instanceof PublisherError) || e.code >= 500 || [408, 429].includes(e.code);
const out = (r: any) => ({
  id: r.id,
  project_id: r.project_id,
  job_id: r.job_id || null,
  pool_id: r.pool_id,
  pool_name: r.pool_name,
  title: r.title,
  caption: r.caption,
  score: r.score,
  status: r.status,
  item: r.remote_item,
  post: r.remote_post,
  account: r.account,
  post_at: r.post_at,
  permalink: r.permalink,
  note: r.note,
  created_by: r.created_by,
  created_at: r.created_at,
  updated_at: r.updated_at,
});
async function pools(env: PublisherEnv) {
  const d = await call(env, "GET", "/api/pools");
  return (d.pools || []).map((p: any) => ({
    id: p.id,
    name: p.name,
    status: p.status,
    waiting: p.stats?.upcoming ?? p.stats?.waiting ?? 0,
    accounts: (p.accounts || []).map((a: any) => (a.username ? `@${a.username}` : a.name || a.account_id)),
  }));
}
interface Item {
  project?: string;
  rev?: number;
  job?: string;
  title?: string;
  caption?: string;
  score?: number;
}
async function enqueue(
  env: PublisherEnv,
  kit: PublisherKit,
  pool: {
    id: string;
    name: string;
  },
  items: Item[],
  by: string,
) {
  const batch = crypto.randomUUID().slice(0, 8);
  const results = [];
  for (const it of items) {
    try {
      let jobId = "",
        projectId = String(it.project || ""),
        rev = it.rev;
      if (it.job) {
        const j = await env.DB.prepare(
          "SELECT id, project_id, project_rev, json_extract(result,'$.preset') preset FROM jobs WHERE id=? AND kind='render' AND quality='final' AND status='done'",
        )
          .bind(it.job)
          .first<{
            id: string;
            project_id: string;
            project_rev: number;
            preset: string | null;
          }>();
        if (!j) throw new Error("job: not a finished Export");
        projectId = j.project_id;
        rev = j.project_rev;
        if (j.preset === "max") jobId = j.id;
      }
      const proj = await env.DB.prepare("SELECT id, rev FROM projects WHERE id=? AND deleted_at IS NULL")
        .bind(projectId)
        .first<{
          id: string;
          rev: number;
        }>();
      if (!proj && !jobId) throw new Error("project not found");
      if (!Number.isInteger(rev)) rev = proj!.rev;
      const alive = await env.DB.prepare(
        `SELECT s.* FROM publisher_sends s LEFT JOIN jobs j ON j.id=s.job_id WHERE s.project_id=? AND s.pool_id=? AND (s.job_id=? OR j.project_rev=?)
        AND s.status NOT IN (${DEAD.map(() => "?").join(",")}) LIMIT 1`,
      )
        .bind(projectId, pool.id, jobId, rev, ...DEAD)
        .first<any>();
      if (alive) {
        results.push({ project: projectId, result: "already in pool", send: out(alive) });
        continue;
      }
      if (!jobId) {
        const j = await env.DB.prepare(
          `SELECT id FROM jobs WHERE project_id=? AND project_rev=? AND ${MAX_JOB} ORDER BY created_at DESC LIMIT 1`,
        )
          .bind(projectId, rev)
          .first<{
            id: string;
          }>();
        if (j) jobId = j.id;
        else if (rev !== proj!.rev) throw new Error("this version has no Max export; send the current version");
        else {
          const q = await kit.queueRender(projectId, by);
          if (typeof q === "string") throw new Error(q);
          jobId = q.id;
        }
      }
      const id = rid();
      const score =
        typeof it.score === "number" && Number.isFinite(it.score) ? Math.max(-1000, Math.min(1000, it.score)) : null;
      await env.DB.prepare(
        `INSERT INTO publisher_sends (id, batch, project_id, job_id, pool_id, pool_name, title, caption, score, status, created_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?, 'queued', ?, ?, ?)`,
      )
        .bind(
          id,
          batch,
          projectId,
          jobId,
          pool.id,
          pool.name,
          String(it.title || "")
            .trim()
            .slice(0, 100),
          String(it.caption || "").slice(0, 2200),
          score,
          by,
          now(),
          now(),
        )
        .run();
      results.push({
        project: projectId,
        result: "queued",
        send: out(await env.DB.prepare("SELECT * FROM publisher_sends WHERE id=?").bind(id).first()),
      });
    } catch (e) {
      results.push({ project: it.project || it.job, result: "failed", error: (e as Error).message });
    }
  }
  return { batch, results };
}
async function deliver(
  env: PublisherEnv,
  s: any,
  job: {
    result: string;
    spec: string;
  },
) {
  const r = parse<{
    output_key?: string;
    poster_key?: string;
    slide_keys?: string[];
    filename?: string;
    size?: number;
  } | null>(job.result, null);
  if (!r?.output_key) throw new PublisherError(400, "this export has no file");
  const proj = await env.DB.prepare("SELECT name FROM projects WHERE id=?").bind(s.project_id).first<{
    name: string;
  }>();
  const spec = JSON.parse(job.spec);
  if (
    spec.slideshow &&
    (!Array.isArray(r.slide_keys) ||
      r.slide_keys.length !== spec.scenes.length ||
      r.slide_keys.length < 2 ||
      r.slide_keys.length > 10)
  )
    throw new PublisherError(400, "Incomplete slideshow. Export it again before sending.");
  const copy = await fillCopy(env, s, spec, proj?.name ?? "");
  if (!r.poster_key) throw new PublisherError(400, "this export has no poster. Export it again.");
  const upload = async (source: string, image: boolean, slide = false) => {
    const obj = await env.MEDIA.get(source);
    if (!obj)
      throw new PublisherError(400, image ? "export poster missing from storage" : "export file missing from storage");
    if (obj.size > DIRECT_MAX) throw new PublisherError(400, "The upload takes 95 MB at most");
    const { readable, writable } = new FixedLengthStream(obj.size);
    const [up] = await Promise.all([
      call(
        env,
        "POST",
        slide
          ? "/api/uploads/direct?type=image"
          : image
            ? "/api/uploads/direct?type=image&for=story"
            : "/api/uploads/direct?type=video",
        readable,
        { "content-type": image ? "image/jpeg" : "video/mp4" },
      ),
      obj.body.pipeTo(writable),
    ]);
    if (!up.key) throw Error("The publisher did not return an upload key.");
    if (!slide)
      await env.DB.prepare(
        image
          ? "UPDATE publisher_sends SET remote_thumb_key=? WHERE id=?"
          : "UPDATE publisher_sends SET remote_key=? WHERE id=?",
      )
        .bind(up.key, s.id)
        .run();
    return up.key as string;
  };
  const thumb = s.remote_thumb_key || (await upload(r.poster_key, true));
  const key = s.remote_key || (await upload(r.output_key, false));
  const name = r.filename && /^[\w .-]{1,120}$/.test(r.filename) ? r.filename : `${proj?.name || s.job_id}.mp4`;
  const base = endpoint(env.PUBLISHER_URL);
  const body: Record<string, unknown> = {
    media_url: `${base}/m/${key}`,
    thumb_url: `${base}/m/${thumb}`,
    caption: copy.caption,
    file_name: name.slice(0, 200),
    meta: {
      source: "Green Screen",
      project_id: s.project_id,
      project: proj?.name ?? null,
      job_id: s.job_id,
      send_id: s.id,
      batch: s.batch,
      by: s.created_by,
    },
  };
  if (spec.slideshow) {
    const keys = parse<string[]>(s.remote_slide_keys, []);
    for (const source of r.slide_keys!.slice(keys.length)) {
      keys.push(await upload(source, true, true));
      await env.DB.prepare("UPDATE publisher_sends SET remote_slide_keys=?, updated_at=? WHERE id=?")
        .bind(JSON.stringify(keys), now(), s.id)
        .run();
    }
    body.slides = keys;
  }
  body.youtube_title = copy.title;
  if (s.score != null) body.score = s.score;
  const item = await call(env, "POST", `/api/pools/${s.pool_id}/items`, body, { "idempotency-key": `gs-${s.id}` });
  return itemFields(item);
}
function itemFields(i: any) {
  const post = i.post || null;
  const targets: any[] = post?.targets || [];
  let status = i.status === "assigning" ? "waiting" : (i.status as string);
  const open = targets.filter((t) => ["waiting", "pending", "processing"].includes(t.status));
  if (status === "assigned") {
    if (post?.status === "cancelled") status = "cancelled";
    else if (!open.length) {
      if (targets.some((t) => t.status === "published")) status = "published";
      else if (targets.some((t) => t.status === "failed")) status = "failed";
      else if (["published", "failed"].includes(post?.status)) status = post.status;
    }
  }
  const next = open
    .map((t) => t.due_at)
    .filter(Number.isFinite)
    .sort((a, b) => a - b)[0];
  const published = targets
    .filter((t) => t.status === "published")
    .map((t) => t.published_at)
    .filter(Number.isFinite);
  const link = post?.permalink || targets.find((t) => t.permalink)?.permalink || null;
  const errText = i.error || (status === "failed" ? targets.map((t) => t.error).filter(Boolean)[0] : null) || null;
  return {
    status,
    remote_item: i.id as string,
    remote_post: (i.post_id as string) || null,
    account: (i.account_name as string) || null,
    post_at:
      status === "assigned"
        ? (next ?? post?.scheduled_at ?? null)
        : published.length
          ? Math.min(...published)
          : post?.published_at || post?.scheduled_at || null,
    permalink: link,
    note: errText ? String(errText).slice(0, 300) : null,
  };
}
async function save(env: PublisherEnv, id: string, f: ReturnType<typeof itemFields>) {
  await env.DB.prepare(
    "UPDATE publisher_sends SET status=?, remote_item=?, remote_post=?, account=?, post_at=?, permalink=?, note=?, updated_at=? WHERE id=?",
  )
    .bind(f.status, f.remote_item, f.remote_post, f.account, f.post_at, f.permalink, f.note, now(), id)
    .run();
}
export async function publisherCron(env: PublisherEnv) {
  if (!publisherReady(env)) return;
  const rows = (
    await env.DB.prepare(
      `SELECT s.*, j.status AS job_status, j.error AS job_error, j.result AS job_result, j.spec AS job_spec
    FROM publisher_sends s JOIN jobs j ON j.id = s.job_id WHERE j.status IN ('done','cancelled','failed')
    AND (s.status='queued' OR (s.status='sending' AND s.updated_at<?)) ORDER BY s.updated_at, s.rowid LIMIT 12`,
    )
      .bind(now() - 300000)
      .all<any>()
  ).results;
  const one = async (s: any) => {
    const claim = await env.DB.prepare(
      "UPDATE publisher_sends SET status='sending', updated_at=? WHERE id=? AND status=? AND updated_at=?",
    )
      .bind(now(), s.id, s.status, s.updated_at)
      .run();
    if (!claim.meta.changes) return;
    if (s.job_status !== "done") {
      const next = await env.DB.prepare(
        "SELECT n.id FROM jobs o JOIN jobs n ON n.project_id = o.project_id AND n.project_rev = o.project_rev AND n.kind='render' AND n.quality='final' AND n.created_at > o.created_at AND n.status IN ('queued','running','done') AND json_extract(n.spec,'$.style.size')='max' WHERE o.id=? ORDER BY n.created_at DESC LIMIT 1",
      )
        .bind(s.job_id)
        .first<{
          id: string;
        }>();
      if (next)
        await env.DB.prepare("UPDATE publisher_sends SET job_id=?, status='queued', updated_at=? WHERE id=?")
          .bind(next.id, now(), s.id)
          .run();
      else
        await env.DB.prepare("UPDATE publisher_sends SET status='failed', note=?, updated_at=? WHERE id=?")
          .bind(`export ${s.job_status}${s.job_error ? `: ${s.job_error}` : ""}`.slice(0, 300), now(), s.id)
          .run();
      return;
    }
    try {
      await save(env, s.id, await deliver(env, s, { result: s.job_result, spec: s.job_spec }));
    } catch (e) {
      const tries = (s.tries || 0) + 1;
      const give = !retryable(e) || tries >= 30;
      await env.DB.prepare("UPDATE publisher_sends SET status=?, note=?, tries=?, updated_at=? WHERE id=?")
        .bind(give ? "failed" : "queued", (e as Error).message.slice(0, 300), tries, now(), s.id)
        .run();
    }
  };
  for (let i = 0; i < rows.length; i += 4) await Promise.all(rows.slice(i, i + 4).map(one));
  await refresh(
    env,
    (
      await env.DB.prepare(
        `SELECT id, pool_id, remote_item FROM publisher_sends WHERE status IN ('waiting','assigned') AND remote_item IS NOT NULL
    AND updated_at<? ORDER BY updated_at LIMIT 300`,
      )
        .bind(now() - 600000)
        .all<any>()
    ).results,
  );
}
async function refresh(
  env: PublisherEnv,
  rows: {
    id: string;
    pool_id: string;
    remote_item: string;
  }[],
) {
  const byPool = new Map<string, typeof rows>();
  for (const r of rows) byPool.set(r.pool_id, [...(byPool.get(r.pool_id) || []), r]);
  for (const [pool, list] of byPool) {
    for (let i = 0; i < list.length; i += 100) {
      const part = list.slice(i, i + 100);
      try {
        const d = await call(env, "GET", `/api/pools/${pool}/items?ids=${part.map((r) => r.remote_item).join(",")}`);
        const got = new Map((d.items || []).map((x: any) => [x.id, x]));
        for (const r of part) {
          const it = got.get(r.remote_item);
          if (it) await save(env, r.id, itemFields(it));
          else await env.DB.prepare("UPDATE publisher_sends SET updated_at=? WHERE id=?").bind(now(), r.id).run();
        }
      } catch {}
    }
  }
}
export async function publisherApi(
  req: Request,
  env: PublisherEnv,
  url: URL,
  p: string,
  who: Who,
  kit: PublisherKit,
): Promise<Response | null> {
  if (!p.startsWith("/api/publisher/")) return null;
  const m = req.method;
  if ((p === "/api/publisher/pools" || p === "/api/publisher/queue") && !publisherReady(env)) return err(OFF, 503);
  try {
    if (p === "/api/publisher/pools" && m === "GET") return json({ ok: true, pools: await pools(env) });
    if (p === "/api/publisher/queue" && m === "POST") {
      const b = (await req.json().catch(() => ({}))) as {
        pool?: string;
        items?: Item[];
      };
      if (!Array.isArray(b.items) || !b.items.length || b.items.length > 100) return err("items: 1 to 100 videos");
      const pool = (await pools(env)).find((x: any) => x.id === b.pool);
      if (!pool) return err("pool: pick a publisher pool (GET /api/publisher/pools)");
      const r = await enqueue(env, kit, pool, b.items, who.name);
      kit.defer(publisherCron(env));
      return json({ ok: true, ...r }, 202);
    }
    if (p === "/api/publisher/activity" && m === "GET") {
      const rows = await env.DB.prepare(
        `SELECT s.id, s.project_id, COALESCE(t.name, s.project_id) AS name, s.pool_name, s.account, s.note, s.updated_at,
        COALESCE(j.progress, 0) AS progress,
        CASE WHEN s.status='queued' AND j.status IN ('queued','running') THEN 'exporting' ELSE s.status END AS status
        FROM publisher_sends s LEFT JOIN jobs j ON j.id=s.job_id LEFT JOIN projects t ON t.id=s.project_id
        WHERE s.created_by=? AND (s.status IN ('queued','sending') OR s.created_at>?)
        ORDER BY s.created_at DESC, s.rowid LIMIT 200`,
      )
        .bind(who.name, now() - 86400000)
        .all();
      return json({ ok: true, items: rows.results });
    }
    if (p === "/api/publisher/sends" && m === "GET") {
      const project = url.searchParams.get("project") || "";
      let rows = (
        await env.DB.prepare("SELECT * FROM publisher_sends WHERE project_id=? ORDER BY created_at DESC LIMIT 20")
          .bind(project)
          .all<any>()
      ).results;
      const open = rows.filter(
        (x) => ["waiting", "assigned"].includes(x.status) && x.remote_item && x.updated_at < now() - 30000,
      );
      if (open.length) {
        await refresh(env, open);
        rows = (
          await env.DB.prepare("SELECT * FROM publisher_sends WHERE project_id=? ORDER BY created_at DESC LIMIT 20")
            .bind(project)
            .all<any>()
        ).results;
      }
      const jobs = rows.map((x) => x.job_id).filter(Boolean);
      const st = jobs.length
        ? new Map(
            (
              await env.DB.prepare(`SELECT id, status FROM jobs WHERE id IN (${jobs.map(() => "?").join(",")})`)
                .bind(...jobs)
                .all<{
                  id: string;
                  status: string;
                }>()
            ).results.map((j) => [j.id, j.status]),
          )
        : new Map();
      return json({
        ok: true,
        sends: rows.map((x) => ({
          ...out(x),
          status: x.status === "queued" && ["queued", "running"].includes(st.get(x.job_id)) ? "exporting" : x.status,
        })),
      });
    }
    const cancel = p.match(/^\/api\/publisher\/sends\/(s[a-z0-9]{11})\/cancel$/);
    if (cancel && m === "POST") {
      const s = await env.DB.prepare("SELECT * FROM publisher_sends WHERE id=?").bind(cancel[1]).first<any>();
      if (!s) return err("send not found", 404);
      if (s.status === "queued") {
        const r = await env.DB.prepare(
          "UPDATE publisher_sends SET status='cancelled', note='cancelled in Green Screen', updated_at=? WHERE id=? AND status='queued'",
        )
          .bind(now(), s.id)
          .run();
        if (r.meta.changes) return json({ ok: true, send: out({ ...s, status: "cancelled" }) });
      }
      if (s.status === "waiting" && s.remote_item) {
        await call(env, "DELETE", `/api/pools/${s.pool_id}/items/${s.remote_item}`);
        await env.DB.prepare(
          "UPDATE publisher_sends SET status='cancelled', note='cancelled in Green Screen', updated_at=? WHERE id=?",
        )
          .bind(now(), s.id)
          .run();
        return json({ ok: true, send: out({ ...s, status: "cancelled" }) });
      }
      return err(`can't cancel a send that is ${s.status}`, 409);
    }
    return err("not found", 404);
  } catch (e) {
    return err((e as Error).message, e instanceof PublisherError && e.code < 500 ? e.code : 502);
  }
}
