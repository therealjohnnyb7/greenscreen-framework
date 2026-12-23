import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `
 export * from "./worker/slideshow.ts";
 export { normalizeSpec, timing } from "./src/lib/spec.ts";
`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { convert, buildSlides, sourceScene, normalizeSpec, timing } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const clip = "a123456789ab";
const spec = normalizeSpec({
  scenes: [
    { id: "hook", clip, trim: { start: 2, end: 6 } },
    { id: "body", clip },
  ],
});
const facts = {
  duration: 10,
  words: [
    { w: "before", s: 0, e: 1 },
    { w: "hello", s: 3, e: 4 },
    { w: "after", s: 7, e: 8 },
  ],
};
const drafts = [
  { id: "hook", headline: "What’s the membership guarantee?", fraction: 0.5 },
  { id: "body", headline: "Ask at the counter", detail: "Take your membership card." },
];
test("one editable still per trimmed scene, order checked and video timing preserved", () => {
  assert.equal(sourceScene(spec.scenes[0], new Map([[clip, facts]])).speech, "hello");
  const out = normalizeSpec(buildSlides(spec, new Map([[clip, facts]]), drafts));
  assert.equal(out.slideshow, true);
  assert.equal(out.format, "4:5");
  assert.equal(out.style.mask, "sloppy");
  assert.equal(spec.style.mask, "phone");
  assert.deepEqual(
    out.scenes.map((s: any) => s.id),
    ["hook", "body"],
  );
  assert.equal(out.scenes[0].slide.at, 3.97);
  assert.equal(out.scenes[1].texts[1].text.replaceAll("\n", " "), "Take your membership card.");
  assert.deepEqual(
    timing(out, () => 10).durs,
    out.scenes.map((s: any) => s.dur),
  );
  assert.deepEqual(timing(spec, () => 10).durs, [4, 10]);
  assert.throws(() => buildSlides(spec, new Map(), drafts.slice(1)), /one slide/);
  assert.throws(() => buildSlides(spec, new Map(), drafts.slice().reverse()), /order/);
});
test("short details sit opposite the presenter and long links keep a full row", () => {
  const out = buildSlides(spec, new Map([[clip, facts]]), [
    { id: "hook", headline: "How does it work?", detail: "On eligible purchases", side: "left" },
    { id: "body", headline: "Can you qualify?", detail: "Read the terms at examplemembership.org", side: "right" },
  ]);
  const [short, wide] = out.scenes;
  assert.ok(short.texts[1].x > short.slide.x + short.slide.width / 2);
  assert.ok(short.texts[1].size >= 46);
  assert.ok(wide.texts[1].text.includes("examplemembership.org"));
  assert.equal(wide.texts[1].x, wide.texts[0].x);
  assert.ok(wide.texts[1].y > wide.slide.y + 0.25);
});
test("conversion is a linked draft in the same folder and cannot overwrite a stale revision", async (t) => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("schema.sql", "utf8"));
  const opening = "Ever asked for a refund? I worked at the membership desk for two years.";
  const source = { ...facts, words: [{ w: opening, s: 3, e: 5 }] };
  const hook = { id: "hook", headline: "I worked the desk for 2 years.", detail: "Nobody asked me this." };
  db.prepare("INSERT INTO projects(id,name,folder_id,spec,created_at,updated_at) VALUES('p1','Martly','f1',?,1,1)").run(
    JSON.stringify(spec),
  );
  db.prepare(
    "INSERT INTO assets(id,kind,name,key,status,meta,created_at,updated_at) VALUES(?,'video','clip','clip.mp4','ready',?,1,1)",
  ).run(clip, JSON.stringify(source));
  const env = {
    OLLAMA_API_KEY: "test",
    DB: {
      prepare(q: string) {
        const s = db.prepare(q);
        return {
          bind(...args: any[]) {
            return { all: () => ({ results: s.all(...args) }), run: () => ({ meta: s.run(...args) }) };
          },
        };
      },
      batch: (jobs: any[]) => jobs.map((j) => j.run()),
    },
  };
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    assert.equal(payload.model, "deepseek-v4.1-flash:1214");
    assert.equal(JSON.parse(payload.messages[1].content)[0].speech, opening);
    const instructions = payload.messages[0].content;
    assert.match(instructions, /I worked at \[employer\] for \[duration\]/);
    assert.doesNotMatch(instructions, /open with one specific question/i);
    return Response.json({ message: { content: JSON.stringify({ slides: [hook, drafts[1]] }) } });
  });
  const row = db.prepare("SELECT * FROM projects WHERE id='p1'").get()!;
  const id = await convert(env, row, "editor", { rev: 1 });
  const copy = db
    .prepare("SELECT p.*, c.source_id FROM projects p JOIN project_copies c ON p.id=c.project_id WHERE p.id=?")
    .get(id)!;
  assert.equal(copy.source_id, "p1");
  assert.equal(copy.folder_id, "f1");
  const saved = JSON.parse(String(copy.spec));
  assert.equal(saved.slideshow, true);
  assert.deepEqual(
    saved.scenes[0].texts.map((t: any) => t.text.replaceAll("\n", " ")),
    [hook.headline, hook.detail],
  );
  assert.deepEqual(db.prepare("SELECT * FROM projects WHERE id='p1'").get(), row);
  db.exec("UPDATE projects SET rev=2 WHERE id='p1'");
  await assert.rejects(convert(env, row, "editor", { rev: 1, slides: drafts }), /changed/);
  assert.equal(db.prepare("SELECT count(*) n FROM projects").get()!.n, 2);
});
