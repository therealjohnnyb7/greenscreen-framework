import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { personasApi } from "../worker/personas.ts";
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const DB: any = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      let args: any[] = [];
      return {
        bind(...v: any[]) {
          args = v;
          return this;
        },
        first() {
          return stmt.get(...args);
        },
        all() {
          return { results: stmt.all(...args) };
        },
        run() {
          return { meta: stmt.run(...args) };
        },
      };
    },
    batch(stmts: any[]) {
      stmts.forEach((s) => s.run());
    },
  };
  db.exec(`insert into avatars(id,name,created_at,updated_at) values('vivy','Ivy',1,1),('vrosa','Rosa',1,1);
    insert into projects(id,name,spec,rev,created_at,updated_at) values('cut','Cut','{}',1,1,1),('cut2','Cut 2','{}',1,1,1),('plain','Plain','{}',1,1,1);
    insert into plans(id,name,data,project_id,created_at,updated_at) values
      ('p1','Ivy plan','{"avatarId":"vivy"}','cut',1,1),('p2','Rosa plan','{"avatarId":"vrosa"}','cut2',1,1);
    insert into jobs(id,kind,quality,project_id,project_rev,status,result,created_at) values
      ('j00000000001','render','final','cut',1,'done','{"output_key":"out/cut.mp4"}',1),
      ('j00000000002','render','final','cut2',1,'done','{"output_key":"out/cut2.mp4"}',1),
      ('j00000000003','render','final','plain',1,'done','{"output_key":"out/plain.mp4"}',1)`);
  return { db, env: { DB } };
}
const PEOPLE = [
  {
    id: 1,
    name: "Ivy",
    accounts: [{ id: 3, platform: "tiktok", handle: "demo.handle" }],
    avatar_ids: ["vivy"],
    photos: [{ id: 11, url: "/api/personas/photos/11" }],
    prompts: { videoPrompt: "Keep eye contact" },
  },
  { id: 2, name: "Nora", accounts: [], avatar_ids: [], photos: [], prompts: {} },
];
const get = async (env: any, path: string): Promise<any> =>
  personasApi(new Request("https://gs.test" + path), env, path);
