import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `export * from "./src/lib/soundVariety.ts"; export {normalizeSpec} from "./src/lib/spec.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { varySpeed, varySound, varyMotion, fingerprint, pickShift, normalizeSpec } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const spec = normalizeSpec({
  scenes: [
    { clip: "clip1", captions: [{ text: "hi", s: 1, e: 2 }], texts: [{ text: "WAIT", s: 0.5, e: 2 }] },
    { clip: "clip2" },
    { clip: "clip3" },
    { clip: null, dur: 3, background: "img1" },
  ],
});
const tracks = Array.from({ length: 8 }, (_, i) => ({ id: "atrack000000" + i, duration: 300 }));
test("varySpeed: one noticeable factor for talking scenes; captions and texts move with it", () => {
  for (let n = 0; n < 50; n++) {
    const s = varySpeed(spec);
    const f = s.scenes[0].speed;
    assert.ok(f >= 0.96 && f <= 1.06 && Math.abs(f - 1) >= 0.01, String(f));
    assert.ok(s.scenes.slice(0, 3).every((sc: any) => sc.speed === f));
    assert.equal(s.scenes[3].speed, 1);
    assert.equal(s.scenes[0].captions[0].s, Math.round((1 / f) * 100) / 100);
  }
});
test("varySound: library music at a new start, quiet; different combinations; own music kept", () => {
  const seen = new Set<string>();
  const prev: any[] = [];
  for (let n = 0; n < 25; n++) {
    const s = varySound(spec, tracks, prev, 40);
    const a = s.style.audio;
    assert.equal(a.sfx.on, true);
    assert.ok(a.sfx.kinds.includes("whoosh"));
    assert.ok(s.scenes.slice(1).every((sc: any) => sc.enter !== "none"));
    assert.ok(tracks.some((t) => t.id === a.music));
    assert.ok(a.musicStart >= 5 && a.musicStart <= 300 - 40 - 8);
    assert.equal(a.musicVolume, -17);
    if (n < 8)
      assert.ok(!prev.some((p) => p.style.audio.music === a.music), "a fresh track while there are unused ones");
    for (let i = 1; i < s.scenes.length; i++)
      if (s.scenes[i].enter !== "none") assert.notEqual(s.scenes[i].enter, s.scenes[i - 1].enter);
    assert.ok(!seen.has(fingerprint(s)));
    seen.add(fingerprint(s));
    prev.push(s);
  }
  const own = { ...spec, style: { ...spec.style, audio: { ...spec.style.audio, music: "amysong00000" } } };
  assert.equal(varySound(own, tracks, [], 40).style.audio.music, "amysong00000");
});
test("varySpeed: earlier cuts' speeds are not reused while others are free", () => {
  const prev: any[] = [];
  for (let n = 0; n < 8; n++) prev.push(varySpeed(spec, prev));
  assert.equal(new Set(prev.map((s) => s.scenes[0].speed)).size, 8);
});
test("pickShift: voice pitch 0.6-1.5 semitones, apart from earlier cuts", () => {
  for (let run = 0; run < 200; run++) {
    const prev: number[] = [];
    for (let n = 0; n < 5; n++) {
      const v = pickShift(prev);
      assert.ok(Math.abs(v) >= 0.6 && Math.abs(v) <= 1.5);
      assert.ok(
        prev.every((p) => Math.abs(p - v) >= 0.4 - 1e-9),
        JSON.stringify([prev, v]),
      );
      prev.push(v);
    }
  }
});
test("Vary keeps the camera still and mirrors alternate cuts including recreated intros", () => {
  const prev: any[] = [];
  const input = structuredClone(spec);
  input.scenes[0].photoCue = { recreated: true };
  for (let n = 0; n < 12; n++) {
    const cut = varyMotion(input, prev);
    assert.equal(cut.style.motion, "none");
    assert.equal(cut.scenes[0].photoCue.label, false);
    for (const scene of cut.scenes) assert.equal(scene.mirror, !!scene.clip && n % 2 === 1);
    prev.push(cut);
  }
  assert.equal(input.scenes[0].photoCue.label, undefined);
});
test("music rotates across hook groups and a missing library is explicit", () => {
  assert.throws(() => varySound(spec, []), /music/);
  const batch = tracks
    .slice(1)
    .map((t) => ({ ...spec, style: { ...spec.style, audio: { ...spec.style.audio, music: t.id } } }));
  assert.equal(varySound(spec, tracks, [], 40, batch).style.audio.music, tracks[0].id);
});
