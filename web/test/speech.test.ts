import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewSpeech, repair } from "../worker/speech.ts";
import { DEFAULT_SETTINGS, needsTranscriptReview, newSegment } from "../src/lib/plan.ts";
test("trim outer chatter only at safe word boundaries", () => {
  const heard = ["Um", "Don't", "go!", "now"].map((w, i) => ({ w, s: i, e: i + 1 }));
  assert.deepEqual(reviewSpeech("{pause} DON’T go", heard, 7).trim, { start: 1, end: 3 });
  assert.equal(reviewSpeech("Um go", heard, 7).trim, null);
  assert.equal(reviewSpeech("Don't go home", heard, 7).trim, null);
  heard[3].s = 2.7;
  assert.equal(reviewSpeech("Don't go", heard, 7).trim, null);
  assert.equal(reviewSpeech("Don't go", [], 7).trim, null);
});
test("repair leaves dialogue intact, flags broken directions and oversized copy", () => {
  const fix = (line: string) => repair(newSegment(line, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
  assert.equal(fix("{smiles} {laughs}"), null);
  assert.equal(fix("{smiles Hello"), null);
  assert.equal(fix("word ".repeat(100)), null);
  assert.match(fix("{smiles} Hello!")!.instruction, /"Hello!"/);
  assert.equal(fix("Narrator: [smiles] Hello!")!.line, "Hello!");
});
test("common spoken prices and percentages match without hiding changed amounts", () => {
  const heard = ["Five", "dollars", "and", "twenty", "percent"].map((w, i) => ({ w, s: i, e: i + 1 }));
  assert.ok(reviewSpeech("$5 and 20%", heard, 7).trim);
  assert.equal(reviewSpeech("$6 and 20%", heard, 7).trim, null);
});
test("distinguish transcript holds from generation and preparation failures", () => {
  const held = {
    status: "failed" as const,
    asset: "clip",
    error: "Review this take. Speech differs from the script. Heard …",
  };
  assert.equal(needsTranscriptReview(held), true);
  assert.equal(
    needsTranscriptReview({ ...held, status: "succeeded", error: null, speechWarning: "No speech detected." }),
    true,
  );
  assert.equal(needsTranscriptReview({ ...held, review: "Transcript review", error: "Check wording" }), true);
  assert.equal(needsTranscriptReview({ ...held, error: "Clip preparation failed" }), false);
  assert.equal(needsTranscriptReview({ ...held, asset: null, error: "Generation cancelled" }), false);
});
test("accept equivalent hook transcripts while preserving word boundaries and rejecting ad libs", () => {
  const match = (text: string, transcript: string) =>
    reviewSpeech(
      text,
      transcript.split(" ").map((w, i) => ({ w, s: i, e: i + 1 })),
      10,
    );
  assert.ok(match("gate keep this", "gatekeep this").trim);
  assert.ok(match("ya girl has payback", "your girl has payback").trim);
  assert.deepEqual(match("used make up", "used makeup random words").trim, { start: 0, end: 2 });
  assert.ok(match("used makeup", "used make up").trim);
  assert.equal(match("make", "makeup").trim, null);
  assert.equal(match("ya girl", "your other girl").trim, null);
  assert.equal(match("ya know", "your know").trim, null);
  assert.equal(match("your girl", "my girl").trim, null);
});
test("script numbers become English speech before timing, splitting, and generation", async () => {
  const { spokenNumbers } = await import("../src/lib/spokenNumbers.ts");
  const { words, splitScript, buildPrompt, autoDur } = await import("../src/lib/plan.ts");
  const pairs = [
    ["$150", "one hundred and fifty dollars"],
    [
      "$1.01, $0.50 and $1,200.99.",
      "one dollar and one cent, fifty cents and one thousand two hundred dollars and ninety nine cents.",
    ],
    [
      "60 days, 25% off, 2.5 years, 3rd place.",
      "sixty days, twenty five percent off, two point five years, third place.",
    ],
    ["$5-$20", "five dollars to twenty dollars"],
    [
      "{pause 2 seconds} 10 at https://shop.com/20 with SAVE50",
      "{pause 2 seconds} ten at https://shop.com/20 with SAVE50",
    ],
    ["$1.5M and 1,005", "one point five million dollars and one thousand and five"],
  ];
  for (const [raw, expected] of pairs) {
    assert.equal(spokenNumbers(raw), expected);
    assert.equal(spokenNumbers(expected), expected);
  }
  assert.equal(words("$150"), 5);
  assert.equal(autoDur("Get $150 every 30 days", DEFAULT_SETTINGS), 4);
  assert.deepEqual(splitScript("Earn $150.\n\nSave 10%.", DEFAULT_SETTINGS), [
    "Earn one hundred and fifty dollars.",
    "Save ten percent.",
  ]);
  assert.equal(buildPrompt("Take 2: {script}", "Earn $150."), "Take 2: Earn one hundred and fifty dollars.");
});
test("currency matches formatted transcripts and optional and without accepting another price", () => {
  const match = (text: string) =>
    reviewSpeech(
      "Get $150 today",
      text.split(" ").map((w, i) => ({ w, s: i, e: i + 1 })),
      12,
    );
  assert.ok(match("Get one hundred fifty dollars today").trim);
  assert.ok(match("Get one hundred and fifty dollars today").trim);
  assert.ok(match("Get $150 today").trim);
  assert.equal(match("Get $151 today").trim, null);
  assert.equal(match("Get one hundred dollars today").trim, null);
  assert.deepEqual(match("Get $150 today whatever").trim, { start: 0, end: 3 });
});
test("SUNSET photos transcription repair preserves timing and checks the rest of the line", () => {
  const heard = "Good sun set photos today".split(" ").map((w, i) => ({ w, s: i, e: i + 1 }));
  const result = reviewSpeech("Good SUNSET photos today", heard, 5);
  assert.deepEqual(result.trim, { start: 0, end: null });
  assert.deepEqual(result.captionWords[1], { w: "SUNSET", s: 1, e: 3 });
  assert.equal(heard[1].w, "sun");
  assert.equal(reviewSpeech("Good SUNSET photos tomorrow", heard, 5).trim, null);
  assert.equal(reviewSpeech("Good SUNSET later", heard, 5).trim, null);
});
test("a brand spelling that sounds like a common word matches (one vowel, 6+ letters); other changes do not", () => {
  const heard = "your fantastic rewards points can stack"
    .split(" ")
    .map((w, i) => ({ w, s: i * 0.5, e: i * 0.5 + 0.4 }));
  assert.ok(reviewSpeech("Your Fantestic Rewards points can stack", heard, 4).trim);
  assert.equal(reviewSpeech("Your Fentostic Rewards points can stack", heard, 4).trim, null);
  assert.equal(reviewSpeech("Your Fantastic Rewards pants can stack", heard, 4).trim, null);
});