test("Personas list their looks and give their photos to the planner", async (t) => {
  const { db, env } = setup();
  for (const p of PEOPLE) db.prepare("INSERT INTO personas(id,data) VALUES(?,?)").run(p.id, JSON.stringify(p));
  const uploads: string[] = [];
  const runtime = {
    DB: env.DB,
    VIDLAB_API_KEY: "mock",
    MEDIA: {
      get: async (key: string) => ({ body: key, httpMetadata: { contentType: "image/jpeg" } }),
    },
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: any) => {
    assert.equal(url, "https://vidlab.ai/v1/uploads");
    uploads.push(new TextDecoder().decode(init.body));
    return Response.json({ url: "https://example.test/1" });
  });
  const r = await (await get(runtime, "/api/personas")).json();
  assert.deepEqual(
    r.personas.map((p) => [p.id, p.name, p.accounts.length]),
    [
      [1, "Ivy", 1],
      [2, "Nora", 0],
    ],
  );
  assert.equal(await (await get(runtime, r.personas[0].photos[0].url)).text(), "personas/1/11");
  assert.deepEqual(r.personas[0].avatars, [{ id: "vivy", name: "Ivy" }]);
  const { build } = await import("esbuild");
  const bundle = await build({ entryPoints: ["worker/plans.ts"], bundle: true, format: "esm", write: false });
  const { generationReference } = await import(
    "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
  );
  for (const data of [{ avatarId: "vivy" }, { personaId: 1 }])
    assert.equal((await generationReference(runtime, data)).videoPrompt, "Keep eye contact");
  assert.deepEqual(uploads, ["personas/1/11", "personas/1/11"]);
  await assert.rejects(generationReference(runtime, { personaId: 2 }), /Add reference photos/);
});
test("Create, edit and read a persona with local photos and look links", async () => {
  const { env } = setup();
  const objects = new Map();
  const runtime = {
    DB: env.DB,
    MEDIA: {
      put: async (key, body, options) => objects.set(key, { ...options, body: await new Response(body).text() }),
      get: async (key) => objects.get(key),
    },
  };
  const form = new FormData();
  form.set("name", "Test");
  form.set("look", "vivy");
  form.set("photo", new File(["abc"], "a.jpg", { type: "image/jpeg" }));
  const save = (path, method) =>
    personasApi(new Request("https://gs.test" + path, { method, body: form }), runtime, path);
  assert.equal((await save("/api/personas", "POST")).status, 200);
  const read = async () => (await (await get(runtime, "/api/personas")).json()).personas[0];
  const p = await read();
  assert.equal(p.avatars[0].id, "vivy");
  form.delete("photo");
  form.set("keep", p.photos[0].id);
  form.set("rev", p.rev);
  form.set("name", "Renamed");
  assert.equal((await save("/api/personas/1", "PATCH")).status, 200);
  assert.equal((await save("/api/personas/1", "PATCH")).status, 409);
  assert.equal((await read()).name, "Renamed");
  assert.equal(await (await get(runtime, p.photos[0].url)).text(), "abc");
});
test("A plan is a persona plus one wardrobe look; no look = the default photos", async (t) => {
  const { db, env } = setup();
  db.prepare("insert into personas(id,data) values(1,?)").run(JSON.stringify(PEOPLE[0]));
  db.exec(
    "insert into assets(id,name,key,type,kind,status,created_at,updated_at) values('a12345678901','shirt','shirt.jpg','image/jpeg','image','ready',1,1)",
  );
  const runtime = {
    ...env,
    VIDLAB_API_KEY: "mock",
    MEDIA: {
      get: async (key: string) => ({
        body: key,
        arrayBuffer: async () => new TextEncoder().encode(key).buffer,
        httpMetadata: { contentType: "image/jpeg" },
      }),
    },
  };
  const { personasApi } = await import("../worker/personas.ts");
  const item = { id: "shirt", name: "Shirt", image: "a12345678901" };
  async function edit(rev: number, outfits: any[]) {
    const body = new FormData();
    body.set("rev", String(rev));
    body.set("wardrobe", JSON.stringify({ outfits }));
    return personasApi(
      new Request("https://gs.test/api/personas/1", { method: "PATCH", body }),
      runtime,
      "/api/personas/1",
    );
  }
  assert.equal((await edit(1, [{ ...item, image: undefined }])).status, 400);
  assert.equal((await edit(1, [{ ...item, image: "a11111111111" }])).status, 400);
  assert.equal((await edit(1, [item, item])).status, 400);
  assert.equal((await edit(1, [item])).status, 200);
  assert.equal((await edit(1, [item])).status, 409);
  const { build } = await import("esbuild");
  const bundle = await build({ entryPoints: ["worker/plans.ts"], bundle: true, format: "esm", write: false });
  const { plansApi, generationReference } = await import(
    "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
  );
  async function plan(path: string, body: any, method = "POST") {
    const url = new URL("https://gs.test/api/plans" + path);
    const r = await plansApi(new Request(url, { method, body: JSON.stringify(body) }), runtime, {}, url, url.pathname, {
      name: "tester",
    });
    return r.json();
  }
  t.mock.method(globalThis, "fetch", async (url: string, init: any) => {
    assert.ok(url.endsWith("/uploads"));
    return Response.json({ url: new TextDecoder().decode(init.body) });
  });
  const plain = (await plan("", { personaId: 1, script: "Hello world" })).plan;
  assert.ok(!plain.data.outfit);
  assert.deepEqual((await generationReference(runtime, plain.data)).images, ["personas/1/11"]);
  const created = (await plan("", { personaId: 1, outfit: item, script: "Hello world" })).plan;
  assert.deepEqual(created.data.outfit, item);
  assert.match(
    (await plan("/" + plain.id, { outfit: { ...item, image: "a11111111111" } }, "PATCH")).error,
    /this persona's wardrobe/,
  );
  assert.deepEqual((await plan("/" + plain.id, { outfit: item }, "PATCH")).plan.data.outfit, item);
  const ref = await generationReference(runtime, created.data);
  assert.deepEqual([ref.images, ref.photos], [["shirt.jpg"], [item.image]]);
  assert.match(ref.videoPrompt, /Keep eye contact.*portrait/s);
  assert.deepEqual((await plan("/persona", { plan: plain.id, personaId: 1, outfit: item })).plan.data.outfit, item);
  assert.ok(!(await plan("/persona", { plan: created.id, personaId: 1 })).plan.data.outfit);
  assert.match(
    (await plan("/persona", { plan: created.id, personaId: 1, outfit: { ...item, id: "other" } })).error,
    /wardrobe/,
  );
  const { accessoriesApi } = await import("../worker/accessories.ts");
  const acc = async (method: string, path = "", body?: any) =>
    (await accessoriesApi(
      new Request("https://gs.test/api/accessories" + path, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      runtime as any,
      "/api/accessories" + path,
    ))!.json() as any;
  assert.ok((await acc("POST", "", { name: "Hat", image: "a11111111111" })).error);
  const hat = (await acc("POST", "", { name: "Hat", image: item.image })).accessory;
  assert.equal((await acc("PATCH", "/" + hat.id, { name: "Red hat" })).accessory.name, "Red hat");
  const red = (await acc("GET")).accessories[0];
  assert.deepEqual(red, { ...hat, name: "Red hat" });
  const worn = (await plan("/" + plain.id, { accessories: [red], outfit: null }, "PATCH")).plan;
  const both = await generationReference(runtime, worn.data);
  assert.deepEqual(both.images, ["personas/1/11", "shirt.jpg"]);
  assert.match(both.videoPrompt, /Keep eye contact[^]*@Image 2 \(Red hat\)/);
  assert.match((await plan("/" + plain.id, { accessories: Array(6).fill(red) }, "PATCH")).error, /up to 5/);
  assert.deepEqual((await plan("/persona", { plan: plain.id, personaId: 1 })).plan.data.accessories, [red]);
  assert.ok(!(await acc("DELETE", "/" + hat.id)).error);
  assert.ok(!(await plan("/" + plain.id, { accessories: [] }, "PATCH")).plan.data.accessories);
  assert.equal((await edit(2, [])).status, 200);
  assert.deepEqual((await plan("/" + created.id, { name: "Renamed" }, "PATCH")).plan.data.outfit, item);
  assert.ok(!(await plan("/" + created.id, { outfit: null }, "PATCH")).plan.data.outfit);
});
