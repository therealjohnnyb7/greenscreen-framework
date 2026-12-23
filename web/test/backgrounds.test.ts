import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `
  export {backgrounds, brandFor, matchImages} from "./worker/brands.ts";
  export {planVariation} from "./worker/variationDirector.ts";
  export {normalizeSpec} from "./src/lib/spec.ts";
  export {applyBackgrounds} from "./src/lib/variations.ts";
`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { backgrounds, brandFor, matchImages, planVariation, normalizeSpec, applyBackgrounds } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const fitAnswer = (init: any, names: string[], fits: number[], match = "subject") => {
  const lines = JSON.parse(init.body).messages[1].content.split("\n");
  const num = (i: number) => Number(lines.find((l: string) => l.replace(/^\d+\. /, "") === names[i])!.split(".")[0]);
  return Response.json({ message: { content: JSON.stringify({ subject: "topic", match, fits: fits.map(num) }) } });
};
const lineOf = (init: any) => JSON.parse(JSON.parse(init.body).messages[1].content.split("\n\nLine: ")[1]);
function env() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const DB = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      let params: unknown[] = [];
      return {
        bind(...args: unknown[]) {
          params = args;
          return this;
        },
        first: () => stmt.get(...params),
        all: () => ({ results: stmt.all(...params) }),
        run: () => ({ meta: stmt.run(...params) }),
      };
    },
    batch: (
      q: {
        run: () => unknown;
      }[],
    ) => q.map((x) => x.run()),
  };
  const add = db.prepare(
    "INSERT INTO assets(id,kind,name,key,status,meta,created_at,updated_at) VALUES(?,?,?,?,'ready',?,1,1)",
  );
  const names = ["cart aisle", "cheese counter", "tire center", "bakery cakes", "rotisserie chicken"];
  const ids = names.map((n, i) => "a" + String(i).padStart(11, "0"));
  ids.forEach((id, i) =>
    add.run(id, "image", names[i] + ".jpg", "src/" + id, JSON.stringify({ thumb_key: "der/" + id + "/t.jpg" })),
  );
  db.prepare("INSERT INTO brands(id,name,images) VALUES(?,?,?)").run(
    "b123456789",
    "Martly",
    JSON.stringify(ids.map((id, i) => ({ id, description: names[i] }))),
  );
  return { db, ids, names, env: { DB, MEDIA: { get: async () => null } } as any };
}
test("plan picks: never one image twice, even when the model repeats itself", async (t) => {
  const { ids, names, env: e } = env();
  const scenes = ["the cheese is cheap", "cheese again", "more cheese", "tires", "cake"].map((text, i) => ({
    id: "s" + i,
    text,
  }));
  const local = await backgrounds(e, "b123456789", scenes);
  assert.equal(new Set(local.values()).size, 5);
  assert.equal(local.get("s0"), ids[1]);
  e.OLLAMA_API_KEY = "k";
  const answers = [[1, 0], [1, 4], [1], [2], [3]];
  t.mock.method(globalThis, "fetch", async (_url: string, init: any) =>
    fitAnswer(init, names, answers[scenes.findIndex((s) => s.text === lineOf(init))] ?? []),
  );
  const model = await backgrounds(e, "b123456789", scenes);
  assert.deepEqual(
    scenes.map((s) => model.get(s.id)),
    [ids[0], ids[4], ids[1], ids[2], ids[3]],
  );
  const more = await backgrounds(e, "b123456789", scenes.slice(0, 2), { taken: [ids[1], ids[4]] });
  assert.ok(![...more.values()].some((id) => id === ids[1] || id === ids[4]));
  assert.equal(new Set(more.values()).size, 2);
  const seven = await backgrounds(e, "b123456789", [...scenes, { id: "s5", text: "x" }, { id: "s6", text: "y" }]);
  const counts = new Map<string, number>();
  for (const id of seven.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
  assert.equal(counts.size, 5);
  assert.ok(Math.max(...counts.values()) <= 2);
});
test("vary picks: each scene gets a different, unused image; never its own", async () => {
  const { ids, env: e } = env();
  const scenes = [0, 1, 2].map((i) => ({ id: "s" + i, text: ["cheese", "cheese", "tires"][i] }));
  const picks = await backgrounds(e, "b123456789", scenes, {
    not: new Map(scenes.map((s, i) => [s.id, ids[i]])),
    recent: [ids[0], ids[1], ids[2]],
  });
  for (const [i, s] of scenes.entries()) assert.notEqual(picks.get(s.id), ids[i]);
  assert.equal(new Set(picks.values()).size, 3);
  const { db, env: one } = env();
  db.prepare("UPDATE brands SET images=?").run(JSON.stringify([{ id: ids[0], description: "" }]));
  const none = await backgrounds(one, "b123456789", [scenes[0]], { not: new Map([["s0", ids[0]]]) });
  assert.equal(none.size, 0);
  assert.equal((await brandFor(e.DB, [ids[2], "a999999999999"]))?.id, "b123456789");
  assert.equal(await brandFor(e.DB, ["a999999999999"]), null);
});
test("planVariation swaps brand backgrounds and plans on the new pictures", async (t) => {
  const { db, ids, env: e } = env();
  db.prepare(
    "INSERT INTO assets(id,kind,name,key,status,meta,created_at,updated_at) VALUES(?,?,?,?,'ready',?,1,1)",
  ).run("clip", "video", "c", "c", JSON.stringify({ duration: 5, words: [{ w: "tires", s: 0, e: 1 }] }));
  db.prepare(
    "INSERT INTO assets(id,kind,name,key,status,meta,created_at,updated_at) VALUES(?,?,?,?,'ready',?,1,1)",
  ).run("achat0000000", "image", "chat", "c", "{}");
  e.OLLAMA_API_KEY = "k";
  const scene = (id: string, background: string) => ({
    id,
    clip: "clip",
    background,
    trim: { start: 0, end: null },
    speed: 1,
    texts: [],
    captions: null,
    crop: { l: 0, t: 0, r: 0, b: 0 },
    keys: [],
    nudge: { x: 0, y: 0 },
  });
  const spec = normalizeSpec({ scenes: [scene("x1", ids[0]), scene("x2", ids[1]), scene("x3", "achat0000000")] });
  let planned: any;
  t.mock.method(globalThis, "fetch", async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    if (body.messages[0].content.startsWith("Select")) return Response.json({ message: { content: "{}" } });
    planned = JSON.parse(body.messages[1].content);
    const s = (n: number) => ({
      scene: n,
      reason: "r",
      x: 0.4,
      close: true,
      moves: [],
      caption: [0.4, 0.5],
      focus: [0.5, 0.5],
      zoom: 1,
      warmth: 1,
      light: 1,
      tilt: 0,
      size: 0.6,
    });
    return Response.json({
      message: { content: JSON.stringify({ title: "T", intent: "I", order: [1, 2, 3], scenes: [s(1), s(2), s(3)] }) },
    });
  });
  const res = await planVariation(e, spec, { treatment: 0, keepOrder: true, recentBackgrounds: [ids[2]] });
  const { direction } = await res.json();
  const swaps = direction.backgrounds;
  const [x1, x2] = spec.scenes.map((sc: { id: string }) => sc.id);
  assert.deepEqual(Object.keys(swaps).sort(), [x1, x2].sort());
  assert.notEqual(swaps[x1], ids[0]);
  assert.notEqual(swaps[x2], ids[1]);
  assert.notEqual(swaps[x1], swaps[x2]);
  assert.equal(swaps[x1], ids[2]);
  assert.equal(planned.scenes[0].framing.bg.x, 0.5);
  const off = await (await planVariation(e, spec, { treatment: 0, keepOrder: true, newBackgrounds: false })).json();
  assert.equal(off.direction.backgrounds, undefined);
  const album = {
    id: "work",
    title: "Retail",
    brandId: null,
    origin: "original",
    photos: [
      { id: ids[0], description: "At the register" },
      { id: ids[4], description: "In uniform" },
    ],
  };
  db.prepare("INSERT INTO personas(id,data) VALUES(1,?)").run(
    JSON.stringify({
      name: "Sam",
      photos: [],
      avatar_ids: [],
      albums: [album],
    }),
  );
  const cue = {
    albumId: "work",
    personaId: 1,
    brandId: null,
    asset: ids[0],
    photoId: null,
    seconds: 1.5,
    recreated: false,
  };
  const intro = (photoId: string | null) =>
    normalizeSpec({ ...spec, scenes: [{ ...spec.scenes[0], photoCue: { ...cue, photoId } }, ...spec.scenes.slice(1)] });
  const vary = async (photoId: string | null) =>
    (await (await planVariation(e, intro(photoId), { treatment: 0, keepOrder: true })).json()).direction;
  assert.equal((await vary(null)).backgrounds[x1], ids[4]);
  assert.equal(planned.scenes[0].speakerAppearsAt, 1.5);
  assert.equal((await vary(ids[0])).backgrounds?.[x1], undefined);
  for (const recreated of [true, false]) {
    cue.recreated = recreated;
    album.origin = recreated ? "original" : "recreated";
    db.prepare("UPDATE personas SET data=? WHERE id=1").run(
      JSON.stringify({
        name: "Sam",
        photos: [],
        avatar_ids: [],
        albums: [album],
      }),
    );
    const proposal = await vary(null);
    assert.equal(proposal.backgrounds[x1], ids[4]);
    const cut = intro(null);
    applyBackgrounds(cut, { openingPhoto: proposal.openingPhoto });
    assert.equal(cut.scenes[0].background, ids[4]);
    assert.deepEqual(cut.scenes[0].photoCue, { ...cue, asset: ids[4], recreated: !recreated });
    const pinned = intro(ids[0]);
    applyBackgrounds(pinned, proposal);
    assert.equal(pinned.scenes[0].background, ids[0]);
    assert.equal((await vary(ids[0])).openingPhoto, undefined);
  }
  db.exec("DELETE FROM personas");
  assert.equal((await vary(null)).backgrounds?.[x1], undefined);
});
test("saving a cut accepts a new ready image background, nothing else", async () => {
  const { db, ids, env: e } = env();
  const { foldersApi } = await import(
    "data:text/javascript;base64," +
      Buffer.from(
        (
          await build({
            stdin: { contents: `export {foldersApi} from "./worker/folders.ts";`, resolveDir: process.cwd() },
            bundle: true,
            format: "esm",
            write: false,
          })
        ).outputFiles[0].contents,
      ).toString("base64")
  );
  const spec = normalizeSpec({
    scenes: [
      { clip: null, dur: 3, background: ids[0] },
      { clip: null, dur: 3, background: ids[1] },
    ],
  });
  db.prepare("INSERT INTO projects(id,name,spec,folder_id,created_at,updated_at) VALUES(?,?,?,?,1,1)").run(
    "p123456789",
    "Video",
    JSON.stringify(spec),
    "f123456789",
  );
  const path = "/api/folders/f123456789/variations/p123456789";
  const save = async (background: string | null, count: number) => {
    const next = { ...spec, scenes: [{ ...spec.scenes[0], background }, spec.scenes[1]] };
    const body = { rev: 1, count, treatment: count, label: "A", spec: next };
    return (
      await foldersApi(new Request("https://x.test" + path, { method: "POST", body: JSON.stringify(body) }), e, path, {
        name: "T",
      })
    ).status;
  };
  assert.equal(await save("a999999999999", 0), 409);
  assert.equal(await save(null, 0), 409);
  assert.equal(await save(ids[3], 0), 200);
  const talk = normalizeSpec({ scenes: [{ clip: "aclip0000001", captions: [{ text: "hi", s: 1, e: 2 }] }] });
  db.prepare("INSERT INTO projects(id,name,spec,folder_id,created_at,updated_at) VALUES(?,?,?,?,1,1)").run(
    "p223456789",
    "Talk",
    JSON.stringify(talk),
    "f123456789",
  );
  const p2 = "/api/folders/f123456789/variations/p223456789";
  const put = async (scene: object) =>
    (
      await foldersApi(
        new Request("https://x.test" + p2, {
          method: "PUT",
          body: JSON.stringify({ rev: 1, spec: { ...talk, scenes: [scene] } }),
        }),
        e,
        p2,
        { name: "T" },
      )
    ).status;
  const sc = talk.scenes[0];
  assert.equal(await put({ ...sc, speed: 1.2, captions: [{ text: "hi", s: 0.83, e: 1.67 }] }), 409);
  assert.equal(await put({ ...sc, speed: 1.05, captions: sc.captions }), 409);
  assert.equal(await put({ ...sc, speed: 1.05, captions: [{ text: "hi", s: 0.95, e: 1.9 }] }), 200);
});
test("strong matches survive batch rotation and equally ranked photos rotate", async () => {
  const { ids, env: e } = env();
  const scenes = ["cart aisle", "tire center"].map((text, i) => ({ id: String(i), text }));
  const picks = await backgrounds(e, "b123456789", scenes, {
    batch: ids.slice(1, 4),
    not: new Map([["1", ids[4]]]),
  });
  assert.deepEqual([...picks.values()], [ids[0], ids[2]]);
  const neutral = scenes.map((s) => ({ ...s, text: "hello" }));
  const batch: string[] = [];
  for (let hook = 0; hook < 4; hook++) {
    for (let cut = 0; cut < 5; cut++) {
      const next = await backgrounds(e, "b123456789", neutral, { batch });
      assert.equal(new Set(next.values()).size, 2);
      batch.push(...next.values());
      const counts = ids.map((id) => batch.filter((x) => x === id).length);
      assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
    }
  }
});
test("camera roll rotates even when every Martly hook ranks the same image first", async (t) => {
  const { ids, env: e } = env();
  const cameraRoll = { title: "Working at Martly", role: "", period: "", context: "", origin: "original" };
  const library = ids.map((id, i) => ({ id, description: "Martly " + i }));
  const hooks = Array.from({ length: 4 }, (_, i) => ({ id: "hook" + i, text: "I used to work at Martly" }));
  e.OLLAMA_API_KEY = "test";
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { scenes } = JSON.parse(JSON.parse(init.body).messages[1].content);
    return Response.json({ message: { content: JSON.stringify({ choices: scenes.map(() => [0, 1, 2]) }) } });
  });
  const first = await matchImages(e, library, hooks, { cameraRoll });
  assert.deepEqual([...first.values()], ids.slice(0, 4));
  const later = await matchImages(e, library, hooks.slice(0, 2), { cameraRoll, taken: [...first.values()] });
  assert.deepEqual([...later.values()], [ids[4], ids[0]]);
  const variation = await matchImages(e, library, hooks.slice(0, 1), {
    cameraRoll,
    not: new Map([["hook0", ids[0]]]),
    batch: [ids[1], ids[2]],
    recent: [ids[3]],
  });
  assert.equal(variation.get("hook0"), ids[4]);
  const pinned = await matchImages(e, library.slice(0, 1), hooks, { cameraRoll });
  assert.deepEqual(
    [...pinned.values()],
    hooks.map(() => ids[0]),
  );
});
test("brand picks use active project history across sessions, after within-batch rotation", async () => {
  const { db, ids, env: e } = env();
  const insert = db.prepare(
    "INSERT INTO projects(id,name,spec,created_at,updated_at,archived_at,deleted_at) VALUES(?,'Cut',?,1,1,?,?)",
  );
  const spec = (assets: string[]) => JSON.stringify({ scenes: assets.map((background) => ({ background })) });
  insert.run("old", spec(ids.slice(0, 4)), null, null);
  insert.run("archived", spec([ids[4]]), 1, null);
  insert.run("deleted", spec([ids[4]]), null, 1);
  const scene = [{ id: "intro", text: "hello" }];
  assert.equal((await backgrounds(e, "b123456789", [{ id: "intro", text: "cart aisle" }])).get("intro"), ids[0]);
  assert.equal((await backgrounds(e, "b123456789", scene)).get("intro"), ids[4]);
  assert.equal((await backgrounds(e, "b123456789", scene, { batch: [ids[4]] })).get("intro"), ids[0]);
});
test("portrait detail and sharpness beat unused low resolution shots", async () => {
  const { db, ids, env: e } = env();
  const set = db.prepare("UPDATE assets SET meta=? WHERE id=?");
  set.run(JSON.stringify({ w: 1920, h: 480 }), ids[0]);
  set.run(JSON.stringify({ w: 1080, h: 1920 }), ids[1]);
  const library = ids.slice(0, 3).map((id, i) => ({ id, description: i === 2 ? "blurry television" : "television" }));
  const picks = await matchImages(e, library, [{ id: "s", text: "television" }], { batch: [ids[1]] });
  assert.equal(picks.get("s"), ids[1]);
});
test("the model sees the whole library, least used first; without it local matching works", async (t) => {
  const { db, ids, names, env: e } = env();
  db.prepare("INSERT INTO projects(id,name,spec,created_at,updated_at) VALUES('p','Cut',?,1,1)").run(
    JSON.stringify({ scenes: [{ background: ids[0] }] }),
  );
  e.OLLAMA_API_KEY = "test";
  let list: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: any) => {
    list = JSON.parse(init.body).messages[1].content.split("\n").slice(1, 6);
    return Response.json({ error: "offline" });
  });
  const picks = await backgrounds(e, "b123456789", [{ id: "s", text: "tires" }]);
  assert.equal(list.length, 5);
  assert.equal(list[4], "5. " + names[0]);
  assert.equal(picks.get("s"), ids[2]);
});
test("least used among the photos that fit; an unused photo that does not fit never wins", async (t) => {
  const { db, ids, names, env: e } = env();
  const insert = db.prepare(
    "INSERT INTO projects(id,name,spec,created_at,updated_at,archived_at) VALUES(?,'Cut',?,?,1,?)",
  );
  const spec = (id: string) => JSON.stringify({ scenes: [{ background: id }] });
  const now = Date.now(),
    day = 86400000;
  for (let i = 0; i < 3; i++) insert.run("a" + i, spec(ids[0]), now, null);
  insert.run("b", spec(ids[1]), now, null);
  e.OLLAMA_API_KEY = "k";
  let choices = [[0, 1]],
    match = "subject";
  t.mock.method(globalThis, "fetch", async (_url: string, init: any) => fitAnswer(init, names, choices[0], match));
  const scene = [{ id: "s", text: "hello" }];
  const fits = new Map<
    string,
    {
      n: number;
      topic: string;
    }
  >();
  assert.equal((await backgrounds(e, "b123456789", scene, { fits })).get("s"), ids[1]);
  assert.deepEqual(fits.get("s"), { n: 2, topic: "topic" });
  match = "general";
  await backgrounds(e, "b123456789", scene, { fits });
  assert.equal(fits.get("s")!.n, 0);
  match = "subject";
  choices = [[0]];
  assert.equal((await backgrounds(e, "b123456789", scene)).get("s"), ids[0]);
  assert.equal((await backgrounds(e, "b123456789", scene, { not: new Map([["s", ids[0]]]) })).size, 0);
  insert.run("c0", spec(ids[2]), now - 60 * day, null);
  insert.run("c1", spec(ids[2]), now - 60 * day, null);
  choices = [[1, 2]];
  assert.equal((await backgrounds(e, "b123456789", scene)).get("s"), ids[2]);
  insert.run("d", spec(ids[3]), now, 1);
  choices = [[4, 3]];
  assert.equal(
    (await backgrounds(e, "b123456789", [{ id: "s", text: "hello" }], { taken: [ids[4]] })).get("s"),
    ids[3],
  );
  insert.run("e", spec(ids[4]), now - 5 * day, null);
  assert.equal((await backgrounds(e, "b123456789", scene)).get("s"), ids[3]);
  db.prepare(
    "INSERT INTO publisher_sends(id,project_id,pool_id,status,created_at,updated_at) VALUES('x','d','p','published',1,1)",
  ).run();
  assert.equal((await backgrounds(e, "b123456789", scene)).get("s"), ids[4]);
});
test("a line no photo shows gets a plain store view, not the same membership photo or a random product", async (t) => {
  const { db, ids, names, env: e } = env();
  const text = [
    "membership counter",
    "warehouse aisle with racks",
    "stacks of freezer bags",
    "shopping cart in a wide aisle",
    "store exterior",
  ];
  text.forEach((d, i) => (names[i] = d));
  db.prepare("UPDATE brands SET images=?").run(JSON.stringify(ids.map((id, i) => ({ id, description: text[i] }))));
  e.OLLAMA_API_KEY = "k";
  let fits = [0],
    match = "general";
  t.mock.method(globalThis, "fetch", async (_u: string, init: any) => fitAnswer(init, names, fits, match));
  assert.ok(
    [ids[1], ids[3]].includes(
      (await backgrounds(e, "b123456789", [{ id: "s", text: "vet chat" }], { batch: [ids[0]] })).get("s"),
    ),
  );
  fits = [4];
  match = "subject";
  assert.ok(
    [ids[1], ids[3]].includes(
      (await backgrounds(e, "b123456789", [{ id: "s", text: "location" }], { taken: [ids[4]] })).get("s"),
    ),
  );
});
