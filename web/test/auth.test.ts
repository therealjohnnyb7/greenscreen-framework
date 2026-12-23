import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { build } from "esbuild";
const bundle = await build({ entryPoints: ["worker/index.ts"], bundle: true, format: "esm", write: false });
const { default: worker } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PASSWORD = "correct horse: bättery";
const AGENT = "gsa_" + "a".repeat(32),
  SF = "gsw_" + "b".repeat(32),
  PLAIN = "gsw_" + "c".repeat(32);
function setup(extra: Record<string, unknown> = {}) {
  const db = new DatabaseSync(":memory:");
  const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
  db.exec(schema);
  db.exec(schema);
  const DB = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      let args: any[] = [];
      return {
        bind(...v: any[]) {
          args = v;
          return this;
        },
        first() {
          return stmt.get(...args) ?? null;
        },
        all() {
          return { results: stmt.all(...args) };
        },
        run() {
          return { meta: stmt.run(...args) };
        },
      };
    },
    batch(list: any[]) {
      return list.map((s) => s.run());
    },
  };
  const env: any = {
    DB,
    ADMIN_PASSWORD: PASSWORD,
    AGENT_TOKENS: "bot:" + sha(AGENT),
    WORKER_TOKENS: `node-a:${sha(SF)}, node-b:${sha(PLAIN)}`,
    ASSETS: { fetch: async () => new Response("<html>", { headers: { "content-type": "text/html" } }) },
    ...extra,
  };
  const ask = (path: string, auth?: string, init: RequestInit = {}, base = "https://gs.test") => {
    const headers = new Headers(init.headers);
    if (auth) headers.set("authorization", auth);
    return worker.fetch(new Request(base + path, { ...init, headers }), env, { waitUntil() {} }) as Promise<Response>;
  };
  return { db, env, ask };
}
const basic = (user: string, pass: string) => "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
test("the browser signs in with HTTP Basic, user admin and ADMIN_PASSWORD", async () => {
  const { ask } = setup();
  for (const path of ["/", "/api/me", "/media/src/a.mp4", "/assets/app.js"]) {
    const res = await ask(path);
    assert.equal(res.status, 401, path);
    assert.match(res.headers.get("www-authenticate")!, /^Basic realm=/);
  }
  for (const bad of [
    basic("admin", "wrong"),
    basic("root", PASSWORD),
    basic("admin", ""),
    basic("admin", PASSWORD + "x"),
    "Basic !!!",
    "Basic " + btoa("admin"),
  ])
    assert.equal((await ask("/api/me", bad)).status, 401, bad);
  const me: any = await (await ask("/api/me", basic("admin", PASSWORD))).json();
  assert.deepEqual([me.name, me.agent], ["Admin", false]);
  assert.deepEqual(me.features, { video: false, ai: false, publisher: false, similar: false });
  const page = await ask("/", basic("admin", PASSWORD));
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
});
test("a missing or short ADMIN_PASSWORD closes the browser sign-in; tokens still work", async () => {
  for (const ADMIN_PASSWORD of [undefined, "", "short"]) {
    const { ask } = setup({ ADMIN_PASSWORD });
    assert.equal((await ask("/")).status, 503);
    assert.equal((await ask("/api/me", basic("admin", ADMIN_PASSWORD || ""))).status, 503);
    assert.equal((await ask("/api/me", "Bearer " + AGENT)).status, 200);
  }
});
test("cross-site writes and plain http are refused", async () => {
  const { ask } = setup();
  const auth = basic("admin", PASSWORD);
  const post = (headers: Record<string, string>) => ask("/api/projects", auth, { method: "POST", body: "{}", headers });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await post({ origin: "https://evil.test" })).status, 403);
  assert.equal((await post({ "sec-fetch-site": "same-origin" })).status, 200);
  const res = await ask("/api/me", auth, {}, "http://gs.test");
  assert.equal(res.status, 308);
  assert.equal(res.headers.get("location"), "https://gs.test/api/me");
  assert.equal((await ask("/api/me", auth, {}, "http://localhost:8787")).status, 200);
});
test("agent and render-node tokens are checked against their hashes and keep their own scope", async () => {
  const { ask } = setup();
  assert.equal((await ask("/api/me", "Bearer " + AGENT)).status, 200);
  for (const bad of [
    "Bearer gsa_" + "z".repeat(32),
    "Bearer " + sha(AGENT),
    "Bearer v1.token",
    "Bearer " + AGENT.replace("gsa", "gsw"),
  ]) {
    const res = await ask("/api/me", bad);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("www-authenticate"), null);
  }
  assert.equal((await ask("/api/worker/claim", "Bearer " + AGENT, { method: "POST", body: "{}" })).status, 403);
  assert.equal((await ask("/api/projects", "Bearer " + SF)).status, 403);
});
test("optional services stay off and send nothing until they are configured", async (t) => {
  const { ask, env } = setup();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  const agent = "Bearer " + AGENT;
  assert.equal((await ask("/api/publisher/pools", agent)).status, 503);
  assert.equal(
    (await ask("/api/similar", agent, { method: "POST", body: JSON.stringify({ new: [{ project: "p123456789" }] }) }))
      .status,
    503,
  );
  const tasks: Promise<unknown>[] = [];
  await worker.scheduled({}, env, { waitUntil: (p: Promise<unknown>) => tasks.push(p) });
  await Promise.all(tasks);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await ask("/api/projects", agent)).status, 200);
  assert.equal((await ask("/api/help", agent)).status, 200);
});
test("render queue: font needs, retries on another node, three attempts", async () => {
  const { db, ask } = setup();
  const insert = db.prepare("INSERT INTO projects(id,name,spec,created_at,updated_at) VALUES(?,?,?,1,1)");
  insert.run("p00000000d", "D", JSON.stringify({ scenes: [{ texts: [{ text: "Overlay", font: "sf-heavy" }] }] }));
  insert.run("p00000000e", "E", JSON.stringify({ scenes: [{ texts: [{ text: "Inherited" }] }] }));
  for (const id of ["d", "e"])
    assert.equal(
      (await ask(`/api/projects/p00000000${id}/render`, "Bearer " + AGENT, { method: "POST", body: "{}" })).status,
      200,
    );
  const send = async (node: string, path: string, body: object = {}): Promise<any> =>
    (await ask("/api/worker/" + path, "Bearer " + node, { method: "POST", body: JSON.stringify(body) })).json();
  const plain = () => send(PLAIN, "claim", { sf: false }),
    full = () => send(SF, "claim");
  const failed = { ok: false, error: "temporary error" };
  const a = (await plain()).job;
  assert.equal(a.project.id, "p00000000e");
  assert.equal((await plain()).job, null);
  const sf = (await full()).job;
  assert.equal(sf.project.id, "p00000000d");
  const advance = (id: string, ms: number) =>
    db.prepare("UPDATE jobs SET params=json_set(params,'$.retryAt',?) WHERE id=?").run(Date.now() - ms, id);
  await send(PLAIN, `jobs/${a.id}/done`, failed);
  assert.equal((await full()).job, null);
  advance(a.id, 100);
  assert.equal((await plain()).job, null);
  assert.equal((await full()).job.id, a.id);
  assert.equal((await send(PLAIN, `jobs/${a.id}/done`, failed)).cancelled, true);
  await send(SF, `jobs/${a.id}/done`, { ok: true, result: { output_key: "out/e.mp4" } });
  for (let n = 0; n < 3; n++) {
    await send(SF, `jobs/${sf.id}/done`, failed);
    advance(sf.id, 60000);
    assert.equal((await plain()).job, null);
    if (n < 2) assert.equal((await full()).job.id, sf.id);
  }
  assert.equal((await full()).job, null);
  assert.deepEqual(
    (db.prepare("SELECT status FROM jobs ORDER BY project_id").all() as any[]).map((j) => j.status),
    ["failed", "done"],
  );
});
