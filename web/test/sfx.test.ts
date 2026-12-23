import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const bundle = await build({
  stdin: { contents: `export * from "./src/lib/sfx.ts";`, resolveDir: process.cwd() },
  bundle: true,
  format: "esm",
  write: false,
});
const { sfxEvents, sfxSound, choose } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
test("editor effects: same events and sample choices as render/sfx.py", () => {
  const py = [
    [0, "hit", "boom", 1.03, 0.9],
    [0, "pop", "pop", 1.03, 0.9],
    [4.2, "whip", "whoosh-big", 0.99, 0.9],
    [6.7, "pop", "sparkle", 0.97, 0.95],
    [13.3, "cut", "swipe", 1.03, 0.9],
    [20.8, "flash", "old-flash", 0.97, 0.95],
    [20.8, "riser", "riser", 1.05, 0.95],
  ];
  const lib = JSON.parse(readFileSync(new URL("../public/sfx/sfx.json", import.meta.url), "utf8"));
  const ev = sfxEvents(
    [0, 4.2, 13.3, 20.8],
    26.8,
    [[{ text: "WAIT", s: 0 }], [{ text: "x", s: 2.5 }], [], []],
    ["whoosh", "pop", "riser", "hit"],
    ["none", "whip", "none", "flash"],
  );
  assert.deepEqual(
    ev.map(([t, p]: any) => [Math.round(t * 100) / 100, p]),
    py.map((x) => [x[0], x[1]]),
  );
  ev.forEach(([, pool]: any, j: number) => {
    const [name, rate, gain] = choose(42, j, pool, lib.pools[pool]);
    assert.equal(name, py[j][2]);
    assert.ok(Math.abs(rate - (py[j][3] as number)) < 1e-9 && Math.abs(gain - (py[j][4] as number)) < 1e-9);
    assert.ok(lib.sounds[name]?.file);
  });
});
test("editor effects: same events as render/sfx.py; sounds normalised and finite", () => {
  const py = [
    [0, "hit"],
    [0, "pop"],
    [4.2, "cut"],
    [6.7, "pop"],
    [13.3, "cut"],
    [20.8, "riser"],
    [20.8, "cut"],
  ];
  const ev = sfxEvents(
    [0, 4.2, 13.3, 20.8],
    26.8,
    [[{ text: "WAIT", s: 0 }], [{ text: "x", s: 2.5 }], [], []],
    ["whoosh", "pop", "riser", "hit"],
  );
  const key = (e: any[]) => e.map(([t, k]) => Math.round(t * 100) / 100 + k).sort();
  assert.deepEqual(key(ev), key(py));
  for (const k of ["cut", "pop", "riser", "hit"]) {
    const s = sfxSound(5, k, 0, 7, -12);
    const peak = Math.max(...Array.from(s.samples as Float32Array, Math.abs));
    assert.ok(Math.abs(peak - 1) < 1e-5 && s.samples.every(Number.isFinite), k);
    assert.ok(s.gain > 0 && s.gain <= 0.26);
  }
});
