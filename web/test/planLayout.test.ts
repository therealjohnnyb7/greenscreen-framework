import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `
    export * from "./src/lib/planLayout";
    export * from "./src/lib/spec";
    export {styles} from "./src/lib/hookStyles";
    export {poseAt, motionAt, REDZONE} from "./src/lib/preview";
  `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { planLayout, normalizeSpec, styles, FORMATS, poseAt, motionAt, REDZONE } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
test("plan speaker and animated hooks clear the editor overlay during handheld motion", () => {
  for (const format of Object.keys(FORMATS)) {
    const [w, h] = FORMATS[format];
    const scenes = [planLayout(format), ...styles.map(({ scene }) => ({ ...scene, ...planLayout(format, scene) }))];
    const spec = normalizeSpec({ format, scenes });
    for (const [seed, sc] of spec.scenes.entries()) {
      for (let frame = 0; frame < sc.dur * 30; frame++) {
        const t = frame / 30;
        const { g, cx, cy } = poseAt(spec, sc, { meta: { w, h } }, t);
        const m = motionAt("handheld", w / 1080, seed, t);
        const dx = (g.w + Math.abs(m.rot) * g.h) / 2;
        const dy = (g.h + Math.abs(m.rot) * g.w) / 2;
        assert.ok(cx + m.dx - dx >= 0 && cx + m.dx + dx <= w * (1 - REDZONE.right));
        assert.ok(cy + m.dy - dy >= h * REDZONE.top && cy + m.dy + dy <= h * (1 - REDZONE.bottom));
      }
    }
  }
});
test("a plan whose avatar holds a mic gets studio sound", async () => {
  const { newPlanSpec } = await import("../src/lib/plan.ts");
  const settings = { aspect: "9:16" } as any;
  assert.deepEqual(
    newPlanSpec({ prompt: "talking head of this person, holding the small fuzzy mic", settings }).style,
    { audio: { room: "off" } },
  );
  assert.deepEqual(newPlanSpec({ prompt: "talking head, hand motions", settings }).style, {});
});
