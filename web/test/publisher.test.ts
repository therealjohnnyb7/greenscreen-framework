import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { publisherApi, publisherCron } from "../worker/publisher.ts";
import { fillCopy } from "../worker/publisherCopy.ts";
const spec = { scenes: [{ clip: "a1", trim: { start: 1, end: 3 }, texts: [{ text: "Our weekly shop" }] }] };
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("schema.sql", "utf8"));
  db.exec(`INSERT INTO assets(id,name,key,created_at,updated_at,meta)
    VALUES('a1','clip','clip.mp4',1,1,'{"words":[{"w":"outside","s":0,"e":1},{"w":"groceries","s":1,"e":2},{"w":"outside","s":3,"e":4}]}');
    INSERT INTO jobs(id,kind,project_id,spec,quality,status,created_at,result)
    VALUES('j1','render','p1','${JSON.stringify(spec)}','final','done',1,'{"output_key":"out/j1.mp4","poster_key":"out/j1.jpg"}');
    INSERT INTO publisher_sends(id,batch,project_id,job_id,pool_id,status,created_at,updated_at)
    VALUES('s1','batch','p1','j1','pool','queued',1,1);`);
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
  };
  const env: any = {
    DB,
    PUBLISHER_URL: "https://publisher.test/",
    PUBLISHER_API_KEY: "test",
    OLLAMA_API_KEY: "test",
    MEDIA: {
      get(key: string) {
        return { size: key.length, body: new Blob([key]).stream() };
      },
    },
  };
  return { db, env, row: () => db.prepare("SELECT * FROM publisher_sends WHERE id='s1'").get() as any };
}
const draft = { title: "Buying groceries", caption: "What is on your shopping list?" };
const reply = () => Response.json({ message: { content: JSON.stringify(draft) } });
test("send the frozen export, poster and generated copy once even if the pool needs a retry", async (t) => {
  const { env, row } = setup();
  const uploads: string[] = [],
    items: any[] = [];
  let requests = 0;
  Object.assign(globalThis, {
    FixedLengthStream: class extends TransformStream {
      constructor() {
        super();
      }
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "FixedLengthStream");
  });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://ollama.com/")) {
      requests++;
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.model, "deepseek-v4.1-flash:1214");
      assert.equal(JSON.parse(payload.messages[1].content).script, "Our weekly shop groceries");
      return reply();
    }
    if (url.includes("/uploads/direct")) {
      const data = await new Response(init.body).text();
      uploads.push(data);
      if (data.endsWith("jpg")) assert.match(url, /type=image&for=story/);
      return Response.json({ key: data.slice(4) });
    }
    assert.ok(url.endsWith("/api/pools/pool/items"));
    assert.equal(new Headers(init.headers).get("idempotency-key"), "gs-s1");
    items.push(JSON.parse(String(init.body)));
    return items.length === 1 ? Response.json({}, { status: 503 }) : Response.json({ id: "i1", status: "waiting" });
  });
  await publisherCron(env);
  assert.equal(row().status, "queued");
  await publisherCron(env);
  assert.equal(row().status, "waiting", row().note);
  assert.equal(requests, 1);
  assert.deepEqual(uploads, ["out/j1.jpg", "out/j1.mp4"]);
  assert.deepEqual(items[1], items[0]);
  assert.equal(items[0].meta.batch, "batch");
  assert.equal(items[0].thumb_url, "https://publisher.test/m/j1.jpg");
  assert.equal(items[0].youtube_title, draft.title);
  assert.equal(items[0].caption, draft.caption);
});
test("keep supplied copy, fill only blanks and reject duplicate generated fields", async (t) => {
  const { db, env, row } = setup();
  t.mock.method(globalThis, "fetch", async () => reply());
  db.exec("UPDATE publisher_sends SET status='sending', title='Manual title'");
  const saved = await fillCopy(env, row(), spec as any, "Project");
  assert.deepEqual(saved, { title: "Manual title", caption: draft.caption });
  assert.equal((await fillCopy({ DB: env.DB }, row(), spec as any, "Project")).title, "Manual title");
  db.exec(`INSERT INTO publisher_sends(id,batch,project_id,job_id,pool_id,status,created_at,updated_at,caption)
    SELECT 's2',batch,project_id,job_id,pool_id,status,created_at,updated_at,caption FROM publisher_sends;
    UPDATE publisher_sends SET caption='' WHERE id='s1'`);
  await assert.rejects(fillCopy(env, row(), spec as any, "Project"), /Duplicate/);
  assert.equal(row().caption, "");
  db.exec("UPDATE publisher_sends SET title='',caption='Manual caption' WHERE id='s1'");
  assert.deepEqual(await fillCopy(env, row(), spec as any, "Project"), {
    title: draft.title,
    caption: "Manual caption",
  });
});
test("an invalid AI response retries without uploading an untitled video", async (t) => {
  const { env, row } = setup();
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ message: { content: "{}" } }));
  await publisherCron(env);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(row().status, "queued");
  assert.equal(row().tries, 1);
  assert.match(row().note, /invalid post copy/);
});
test("a parked platform stays assigned until it actually publishes", async (t) => {
  const { db, env, row } = setup();
  db.exec("UPDATE publisher_sends SET status='assigned', remote_item='i1', updated_at=1");
  let live = false;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      items: [
        {
          id: "i1",
          status: "assigned",
          post_id: "post",
          post: {
            status: "published",
            published_at: 20,
            targets: [{ status: live ? "published" : "waiting", due_at: 100, published_at: live ? 101 : null }],
          },
        },
      ],
    }),
  );
  await publisherCron(env);
  assert.equal(row().status, "assigned");
  assert.equal(row().post_at, 100);
  db.exec("UPDATE publisher_sends SET updated_at=1");
  live = true;
  await publisherCron(env);
  assert.equal(row().status, "published");
  assert.equal(row().post_at, 101);
});
test("slideshow resumes ordered uploads, queues one MP4 with feed images, and never sends an incomplete pair", async (t) => {
  const { db, env, row } = setup();
  const keys = ["out/j1/01.jpg", "out/j1/02.jpg", "out/j1/03.jpg"];
  const set = (slides: string[]) =>
    db
      .prepare("UPDATE jobs SET spec=?, result=? WHERE id='j1'")
      .run(
        JSON.stringify({ slideshow: true, scenes: [1, 2, 3] }),
        JSON.stringify({ output_key: "out/j1.mp4", poster_key: "out/j1.jpg", slide_keys: slides }),
      );
  db.exec("UPDATE publisher_sends SET title='Title',caption='Caption'");
  const uploads: string[] = [],
    pool: any[] = [];
  Object.assign(globalThis, {
    FixedLengthStream: class extends TransformStream {
      constructor() {
        super();
      }
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "FixedLengthStream");
  });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.includes("/uploads/direct")) {
      const key = await new Response(init.body).text();
      uploads.push(key);
      if (keys.includes(key)) assert.ok(url.endsWith("?type=image"));
      if (key === keys[1] && uploads.length === 4) return Response.json({}, { status: 503 });
      return Response.json({ key });
    }
    pool.push(JSON.parse(String(init.body)));
    return Response.json({ id: "pi", status: "waiting" });
  });
  set(keys.slice(1));
  await publisherCron(env);
  assert.equal(row().status, "failed");
  assert.equal(uploads.length, 0);
  db.exec("UPDATE publisher_sends SET status='queued'");
  set(keys);
  await publisherCron(env);
  assert.equal(row().status, "queued");
  assert.equal(pool.length, 0);
  await publisherCron(env);
  assert.equal(row().status, "waiting", row().note);
  assert.deepEqual(uploads, ["out/j1.jpg", "out/j1.mp4", keys[0], keys[1], keys[1], keys[2]]);
  assert.equal(pool.length, 1);
  assert.deepEqual(pool[0].slides, keys);
  assert.ok(pool[0].media_url.endsWith("j1.mp4"));
});
test("only Max exports are sent: an older or small export is made again, once per version and pool", async (t) => {
  const { db, env } = setup();
  db.exec(`DELETE FROM publisher_sends;
    INSERT INTO projects(id,name,spec,rev,created_at,updated_at) VALUES('p1','One','{}',2,1,1);
    UPDATE jobs SET project_rev=2, spec='{"scenes":[],"style":{"size":"standard"}}'`);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ pools: [{ id: "pool", name: "Pool", status: "active" }] }),
  );
  let renders = 0;
  const kit = {
    defer: (p: Promise<unknown>) => {
      p.catch(() => {});
    },
    queueRender: async () => {
      const id = "max" + ++renders;
      db.exec(
        `INSERT INTO jobs(id,kind,project_id,project_rev,spec,quality,status,created_at) VALUES('${id}','render','p1',2,'{"style":{"size":"max"}}','final','queued',${10 + renders})`,
      );
      return { id };
    },
  };
  const queue = async (item: object) => {
    const url = new URL("https://gs/api/publisher/queue");
    const req = new Request(url, { method: "POST", body: JSON.stringify({ pool: "pool", items: [item] }) });
    return ((await (await publisherApi(req, env, url, url.pathname, { name: "Admin" }, kit))!.json()) as any)
      .results[0];
  };
  assert.equal((await queue({ project: "p1" })).send.job_id, "max1");
  assert.equal((await queue({ job: "j1" })).result, "already in pool");
  assert.equal(renders, 1);
  db.exec(`UPDATE publisher_sends SET status='cancelled';
    INSERT INTO jobs(id,kind,project_id,project_rev,spec,quality,status,created_at,result) VALUES('small','render','p1',2,'{"style":{"size":"small"}}','final','done',99,'{"output_key":"out/s.mp4","preset":"small"}')`);
  assert.equal((await queue({ project: "p1" })).send.job_id, "max1");
  db.exec("UPDATE publisher_sends SET status='published', job_id='j1' WHERE status='queued'");
  assert.equal((await queue({ project: "p1" })).result, "already in pool");
  assert.equal(renders, 1);
  db.exec("UPDATE projects SET rev=3");
  db.exec("DELETE FROM publisher_sends; DELETE FROM jobs WHERE id LIKE 'max%'");
  assert.match((await queue({ project: "p1", rev: 2 })).error, /no Max export/);
});
test("publishing stays off until both the endpoint and the key are set", async (t) => {
  const { env, row } = setup();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const ask = async (e: any, path: string, body?: object) => {
    const url = new URL("https://gs/api/publisher/" + path);
    return (await publisherApi(
      new Request(url, body ? { method: "POST", body: JSON.stringify(body) } : {}),
      e,
      url,
      url.pathname,
      { name: "Admin" },
      {} as any,
    ))!;
  };
  for (const off of [
    { PUBLISHER_URL: undefined },
    { PUBLISHER_API_KEY: undefined },
    { PUBLISHER_URL: "http://publisher.test" },
  ]) {
    const e = { ...env, ...off };
    await publisherCron(e);
    assert.equal((await ask(e, "pools")).status, 503);
    assert.equal((await ask(e, "queue", { pool: "pool", items: [{ project: "p1" }] })).status, 503);
    assert.equal((await ask(e, "activity")).status, 200);
  }
  assert.equal(row().status, "queued");
  assert.equal(fetch.mock.callCount(), 0);
});
