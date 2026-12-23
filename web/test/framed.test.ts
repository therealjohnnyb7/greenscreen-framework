import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutAt, layoutOf, pickSolo, varySolo, soloOf, withLayout, zoomAt } from "../src/lib/framed.ts";
import { applyStyle, styleLayouts, VIDEO_STYLES } from "../src/lib/videoStyle.ts";
import { newSegment, normalizePlanData, DEFAULT_SETTINGS, splitPlan } from "../src/lib/plan.ts";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `export * from "./src/lib/spec"; export * from "./src/lib/geometry"; export { vary } from "./src/lib/variations"; export { fitLayout } from "./src/lib/fitLayout";`,
    resolveDir: process.cwd(),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
});
const lib = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
test("a green screen scene keeps its exact shape; layout fields are kept, limited and sorted", () => {
  const green = lib.normalizeScene({ id: "abcd" });
  assert.ok(!("layout" in green) && !("frame" in green) && !("card" in green));
  assert.ok(!("layout" in lib.normalizeScene({ layout: "nope" })));
  const sc = lib.normalizeScene({
    layout: "card",
    frame: {
      zoom: 9,
      cuts: [
        { t: 3, zoom: 1 },
        { t: 1, zoom: 1.2 },
      ],
    },
    card: { w: 5, s: 2, e: 1 },
  });
  assert.equal(sc.layout, "card");
  assert.deepEqual(sc.frame, {
    x: 0.5,
    y: 0.35,
    zoom: 3,
    cuts: [
      { t: 1, zoom: 1.2 },
      { t: 3, zoom: 1 },
    ],
  });
  assert.deepEqual([sc.card.w, sc.card.s, sc.card.e], [1, 2, null]);
  assert.deepEqual(
    [0.5, 1, 2.9, 3].map((t) => zoomAt(sc.frame, t)),
    [3, 1.2, 1.2, 1],
  );
  assert.deepEqual(lib.normalizeScene(sc), sc);
});
test("what is drawn: no clip = no layout; a card needs a photo and gives way to a camera roll intro", () => {
  const cue = { albumId: "work", photoId: null, seconds: 1, personaId: 1, brandId: null, asset: "a", recreated: false };
  assert.equal(layoutOf({ layout: "full", clip: null, background: null }), null);
  assert.equal(layoutOf({ layout: "card", clip: "c", background: null }), "full");
  assert.equal(layoutOf({ layout: "card", clip: "c", background: "b", photoCue: cue }), "full");
  assert.equal(layoutOf({ layout: "card", clip: "c", background: "b" }), "card");
  const sc = lib.normalizeScene({});
  assert.deepEqual(withLayout(withLayout(sc, "card"), null).capPos, { x: 0.45, y: 0.61 });
  assert.ok(!("layout" in withLayout(withLayout(sc, "card"), null)));
});
test("each style gives every clip a layout by position", () => {
  const show = (s: any, n: number) =>
    styleLayouts(s, n)
      .map((x) => x ?? "green")
      .join(" ");
  assert.equal(show(undefined, 2), "green green");
  assert.equal(show("reveal", 4), "full green green green");
  assert.equal(show("list", 5), "full photo photo photo full");
  assert.equal(show("psa", 1), "full");
  assert.equal(show("psa", 2), "full card");
  assert.equal(show("psa", 3), "full card full");
  assert.equal(show("psa", 4), "full full card full");
  assert.equal(show("psa", 5), "full full card card full");
  for (const s of Object.values(VIDEO_STYLES)) assert.ok(s.write.startsWith("STRUCTURE"));
  const segs = splitPlan("One here\n\nTwo here\n\nThree here", DEFAULT_SETTINGS, "list");
  assert.deepEqual(
    segs.map((s) => s.layout),
    ["full", "photo", "full"],
  );
  assert.ok(applyStyle(undefined, segs).every((s) => !("layout" in s)));
  const sent = { ...newSegment("Sent", DEFAULT_SETTINGS), status: "succeeded" as const };
  assert.equal(applyStyle("psa", [sent])[0].layout, undefined);
  const data = normalizePlanData({ style: "psa", segments: segs });
  assert.deepEqual([data.style, ...data.segments.map((s) => s.layout)], ["psa", "full", "photo", "full"]);
  assert.ok(!("style" in normalizePlanData({ style: "toString" })));
});
test("a full frame never shows an edge, at any zoom, focus, format or motion", () => {
  for (const format of ["9:16", "4:5", "1:1", "16:9"])
    for (const motion of ["none", "handheld", "shaky"])
      for (const x of [0, 0.5, 1])
        for (const zoom of [1, 1.3]) {
          const spec = lib.normalizeSpec({
            format,
            style: { motion },
            scenes: [{ clip: "clip1", layout: "full", frame: { x, y: x, zoom } }],
          });
          const [W, H] = lib.FORMATS[format];
          for (let t = 0; t < 12; t += 0.21) {
            const v = lib.frameView(spec, spec.scenes[0], { meta: { w: 720, h: 1280 } }, t),
              m = lib.motionAt(motion, W / 1080, 0, t);
            for (const [px, py] of [
              [0, 0],
              [W, 0],
              [0, H],
              [W, H],
            ]) {
              const a = px - W / 2 - m.dx,
                b = py - H / 2 - m.dy,
                c = Math.cos(m.rot),
                s = Math.sin(m.rot);
              const sx = v.cx + (c * a + s * b) / v.z,
                sy = v.cy + (c * b - s * a) / v.z;
              assert.ok(
                sx > -0.6 && sy > -0.6 && sx < v.w + 0.6 && sy < v.h + 0.6,
                `${format} ${motion} ${x} ${zoom} ${t}: ${sx} ${sy}`,
              );
            }
          }
        }
});
test("Vary gives full frames zoom cuts, leaves photos alone and keeps captions off the card", () => {
  const words = Array.from({ length: 36 }, (_, i) => ({
    w: i % 6 === 5 ? "stop." : "word",
    s: i * 0.33,
    e: i * 0.33 + 0.3,
  }));
  const clip = (id: string) => ({ id, status: "ready", meta: { w: 720, h: 1280, duration: 12 }, words });
  const photo = (id: string) => ({ id, status: "ready", meta: { w: 800, h: 600 }, words: [] });
  const assets = new Map<string, any>(["clip1", "clip2", "clip3", "clip4"].map((id) => [id, clip(id)]));
  for (const id of ["photo1", "photo2", "photo3"]) assets.set(id, photo(id));
  const spec = lib.normalizeSpec({
    scenes: [
      { id: "aaaa", clip: "clip1", layout: "full" },
      { id: "bbbb", clip: "clip2", background: "photo1", layout: "photo" },
      { id: "cccc", clip: "clip3", background: "photo2", layout: "card" },
      { id: "dddd", clip: "clip4", background: "photo3" },
    ],
  });
  const dir = {
    title: "t",
    intent: "i",
    images: 0,
    scenes: spec.scenes.map((_: any, i: number) => ({
      x: 0.6,
      close: i % 2 === 0,
      moves: [{ t: 4, x: 0.3, ease: "smooth" }],
      caption: [0.45, 0.4],
      focus: [0.5, 0.5],
      zoom: 1.1,
      warmth: 1,
      light: 1,
      tilt: 7,
      size: 0.62,
    })),
  };
  for (let seed = 0; seed < 6; seed++) {
    const cut = lib.vary(spec, assets, seed, dir);
    lib.fitLayout(cut, assets, (_f: string, px: number, row: string) => row.length * px * 0.52);
    const [full, photoOnly, card, green] = cut.spec.scenes;
    assert.ok(full.frame.cuts.length >= 1 && full.keys.length === 0 && full.rot === 0);
    assert.ok(new Set([full.frame.zoom, ...full.frame.cuts.map((c: any) => c.zoom)]).size > 1);
    assert.equal(photoOnly.frame, undefined);
    assert.ok(green.keys.length >= 1);
    const c = { y: 0.755, h: 0.19 };
    assert.ok(
      card.capPos.y < c.y - c.h / 2 - 0.02 || card.capPos.y > c.y + c.h / 2 + 0.02,
      "caption on the card " + card.capPos.y,
    );
    assert.ok(full.capPos.y > 0.55, "caption on the face " + full.capPos.y);
  }
});
test("words that Whisper split are one word again in captions", () => {
  const w = (t: string) => t.split(" ").map((x, i) => ({ w: x, s: i * 0.3, e: i * 0.3 + 0.25 }));
  const text = (t: string) =>
    lib
      .autoCaptions(w(t), 0, null)
      .map((c: any) => c.text)
      .join(" ");
  assert.equal(text("Peace out y 'all"), "Peace out y'all");
  assert.equal(text("that sign -up charge"), "that sign-up charge");
  assert.equal(text("go to example .shop, leave"), "go to example.shop leave");
  assert.equal(text("tell 'em now 'til then 'cause it 's fine"), "tell 'em now 'til then 'cause it's fine");
});
test("mix: 3-4 s of only the person to the end of a phrase, then green screen", () => {
  const sc = lib.normalizeScene({ layout: "mix", clip: "clip1" });
  assert.equal(layoutOf(sc), null);
  assert.deepEqual(soloOf(sc, 10), { s: 0, e: 3.5 });
  assert.deepEqual(
    [0, 3.4, 3.5, 9].map((t) => layoutAt(sc, t, 10)),
    ["full", "full", null, null],
  );
  assert.equal(soloOf({ ...sc, layout: undefined }, 10), null);
  const text =
    "One two three four five six. This part is only his face now. Then back to the photo again and more words follow here okay bye".split(
      " ",
    );
  const words = text.map((w, i) => ({ w, s: 1 + i * 0.5, e: 1.4 + i * 0.5 }));
  const cut = pickSolo({ ...sc, trim: { start: 1, end: null }, speed: 1 }, { words }, 12.5);
  assert.deepEqual(cut, { s: 0, e: 3 });
  for (const dur of [3, 5, 8, 15]) {
    const p = pickSolo(sc, { words: [] }, dur);
    assert.ok(p.s === 0 && p.e < dur && p.e - p.s <= 3.51);
  }
  assert.deepEqual(
    styleLayouts("mix", 5).map((x) => x ?? "green"),
    ["green", "mix", "green", "mix", "green"],
  );
  assert.deepEqual(lib.normalizeScene({ ...sc, solo: { s: 2, e: 5 } }).solo, { s: 2, e: 5 });
});
test("mirror is opt-in and survives the layout changes and spec round trip", () => {
  const sc = lib.normalizeScene({ clip: "a12345678901", mirror: true });
  for (const layout of ["mix", "full", "card", null] as const) {
    const spec = lib.normalizeSpec({ scenes: [withLayout(sc, layout)] });
    assert.equal(spec.scenes[0].mirror, true);
    assert.equal(spec.scenes[0].bg.mirror, undefined);
  }
  for (const mirror of [undefined, false, "false", 1]) assert.equal(lib.normalizeScene({ mirror }).mirror, undefined);
});
test("Vary respects the intro, short scenes and phrase timing after trim and speed", () => {
  const sc = lib.normalizeScene({ clip: "clip1", layout: "mix", speed: 2, trim: { start: 1 } });
  const words = [
    { w: "Now.", s: 1 },
    { w: "Next", s: 5.2 },
  ];
  assert.deepEqual(varySolo(sc, { words }, 10, 0, []), { s: 0, e: 2.1 });
  for (const dur of [0.5, 1, 3, 5, 12])
    for (let seed = 0; seed < 12; seed++) {
      const { s, e } = varySolo({ ...sc, photoCue: { seconds: 2 } }, {}, dur, seed, []);
      assert.equal(s, Math.min(2, dur - 0.5));
      assert.ok(e > s && e < dur);
    }
});
