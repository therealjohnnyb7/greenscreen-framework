import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `export * from "./src/lib/sceneCopy.ts";export * from "./src/lib/spec.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { insertScenes, unavailable, normalizeSpec } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const source = normalizeSpec({
  style: { person: { side: "left", height: 0.66 }, captions: { font: "sf-bold" } },
  scenes: [
    {
      id: "first",
      clip: "a12345678901",
      background: "a23456789012",
      captions: [{ text: "Sale", s: 0, e: 2 }],
      texts: [{ id: "sale", text: "Title" }],
      trim: { start: 0.2, end: 6 },
      speed: 1.2,
      rot: -6,
      keys: [{ t: 3, x: 0.1, y: 0.2, h: 0.3, r: 6 }],
    },
    { id: "second" },
    { id: "third", dur: 4, side: "right" },
  ],
});
const target = normalizeSpec({
  style: { audio: { music: "a34567890123" } },
  scenes: [{ id: "first" }, { id: "last" }],
});
test("cross-project copies keep timeline order and source framing with fresh IDs and independent edits", () => {
  const before = JSON.stringify([source, target]);
  const next = insertScenes(target, source, new Set(["third", "first"]), 1);
  assert.deepEqual(next.style, target.style);
  assert.equal(next.scenes.length, 4);
  const [first, copy, third, last] = next.scenes;
  assert.deepEqual([first, last], target.scenes);
  assert.equal(third.side, "right");
  assert.equal(third.dur, 4);
  assert.equal(copy.side, "left");
  assert.equal(copy.height, 0.66);
  assert.equal(copy.texts[0].font, "sf-bold");
  assert.notEqual(copy.texts[0].id, "sale");
  assert.equal(new Set(next.scenes.map((s) => s.id)).size, 4);
  for (const key of ["clip", "background", "captions", "trim", "speed", "rot", "keys", "adjust", "crop", "bg", "nudge"])
    assert.deepEqual(copy[key], source.scenes[0][key]);
  copy.captions[0].text = "Changed";
  copy.keys[0].x = 0.4;
  assert.equal(JSON.stringify([source, target]), before);
});
test("empty projects accept scenes, blocked media and overflowing timelines cannot be silently copied", () => {
  const selection = new Set(["first"]);
  assert.equal(insertScenes(normalizeSpec({}), source, selection, 0).scenes.length, 1);
  assert.throws(
    () => insertScenes({ ...target, scenes: Array(50).fill(target.scenes[0]) }, source, selection, 50),
    /50/,
  );
  assert.throws(() => insertScenes(target, source, new Set(["missing"]), 1));
  assert.ok(unavailable(source.scenes[0], new Map(), {}));
  assert.ok(unavailable(source.scenes[1], new Map(), { second: { state: "making" } }));
  assert.equal(unavailable(source.scenes[1], new Map(), {}), "");
});
