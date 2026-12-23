import { test } from "node:test";
import assert from "node:assert/strict";
import {
  autoDur,
  carrySettings,
  changeSettings,
  DEFAULT_SETTINGS,
  newSegment,
  normalizePlanData,
  normalizeSettings,
  MUSE_DEFAULT_AT,
  type PlanData,
} from "../src/lib/plan.ts";
import { repair } from "../worker/speech.ts";
const MUSE = "muse-video-2";
const WAN = { model: "wan-4-preview" };
const plan = (texts: string[], settings = {}): PlanData => {
  const st = normalizeSettings(settings);
  return normalizePlanData({ settings: st, segments: texts.map((t) => newSegment(t, st)) });
};
test("a new plan uses Muse Video 2 at 720p; a stored Wan plan and a bare Wan request stay at 480p", () => {
  const d = normalizeSettings(undefined);
  assert.deepEqual([d.model, d.resolution, d.sound], [MUSE, "720p", true]);
  assert.equal(normalizeSettings(WAN).resolution, "480p");
  assert.deepEqual(normalizeSettings(plan(["Look!"], WAN).settings), normalizeSettings(WAN));
});
test("a new plan made from an old Wan plan moves to Muse; a Wan picked later and a silent plan stay", () => {
  const old = normalizeSettings({ ...WAN, aspect: "3:4", maxSec: 12, wps: 3 });
  assert.deepEqual(carrySettings(old, MUSE_DEFAULT_AT - 1), { ...old, model: MUSE, resolution: "720p" });
  assert.deepEqual(carrySettings(old, MUSE_DEFAULT_AT), old);
  const silent = normalizeSettings({ ...WAN, sound: false });
  assert.deepEqual(carrySettings(silent, 0), silent);
});
test("Muse Video 2 settings stay inside what VidLab accepts; Wan settings are unchanged", () => {
  assert.deepEqual(normalizeSettings({ model: MUSE, resolution: "480p", sound: false, maxSec: 45 }), {
    ...DEFAULT_SETTINGS,
    model: MUSE,
    resolution: "720p",
    sound: true,
    maxSec: 30,
  });
  for (const model of ["wan-4-preview", "wan-4-prime"])
    assert.deepEqual(normalizeSettings({ model, resolution: "1080p", sound: false, maxSec: 45 }), {
      ...DEFAULT_SETTINGS,
      model,
      resolution: "1080p",
      sound: false,
      maxSec: 45,
    });
});
test("switching models refits unsent clips only, and going back to Wan restores the cheap quality", () => {
  const d = plan(["Look!", "one two three four five six seven eight nine ten eleven twelve"], WAN);
  assert.deepEqual(
    d.segments.map((s) => s.dur),
    [3, 5],
  );
  d.segments.push({ ...newSegment("Done.", d.settings), status: "succeeded" });
  const muse = changeSettings(d, { model: MUSE });
  assert.equal(muse.settings.resolution, "720p");
  assert.deepEqual(
    muse.segments.map((s) => s.dur),
    [4, 5, 3],
  );
  const stored = normalizePlanData(muse);
  assert.deepEqual([stored.settings, stored.segments.map((s) => s.dur)], [muse.settings, [4, 5, 3]]);
  const back = changeSettings(muse, { model: "wan-4-preview" });
  assert.equal(back.settings.resolution, "480p");
  assert.deepEqual(
    back.segments.map((s) => s.dur),
    [3, 5, 3],
  );
  const hd = changeSettings(plan(["Look!"], { ...WAN, resolution: "1080p" }), { model: "wan-4-prime" });
  assert.equal(hd.settings.resolution, "1080p");
  const long = plan(["Look!"], WAN);
  long.segments[0].dur = 40;
  assert.equal(changeSettings(long, { model: MUSE }).segments[0].dur, 30);
  long.segments[0].dur = 9;
  assert.equal(changeSettings(long, { model: MUSE }).segments[0].dur, 9);
});
test("short lines and speech repairs respect the 4 second minimum", () => {
  const st = normalizeSettings({ model: MUSE });
  assert.equal(autoDur("Look!", st), 4);
  assert.equal(repair(newSegment("Look!", st), st)?.dur, 4);
  assert.equal(repair(newSegment("Look!", normalizeSettings(WAN)), normalizeSettings(WAN))?.dur, 3);
});
