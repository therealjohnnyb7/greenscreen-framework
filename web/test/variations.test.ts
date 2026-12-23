import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `
  export * from "./src/lib/variations.ts";
  export {readDirection} from "./src/lib/editDirection.ts";
  export {fitType} from "./src/lib/variationLayout.ts";
  export * from "./src/lib/spec.ts";
  export {motionAt,poseAt} from "./src/lib/preview.ts";
  export {foldersApi} from "./worker/folders.ts";
`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { readDirection, fitType, vary, clearSpeaker, normalizeSpec, motionAt, poseAt, foldersApi } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const clip = {
  id: "video",
  status: "ready",
  meta: { w: 480, h: 854, duration: 31 },
  words: [
    { w: "Wait!", s: 9.9, e: 10.4 },
    { w: "Here", s: 11, e: 12 },
  ],
};
const assets = new Map([
  ["video", clip],
  ["photo", { status: "ready" }],
]);
const spec = normalizeSpec({
  scenes: Array.from({ length: 5 }, (_, i) => ({
    id: "scene" + i,
    clip: "video",
    background: "photo",
    speed: 2,
    trim: { start: 2, end: 30 },
    crop: { l: 0.1, b: 0.12 },
    texts: [{ text: "Sale" }],
    adjust: { blur: 43 },
  })),
});
const direction = {
  title: "The reveal",
  intent: "Open wide and punch in on the payoff.",
  scenes: spec.scenes.map((_, i) => ({
    scene: i + 1,
    reason: "Show the detail",
    x: i % 2 ? 0.65 : 0.23,
    close: i % 2 === 1,
    moves: [
      { t: 4.15, x: i % 2 ? 0.22 : 0.67, ease: "jump" },
      { t: 9.2, x: i % 2 ? 0.65 : 0.21, ease: "smooth" },
    ],
    caption: [0.37, 0.64],
    focus: [0.56, 0.49],
    zoom: 1.12,
    warmth: 1,
    light: -1,
    tilt: 7,
  })),
};
test("Vary changes face seconds across 12 cuts while preserving the opening, trims and playback", () => {
  const source = normalizeSpec({ scenes: spec.scenes.map((s) => ({ ...s, layout: "mix", solo: { s: 0, e: 3.5 } })) });
  const cuts: any[] = [];
  for (let seed = 0; seed < 12; seed++) {
    const cut = vary(source, assets, seed, direction, new Map(), cuts);
    for (const [i, sc] of cut.spec.scenes.entries()) {
      assert.equal(sc.solo.s, 0);
      assert.ok(sc.solo.e >= 2 && sc.solo.e <= 5);
      assert.deepEqual(sc.trim, source.scenes[i].trim);
      assert.equal(sc.speed, 2);
      assert.equal(cut.durations[i], 14);
    }
    cuts.push(cut);
  }
  for (const [i, sc] of source.scenes.entries()) {
    assert.equal(new Set([sc.solo.e, ...cuts.map((c) => c.spec.scenes[i].solo.e)].map((t) => t.toFixed(1))).size, 13);
  }
});
test("repeated direction still gives distinct crops across cuts and grades both speaker layouts", () => {
  const source = normalizeSpec({
    scenes: spec.scenes.map((s, i) => ({
      ...s,
      layout: ["full", "mix", "photo", "card", undefined][i],
      bg: { zoom: 1.1 },
    })),
  });
  const cuts: any[] = [];
  for (let i = 0; i < 12; i++) {
    const cut = vary(source, assets, i * 3, direction, new Map(), cuts);
    const [full, mix, photo, card, green] = cut.spec.scenes;
    assert.ok(full.speakerAdjust);
    for (const s of [mix, card, green]) assert.deepEqual(s.speakerAdjust, full.speakerAdjust);
    assert.equal(photo.speakerAdjust, undefined);
    for (const s of cut.spec.scenes) {
      assert.deepEqual([s.bg.x, s.bg.y], direction.scenes[0].focus);
      assert.ok(s.bg.zoom >= 0.85 && s.bg.zoom <= 1.55 && s.bg.zoom !== 1.1);
    }
    cuts.push(cut);
  }
  for (let i = 0; i < source.scenes.length; i++) {
    const sizes = cuts.map((c) => c.spec.scenes[i].bg.zoom);
    assert.equal(new Set(sizes).size, 12);
    if (source.scenes[i].layout === "card") assert.ok(sizes.every((z) => z >= 1));
    else assert.ok(sizes.filter((z) => z < 1).length >= 2);
    assert.equal(new Set(cuts.map((c) => c.spec.scenes[i].adjust.brightness)).size, 12);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) > 0.4);
  }
});
test("speaker colours vary by cut, survive saving and exclude background effects", () => {
  const cuts = Array.from({ length: 12 }, (_, i) => vary(spec, assets, i, direction).spec);
  assert.equal(new Set(cuts.map((c) => JSON.stringify(c.scenes[0].speakerAdjust))).size, 12);
  for (const c of cuts) assert.deepEqual(normalizeSpec(c).scenes[0].speakerAdjust, c.scenes[0].speakerAdjust);
  const scene = (speakerAdjust: unknown) => normalizeSpec({ scenes: [{ ...spec.scenes[0], speakerAdjust }] }).scenes[0];
  assert.equal(scene({ blur: 12, vignette: 40 }).speakerAdjust, undefined);
  const a = scene({ brightness: 120, blur: 20, vignette: 40 });
  assert.equal(a.speakerAdjust.brightness, 100);
  assert.equal(a.speakerAdjust.blur, 0);
  assert.equal(a.speakerAdjust.vignette, 0);
  assert.deepEqual(a.adjust, spec.scenes[0].adjust);
});
test("variations preserve the script and check every frame of the trimmed timeline", () => {
  const before = JSON.stringify(spec);
  for (const format of ["9:16", "1:1", "4:5", "16:9"]) {
    for (let n = 0; n < 6; n++) {
      const result = vary({ ...spec, format }, assets, n, direction);
      assert.equal(result.frames, 5 * 14 * 60);
      let tilts = 0,
        previous = 0;
      for (const [i, s] of result.spec.scenes.entries()) {
        assert.equal(s.adjust.blur, 0);
        for (const [k, v] of Object.entries(s.adjust))
          if (k !== "blur") assert.ok(Math.abs(Number(v)) >= 38 && Math.abs(Number(v)) <= 54);
        assert.deepEqual(s.speakerAdjust, result.spec.scenes[0].speakerAdjust);
        for (const [k, v] of Object.entries(s.speakerAdjust)) {
          if (k === "blur" || k === "vignette") assert.equal(v, 0);
          else assert.ok(Math.abs(Number(v)) >= (k === "tint" ? 5 : 10) && Math.abs(Number(v)) <= 24);
        }
        for (const k of ["id", "clip", "trim", "speed", "background", "crop", "texts", "captions"])
          assert.deepEqual(s[k], spec.scenes[i][k]);
        if (Math.abs(s.rot) >= 5) tilts++;
        assert.ok(clearSpeaker(result.spec, s, clip, i, 14));
        const first = poseAt(result.spec, s, clip, 0);
        assert.ok(Math.abs(first.cx - previous) > 45);
        previous = first.cx;
        let last = 0,
          x = first.cx,
          h = first.st.h;
        for (const k of s.keys) {
          assert.ok(k.t - last >= 2.999 && k.t - last <= 6.001);
          const p = poseAt(result.spec, s, clip, k.t);
          assert.ok(Math.abs(p.cx - x) > 50);
          assert.ok(Math.max(k.h, h) / Math.min(k.h, h) > 1.7);
          last = k.t;
          x = p.cx;
          h = k.h;
        }
        assert.ok(14 - last <= 6);
      }
      assert.ok(tilts <= 1);
      if (n === 0) assert.equal(result.spec.scenes[0].keys[0].t, 4.2);
    }
  }
  assert.equal(JSON.stringify(spec), before);
  assert.throws(() => vary(spec, new Map(), 0, direction), /prepared clip/);
});
test("folder cuts are revision guarded and retries never create duplicate active cuts", async (t) => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const env = {
    DB: {
      prepare(sql) {
        const stmt = db.prepare(sql);
        let params = [];
        return {
          bind(...args) {
            params = args;
            return this;
          },
          first() {
            return stmt.get(...params);
          },
          all() {
            return { results: stmt.all(...params) };
          },
          run() {
            return { meta: stmt.run(...params) };
          },
        };
      },
      batch(q) {
        db.exec("BEGIN");
        try {
          const r = q.map((x) => x.run());
          db.exec("COMMIT");
          return r;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      },
    },
  };
  const folder = "f123456789",
    source = "p123456789";
  db.prepare("INSERT INTO projects(id,name,spec,folder_id,created_at,updated_at) VALUES(?,?,?,?,1,1)").run(
    source,
    "Video",
    JSON.stringify(spec),
    folder,
  );
  const path = "/api/folders/" + folder + "/variations/" + source;
  const call = async (body?, status = 200, method = body ? "POST" : "GET") => {
    const res = await foldersApi(
      new Request("https://example.test" + path, { method, body: body && JSON.stringify(body) }),
      env,
      path,
      { name: "Test" },
    );
    assert.equal(res.status, status);
    return res.json();
  };
  for (const [id, body] of [
    ["p111111111", spec],
    ["p222222222", { ...spec, scenes: [{ ...spec.scenes[0], clip: "diff" }] }],
  ]) {
    db.prepare("INSERT INTO projects(id,name,spec,folder_id,created_at,updated_at) VALUES(?,?,?,?,1,1)").run(
      id,
      "Other",
      JSON.stringify(body),
      folder,
    );
  }
  assert.deepEqual(
    (await call()).related.map((p) => p.id),
    ["p111111111"],
  );
  const plan = async (rev = 1) =>
    foldersApi(
      new Request("https://example.test" + path + "/plan", {
        method: "POST",
        body: JSON.stringify({ rev, treatment: 1, brief: "Wait for the reveal", strips: ["/9j/AAAA", "unsupported"] }),
      }),
      env,
      path + "/plan",
      { name: "Test" },
    );
  assert.equal((await plan(2)).status, 409);
  assert.equal((await plan()).status, 503);
  env.OLLAMA_API_KEY = "test-key";
  env.MEDIA = { get: async (k) => (k === "der/photo/thumb.jpg" ? new Response("thumbnail") : null) };
  const add = db.prepare(
    "INSERT INTO assets(id,name,key,status,meta,created_at,updated_at) VALUES(?,?,?,'ready',?,1,1)",
  );
  add.run("video", "v", "v", JSON.stringify({ ...clip.meta, words: [{ w: "Trimmed", s: 0, e: 1 }, ...clip.words] }));
  add.run("photo", "p", "p", JSON.stringify({ thumb_key: "der/photo/thumb.jpg" }));
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://ollama.com/api/chat");
    assert.equal(init.headers.authorization, "Bearer test-key");
    const payload = JSON.parse(init.body);
    assert.equal(payload.model, "deepseek-v4.1-flash:1214");
    const user = payload.messages[1];
    const request = JSON.parse(user.content);
    assert.equal(request.brief, "Wait for the reveal");
    assert.equal(request.scenes.length, 5);
    assert.equal(request.scenes[4].seconds, 14);
    assert.deepEqual(request.scenes[0].words[0], [3.95, 4.2, "Wait!"]);
    assert.equal(request.scenes[4].backgroundImage, 1);
    assert.deepEqual(user.images, [btoa("thumbnail"), "/9j/AAAA"]);
    assert.equal(request.scenes[0].speakerStrip, 2);
    assert.deepEqual(request.scenes[0].speakerSeconds, [1.4, 4.9, 8.4, 11.9]);
    assert.equal(request.scenes[1].speakerStrip, null);
    calls++;
    if (calls !== 2) return Response.json({ message: { content: "{}" } });
    return Response.json({ message: { content: JSON.stringify({ ...direction, project_id: "ignored" }) } });
  });
  const resultPlan = await (await plan()).json();
  assert.equal(calls, 2);
  assert.equal(resultPlan.direction.project_id, undefined);
  assert.equal(resultPlan.direction.scenes.length, 5);
  assert.equal((await plan()).status, 502);
  const directed = vary(spec, assets, 1, resultPlan.direction).spec;
  assert.equal(directed.scenes[0].keys[0].ease, "jump");
  assert.deepEqual(directed.scenes[4].capPos, { x: 0.37, y: 0.64 });
  assert.deepEqual(directed.scenes[0].bg, { x: 0.56, y: 0.49, zoom: 1.14 });
  assert.equal(directed.scenes[0].keys[1].t, 9.2);
  const b = { rev: 1, count: 0, treatment: 0, label: "Smooth", spec: vary(spec, assets, 0, direction).spec };
  await call({ ...b, rev: 2 }, 409);
  const reorder = (order: number[]) => ({ ...b.spec, scenes: order.map((i) => b.spec.scenes[i]) });
  await call({ ...b, spec: reorder([0, 2, 2, 3, 4]) }, 409);
  await call({ ...b, spec: reorder([1, 0, 2, 3, 4]) }, 409);
  await call({ ...b, spec: reorder([0, 1, 2, 4, 3]) }, 409);
  b.spec = reorder([0, 2, 1, 3, 4]);
  const saved = await call(b);
  await call(b, 409);
  await call({ ...b, count: 1 }, 409);
  assert.equal((await call()).cuts[0].id, saved.id);
  const row = db.prepare("SELECT * FROM projects WHERE id=?").get(saved.id);
  assert.equal(row.folder_id, folder);
  assert.deepEqual(JSON.parse(row.spec), b.spec);
  db.prepare("UPDATE projects SET archived_at=1 WHERE id=?").run(saved.id);
  assert.equal((await call()).cuts.length, 0);
  await call(b);
  assert.equal(db.prepare("SELECT spec FROM projects WHERE id=?").get(source).spec, JSON.stringify(spec));
  const size = () => db.prepare("SELECT count(*) n FROM projects").get().n;
  const before = size();
  const edit = { rev: 1, spec: b.spec };
  const result = await call(edit, 200, "PUT");
  assert.deepEqual(result, { id: source, rev: 2 });
  assert.equal(size(), before);
  assert.deepEqual(JSON.parse(db.prepare("SELECT spec FROM projects WHERE id=?").get(source).spec), b.spec);
  assert.equal(db.prepare("SELECT spec FROM projects WHERE id='p111111111'").get().spec, JSON.stringify(spec));
  await call(edit, 409, "PUT");
  db.prepare("UPDATE projects SET folder_id=NULL WHERE id=?").run(source);
  await call({ ...edit, rev: 2 }, 404, "PUT");
  assert.equal(size(), before);
  db.close();
});
test("repeated direction still gives sibling videos different shots through the body", () => {
  const a = vary(spec, assets, 0, direction);
  const b = vary(spec, assets, 1, direction, new Map(), [a]);
  for (const [i, scene] of a.spec.scenes.entries()) {
    const distinct = (t: number) => {
      const p = poseAt(a.spec, scene, clip, t),
        q = poseAt(b.spec, b.spec.scenes[i], clip, t);
      return Math.abs(p.cx - q.cx) > 160 || Math.abs(p.cy - q.cy) > 270 || Math.abs(p.g.vh - q.g.vh) > 290;
    };
    assert.ok(distinct(0), "opening scene " + i);
    assert.ok(Array.from({ length: 14 }, (_, t) => t).filter(distinct).length >= 8, "holds scene " + i);
  }
});
test("captions move clear of concurrent headlines while keeping the original font", (t) => {
  const ctx = { measureText: (text: string) => ({ width: text.length * 30 }) };
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => ({ getContext: () => ctx }) },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const cut = vary(spec, assets, 0, direction);
  const sc = cut.spec.scenes[0];
  sc.texts[0] = { ...sc.texts[0], text: "Sample Swap", x: 0.46, y: 0.18, e: 4.8 };
  sc.capPos = { x: 0.45, y: 0.22 };
  cut.lines[0] = [{ text: "Try this", s: 0, e: 2 }];
  fitType(cut, assets);
  assert.ok(sc.capPos.y > 0.35);
  assert.equal(cut.spec.style.captions.font, spec.style.captions.font);
});
test("reordered clips carry their text, timing and direction, with a tilt even when all suggestions are upright", () => {
  const edited = structuredClone(spec);
  edited.scenes[2].captions = [{ s: 0, e: 1, text: "Third tip" }];
  edited.scenes[2].trim.end = 22;
  const parse = (order: number[]) =>
    readDirection(
      JSON.stringify({
        ...direction,
        order,
        scenes: direction.scenes.map((d, i) => ({ ...d, tilt: 0, reason: "Tip " + (i + 1) })),
      }),
      [14, 14, 10, 14, 14],
      0,
    );
  assert.throws(() => parse([1, 2, 2, 4, 5]));
  assert.throws(() => parse([2, 1, 3, 4, 5]));
  const plan = parse([1, 3, 2, 4, 5]);
  const cut = vary(edited, assets, 0, plan);
  assert.equal(cut.spec.scenes[1].id, edited.scenes[2].id);
  assert.equal(cut.durations[1], 10);
  assert.equal(cut.lines[1][0].text, "Third tip");
  assert.equal(cut.direction.scenes[1].reason, "Tip 3");
  const rotated = cut.spec.scenes.filter((s) => s.rot);
  assert.equal(rotated.length, 1);
  assert.ok(Math.abs(rotated[0].rot) >= 5 && Math.abs(rotated[0].rot) <= 10);
  assert.ok(rotated[0].keys.every((k) => k.r === rotated[0].rot));
  assert.ok(vary(edited, assets, 0, { ...plan, upright: true }).spec.scenes.every((s) => !s.rot));
});
test("caption placement avoids the estimated head area even without headlines", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => ({ getContext: () => ({ measureText: () => ({ width: 200 }) }) }) },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const cut = vary(spec, assets, 0, direction);
  const sc = cut.spec.scenes[0];
  sc.texts = [];
  const p = poseAt(cut.spec, sc, clip, 0);
  const y = (p.cy - 0.28 * p.g.vh) / 1920;
  sc.capPos = { x: p.cx / 1080, y };
  cut.lines[0] = [{ text: "Try this", s: 0, e: 0.2 }];
  fitType(cut, assets);
  assert.ok(Math.abs(sc.capPos.y - y) > (0.23 * p.g.vh) / 1920);
});
test("every variation gets fresh motion which survives saving and red-zone checks", () => {
  const first = vary(spec, assets, 0, direction).spec;
  const second = vary(first, assets, 0, direction).spec;
  const saved = normalizeSpec(JSON.parse(JSON.stringify(second)));
  for (const [i, scene] of saved.scenes.entries()) {
    const seed = scene.motionSeed;
    assert.ok(seed >= 1000 && seed !== first.scenes[i].motionSeed);
    assert.equal(seed, second.scenes[i].motionSeed);
    const path = (n) => [0, 0.2, 0.7, 1.8].map((t) => motionAt("handheld", 1, n, t));
    assert.notDeepEqual(path(seed), path(first.scenes[i].motionSeed));
    assert.deepEqual(path(seed), path(second.scenes[i].motionSeed));
    assert.ok(clearSpeaker(saved, scene, clip, i, 14));
  }
  assert.equal(normalizeSpec(spec).scenes[0].motionSeed, undefined);
});
test("camera motion presets are the same in the editor and the render (compose.py MOTIONS)", async () => {
  const py = readFileSync(new URL("../../render/compose.py", import.meta.url), "utf8");
  const ts = readFileSync(new URL("../src/lib/geometry.ts", import.meta.url), "utf8");
  for (const name of ["none", "handheld", "shaky"]) {
    const a = py
      .match(new RegExp(`"${name}": \\(([^)]*)\\)`))![1]
      .split(",")
      .map(Number);
    const b = ts
      .match(new RegExp(`${name}: \\[([^\\]]*)\\]`))![1]
      .split(",")
      .map(Number);
    assert.deepEqual(a, b, name);
  }
  assert.ok(/handheld: \[0\.8, 0\.8, 8, 0\.0096, 0\.0016\]/.test(ts));
});
