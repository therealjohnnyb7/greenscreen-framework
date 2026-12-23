import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `export * from "./src/lib/enter.ts"; export {normalizeScene} from "./src/lib/spec.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { enterAmount, enterTransform, ENTER_DUR, whipDir, normalizeScene } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
test("entry effects: strong at the start, gone after their length; same whip direction as compose.py", () => {
  for (const e of ["zoom", "whip", "shake"]) {
    const a = enterTransform(e, "abc123", 0.01, 1080, 1920);
    assert.ok(a.s > 1, e);
    assert.deepEqual(enterTransform(e, "abc123", ENTER_DUR[e] + 0.01, 1080, 1920), { s: 1, dx: 0, dy: 0 });
  }
  assert.equal(whipDir("abc123"), 1);
  assert.equal(whipDir("abc124"), -1);
  assert.ok(enterTransform("whip", "abc123", 0, 1080, 1920).dx > 0);
  assert.equal(enterAmount("flash", 0), 1);
  assert.equal(enterAmount("flash", 0.3), 0);
  assert.equal(enterAmount("glitch", 0.13), 0);
  assert.equal(normalizeScene({ enter: "whip" }).enter, "whip");
  assert.equal(normalizeScene({ enter: "spin" }).enter, "none");
});
