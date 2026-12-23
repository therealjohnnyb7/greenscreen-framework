import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `export * from "./worker/organise.ts"; export { foldersApi } from "./worker/folders.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { organiseApi, sessionFolder, topicFrom, dayLabel, isTestName, foldersApi } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
function setup(key: string) {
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
    batch(stmts: any[]) {
      db.exec("BEGIN");
      try {
        const r = stmts.map((s) => s.run());
        db.exec("COMMIT");
        return r;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  for (const person of PEOPLE)
    db.prepare("INSERT INTO personas(id,data) VALUES(?,?)").run(person.id, JSON.stringify(person));
  return { db, env: { DB } };
}
const PEOPLE = [
  { id: 1, name: "Ivy", avatar_ids: ["vivy"], accounts: [], photos: [], prompts: {} },
  { id: 2, name: "Nora", avatar_ids: ["vnora"], accounts: [], photos: [], prompts: {} },
  { id: 3, name: "Oscar", avatar_ids: ["voscar"], accounts: [], photos: [], prompts: {} },
  { id: 4, name: "Rosa", avatar_ids: ["vrosa"], accounts: [], photos: [], prompts: {} },
  { id: 5, name: "SAM COOKING", avatar_ids: [], accounts: [], photos: [], prompts: {} },
];
async function call(env: any, method: string, path: string, body?: unknown) {
  const req = new Request("https://gs.test" + path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  return (await organiseApi(req, env, path, { name: "tester" }))!;
}
const D = (day: number, h = 12) => Date.UTC(2026, 11, day, h);
function seed(db: DatabaseSync) {
  db.exec(`
    insert into avatars(id,name,created_at,updated_at) values('vivy','Ivy',1,1),('vnora','Nora',1,1),('voscar','Oscar',1,1),('vrosa','Rosa',1,1);
    insert into brands(id,name,images) values('bgala00000','Gala','[]'),('bvesti0000','Vesti','[]');
    insert into folders(id,name,parent_id,created_at,updated_at) values
      ('ftest00000','TEST folder',null,${D(10)},1),
      ('fgala00000','I was fired from Gala',null,${D(11)},1),
      ('fmartly000','Martly membership — Rosa cuts',null,${D(11)},1),
      ('foscar0000','I was fired from Gala — Quick cuts copy · Oscar',null,${D(12)},1),
      ('fivysub000','Hook 02 · Insider Secret Tease · Ivy','foscar0000',${D(12, 23)},1),
      ('fnora00000','Untitled plan',null,${D(13)},1),
      ('fvesti0000','Untitled plan',null,${D(13, 21)},1),
      ('fpilot0000','Session pilot · Nora · Gala',null,${D(14)},1),
      ('fempty0000','Ideas',null,${D(14)},1);
    insert into plans(id,name,data,project_id,created_at,updated_at) values
      ('lgala00000','I was fired from gala','{"avatarId":"vivy"}','pgala00001',1,1),
      ('lmartly000','Martly membership (example) · Rosa','{"avatarId":"vrosa","from":"pmartlyex0"}','pmartly001',1,1),
      ('loscar0000','I was fired from Gala — Quick cuts copy · Oscar','{"avatarId":"voscar"}',null,1,1),
      ('loscarpl00','I was fired from Gala — Quick cuts copy · Oscar','{"avatarId":"voscar","from":"ploose0000"}','poscarloo0',1,1),
      ('livypers00','Hook 02 · Insider Secret Tease · Ivy','{"avatarId":"vivy","from":"poscar0002"}','pivypers00',1,1),
      ('lnora00000','Untitled plan','{"avatarId":"vnora","brandId":"bgala00000"}',null,1,1),
      ('lvesti0000','Untitled plan','{"avatarId":"vivy","brandId":"bvesti0000"}',null,1,1),
      ('lpilot0000','Session pilot · Nora · Gala','{"personaId":2,"brandId":"bgala00000"}',null,1,1),
      ('livysub000','Hook 02 · Insider Secret Tease · Ivy','{"avatarId":"vivy"}',null,1,1),
      ('lphoto0000','Photo plan','{"avatar":"a00000000001"}','pphoto0000',1,1),
      ('ltest00000','TEST planner','{}','ptest00001',1,1);
    insert into hook_projects(project_id,plan_id,segment_id) values
      ('poscar0001','loscar0000','s1'),('poscar0002','loscar0000','s2'),('poscar0003','loscar0000','s3'),
      ('pnora00001','lnora00000','s1'),('pvesti0001','lvesti0000','s1'),('ppilot0001','lpilot0000','s1'),('pivysub001','livysub000','s1');
    insert into project_variations(project_id,source_id,source_rev,treatment) values('ppilotv001','ppilot0001',1,0),('ptestv0001','ppilot0001',1,1);
    insert into projects(id,name,spec,created_at,updated_at,folder_id,archived_at,deleted_at) values
      ('ptest00001','TEST planner (Martly 2 parts)','{}',${D(10)},1,'ftest00000',null,null),
      ('pgala00001','I was fired from gala  1','{}',${D(11)},1,'fgala00000',null,null),
      ('pgala00002','I was fired from Gala — Quick cuts','{}',${D(11)},1,'fgala00000',null,null),
      ('pmartly001','Martly membership - Rosa','{}',${D(11)},1,'fmartly000',null,null),
      ('pmartly002','Martly membership — Rosa — Wide reveals','{}',${D(11)},1,'fmartly000',null,null),
      ('poscar0001','Hook 01 · Original','{}',${D(12)},1,'foscar0000',null,null),
      ('poscar0002','Hook 02 · Insider Secret Tease','{}',${D(12)},1,'foscar0000',null,null),
      ('poscar0003','Hook 03 · Money-Saving Hack','{}',${D(12)},1,'foscar0000',null,null),
      ('pivypers00','Hook 02 · Insider Secret Tease · Ivy','{}',${D(12, 22)},1,'foscar0000',null,null),
      ('pivysub001','Hook 01 · Original','{}',${D(12, 23)},1,'fivysub000',null,null),
      ('pnora00001','Hook 01 · Original','{}',${D(13)},1,'fnora00000',null,null),
      ('pnoraarch0','Hook 01 · Original · Gala Secrets 1','{}',${D(13)},1,'fnora00000',${D(13)},null),
      ('pvesti0001','Hook 01 · Original','{}',${D(13, 21)},1,'fvesti0000',null,null),
      ('ppilot0001','Hook 01 · Former Employee Confession','{}',${D(14)},1,'fpilot0000',null,null),
      ('ppilotv001','Hook 01 · Former Employee Confession · Gala Inside 1','{}',${D(14)},1,'fpilot0000',null,null),
      ('ptestv0001','TEST louder A (agent, delete)','{}',${D(14)},1,'fpilot0000',null,null),
      ('pmartlyex0','Martly membership (example)','{}',${D(9)},1,null,null,null),
      ('ploose0000','I was fired from Gala — Quick cuts copy','{}',${D(12)},1,null,null,null),
      ('poscarloo0','I was fired from Gala — Quick cuts copy · Oscar','{}',${D(12)},1,null,null,null),
      ('pphoto0000','Photo plan','{}',${D(14)},1,null,null,null),
      ('ptestloo00','TEST vary 0 (agent, delete)','{}',${D(14)},1,null,null,null),
      ('parchived0','Smaller bg test','{}',${D(10)},1,null,${D(10)},null),
      ('pdeleted00','Deleted one','{}',${D(10)},1,null,null,${D(10)});`);
}
const where = (db: DatabaseSync) => {
  const f = new Map(
    (db.prepare("select id,name,parent_id from folders where deleted_at is null").all() as any[]).map((r) => [r.id, r]),
  );
  const path = (id: string | null): string =>
    id ? (f.get(id)!.parent_id ? path(f.get(id)!.parent_id) + " / " : "") + f.get(id)!.name : "(top)";
  return {
    path,
    project: (id: string) => path((db.prepare("select folder_id from projects where id=?").get(id) as any).folder_id),
  };
};
test("names and dates", () => {
  assert.equal(dayLabel(D(14, 23)), "14 Dec");
  assert.equal(dayLabel(Date.UTC(2026, 11, 15, 0, 30)), "15 Dec");
  const brands = [{ name: "Gala" }, { name: "Vesti" }],
    people = [{ name: "Rosa" }, { name: "Oscar" }];
  assert.equal(topicFrom("I was fired from Gala — Quick cuts copy · Oscar", brands, people), "Gala");
  assert.equal(topicFrom("Martly membership — Rosa cuts", brands, people), "Martly membership");
  assert.equal(topicFrom("Untitled plan", brands, people), "");
  assert.equal(topicFrom("Hook 02 · Insider Secret Tease · Ivy", brands, people), "");
  assert.equal(topicFrom("Spring haul Oscar", brands, people), "Spring haul");
  assert.ok(
    isTestName("TEST folder") && isTestName("TEST louder A (agent, delete)") && isTestName("x (agent, delete)"),
  );
  assert.ok(!isTestName("Smaller bg test") && !isTestName("Testimonials"));
});
test("migration: dry run, apply, folder listing, undo", async (t) => {
  const { db, env } = setup("k-migrate");
  seed(db);
  const before = JSON.stringify([
    db.prepare("select * from folders order by id").all(),
    db.prepare("select * from projects order by id").all(),
  ]);
  const dry = await (await call(env, "POST", "/api/organise/migrate", {})).json();
  assert.equal(dry.dry_run, true);
  assert.equal((db.prepare("select count(*) n from folders where kind is null").get() as any).n, 9);
  assert.equal((db.prepare("select count(*) n from organise_log").get() as any).n, 0);
  assert.deepEqual(
    (db.prepare("select name from folders where kind is not null order by kind, name").all() as any[]).map(
      (r) => r.name,
    ),
    ["Ivy", "Nora", "Oscar", "Rosa", "SAM COOKING", "Tests", "Unassigned"],
  );
  const res = await (await call(env, "POST", "/api/organise/migrate", { apply: true })).json();
  assert.match(res.batch, /^o[a-z0-9]{9}$/);
  const w = where(db);
  assert.equal(w.path("fpilot0000"), "Nora / Nora · Gala · 14 Dec");
  assert.equal(w.path("fnora00000"), "Nora / Nora · Gala · 13 Dec");
  assert.equal(w.path("fvesti0000"), "Ivy / Ivy · Vesti · 13 Dec");
  assert.equal(w.path("fgala00000"), "Ivy / Ivy · Gala · 11 Dec");
  assert.equal(w.path("fmartly000"), "Rosa / Rosa · Martly membership · 11 Dec");
  assert.equal(w.path("foscar0000"), "Oscar / Oscar · Gala · 12 Dec");
  assert.equal(w.path("fivysub000"), "Ivy / Ivy · Gala · 12 Dec");
  assert.equal(w.path("ftest00000"), "Tests / TEST folder");
  assert.equal(w.path("fempty0000"), "Unassigned / Ideas");
  assert.equal(w.project("pivypers00"), "Ivy / Ivy · Gala · 12 Dec");
  assert.equal(w.project("poscarloo0"), "Oscar / Oscar · Gala · 12 Dec");
  assert.equal(w.project("ptestv0001"), "Tests");
  assert.equal(w.project("ptestloo00"), "Tests");
  assert.equal(w.project("pmartlyex0"), "Unassigned");
  assert.equal(w.project("ploose0000"), "Unassigned");
  assert.equal(w.project("pphoto0000"), "Unassigned");
  assert.equal(w.project("pnoraarch0"), "Nora / Nora · Gala · 13 Dec");
  assert.equal(w.project("parchived0"), "(top)");
  assert.equal(w.project("pdeleted00"), "(top)");
  assert.equal(w.project("pgala00002"), "Ivy / Ivy · Gala · 11 Dec");
  assert.equal(
    (db.prepare("select former_name from folders where id='fnora00000'").get() as any).former_name,
    "Untitled plan",
  );
  assert.equal(res.counts.to_unassigned, 4);
  assert.equal(res.counts.to_tests, 3);
  const reasons = res.plan.projects.filter((x: any) => x.to_path === "Unassigned").map((x: any) => x.reason);
  assert.ok(reasons.includes("its plan uses a photo, not a persona or look"));
  const again = await (await call(env, "POST", "/api/organise/migrate", {})).json();
  assert.deepEqual(again.counts, {
    folders_moved: 0,
    folders_created: 0,
    videos_moved: 0,
    to_unassigned: 0,
    to_tests: 0,
  });
  const nora = (db.prepare("select id from folders where kind='persona' and persona_id=2").get() as any).id;
  const del = await foldersApi(
    new Request("https://gs.test/x", { method: "DELETE" }),
    env as any,
    "/api/folders/" + nora,
    { name: "t" },
  );
  assert.equal(del!.status, 409);
  const list = await (await foldersApi(new Request("https://gs.test/api/folders"), env as any, "/api/folders", {
    name: "t",
  }))!.json();
  assert.equal(list.folders.find((f: any) => f.id === "fpilot0000").kind, "session");
  assert.equal(list.folders.find((f: any) => f.id === "fpilot0000").persona_id, 2);
  const undo = await (await call(env, "POST", "/api/organise/undo", { batch: res.batch })).json();
  assert.deepEqual(undo.skipped, []);
  const keep = (rows: any[]) =>
    rows.map((r) =>
      Object.fromEntries(
        Object.entries(r)
          .filter(([k]) => !["kind", "persona_id", "plan_id", "former_name", "updated_at"].includes(k))
          .sort(),
      ),
    );
  const now = keep(
    [
      db
        .prepare("select * from folders where (kind is null or kind='session') and deleted_at is null order by id")
        .all() as any[],
      db.prepare("select * from projects order by id").all() as any[],
    ].flat(),
  );
  const was = keep(JSON.parse(before).flat());
  assert.deepEqual(now, was);
  assert.equal((db.prepare("select count(*) n from organise_log where undone_at is null").get() as any).n, 0);
});
test("new sessions are named and filed automatically", async (t) => {
  const { db, env } = setup("k-session");
  db.exec(`insert into avatars(id,name,created_at,updated_at) values('vnora','Nora',1,1);
    insert into brands(id,name,images) values('bgala00000','Gala','[]')`);
  const at = D(14, 15);
  const a = await sessionFolder(env as any, {
    planId: "lone000000",
    name: "Untitled plan",
    data: { avatarId: "vnora", brandId: "bgala00000" },
    by: "t",
    at,
  });
  assert.equal(where(db).path(a), "Nora / Nora · Gala · 14 Dec");
  assert.equal(await sessionFolder(env as any, { planId: "lone000000", name: "x", data: {}, by: "t" }), a);
  const b = await sessionFolder(env as any, {
    planId: "ltwo000000",
    name: "Untitled plan",
    data: { personaId: 4, script: "I cancelled my gym, today." },
    by: "t",
    at,
  });
  assert.equal(where(db).path(b), "Rosa / Rosa · I cancelled my gym · 14 Dec");
  const c = await sessionFolder(env as any, {
    planId: "lthree0000",
    name: "Spring haul",
    data: { avatar: "a00000000001" } as any,
    by: "t",
    at,
  });
  assert.equal(where(db).path(c), "Unassigned / Unassigned · Spring haul · 14 Dec");
  assert.equal((db.prepare("select count(*) n from folders where name like '%Untitled%'").get() as any).n, 0);
});
test("a persona deleted locally loses its folder; its videos and sessions move to Unassigned; undo puts them back", async (t) => {
  const { db, env } = setup("k-retire-1");
  const roots = async () => await (await call(env, "GET", "/api/organise")).json();
  const first = await roots();
  const gone = first.roots.personas.find((p: any) => p.persona_id === 5);
  assert.ok(gone, "SAM has a folder while listed");
  db.exec(`insert into folders(id,name,parent_id,created_at,updated_at,kind,persona_id) values('fsess00005','SAM COOKING · Gala · 15 Dec','${gone.id}',1,1,'session',5);
    insert into projects(id,name,spec,created_at,updated_at,folder_id) values('psamx00001','loose','{}',1,1,'${gone.id}'),('psamx00002','in session','{}',1,1,'fsess00005');`);
  db.exec("DELETE FROM personas WHERE id=5");
  const after = await roots();
  assert.equal(
    after.roots.personas.some((p: any) => p.persona_id === 5),
    false,
  );
  assert.equal(after.roots.personas.length, 4);
  assert.equal(after.retired.length, 1);
  assert.deepEqual(
    { ...after.retired[0], batch: "" },
    { persona_id: 5, folder: gone.id, name: "SAM COOKING", folders: 1, projects: 2, batch: "" },
  );
  const un = after.roots.unassigned;
  assert.equal((db.prepare("select folder_id from projects where id='psamx00001'").get() as any).folder_id, un);
  assert.equal((db.prepare("select parent_id from folders where id='fsess00005'").get() as any).parent_id, un);
  assert.equal(
    (db.prepare("select folder_id from projects where id='psamx00002'").get() as any).folder_id,
    "fsess00005",
  );
  assert.ok((db.prepare("select deleted_at from folders where id=?").get(gone.id) as any).deleted_at);
  assert.equal(
    (db.prepare("select count(*) n from projects where deleted_at is not null").get() as any).n,
    0,
    "no video is deleted",
  );
  const list = await (await foldersApi(new Request("https://gs.test/api/folders"), env, "/api/folders", {
    name: "tester",
  }))!.json();
  assert.equal(
    list.folders.some((f: any) => f.id === gone.id),
    false,
  );
  assert.deepEqual((await roots()).retired, []);
  const undo = await (await call(env, "POST", "/api/organise/undo", { batch: after.retired[0].batch })).json();
  assert.equal(undo.undone, 3);
  assert.equal((db.prepare("select folder_id from projects where id='psamx00001'").get() as any).folder_id, gone.id);
  assert.equal((db.prepare("select parent_id from folders where id='fsess00005'").get() as any).parent_id, gone.id);
  assert.equal((db.prepare("select deleted_at from folders where id=?").get(gone.id) as any).deleted_at, null);
});
test("an empty or failed directory never removes persona folders", async () => {
  const { db, env } = setup("k-retire-3");
  const roots = async () => await (await call(env, "GET", "/api/organise")).json();
  assert.equal((await roots()).roots.personas.length, 5);
  db.exec("DELETE FROM personas");
  assert.equal((await roots()).roots.personas.length, 5);
  db.exec("DROP TABLE personas");
  assert.equal((await roots()).roots.personas.length, 5);
});
