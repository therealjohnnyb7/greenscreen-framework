import { describePending } from "../worker/brandVision.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { build } from "esbuild";
const bundle = await build({ entryPoints: ["worker/index.ts"], bundle: true, format: "esm", write: false });
const { default: worker } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const libBundle = await build({ entryPoints: ["src/lib/hooks.ts"], bundle: true, format: "esm", write: false });
const { bodyReferent, hookIssues, hookTarget, keepCues, tidy } = await import(
  "data:text/javascript;base64," + Buffer.from(libBundle.outputFiles[0].contents).toString("base64")
);
const cronBundle = await build({ entryPoints: ["worker/plans.ts"], bundle: true, format: "esm", write: false });
const { plansCron } = await import(
  "data:text/javascript;base64," + Buffer.from(cronBundle.outputFiles[0].contents).toString("base64")
);
test("Hook creation, sharing, retries and reuse", async (t) => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      let args = [];
      return {
        bind(...values) {
          args = values;
          return this;
        },
        first() {
          return stmt.get(...args);
        },
        all() {
          return { results: stmt.all(...args) };
        },
        run() {
          const meta = stmt.run(...args);
          return { meta: { ...meta, last_row_id: meta.lastInsertRowid } };
        },
      };
    },
    batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.run());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const token = "gsa_" + "b".repeat(32);
  const env = {
    DB,
    AGENT_TOKENS: "tester:" + createHash("sha256").update(token).digest("hex"),
    VIDLAB_API_KEY: "fake",
    MEDIA: {
      put: async () => {},
      get: async () => ({ httpMetadata: { contentType: "image/jpeg" }, arrayBuffer: () => new ArrayBuffer(4) }),
    },
    OLLAMA_API_KEY: "fake-ollama",
  };
  const chats = [];
  const quoted = [];
  const sent = [];
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/api/inventory/avatars")) return Response.json({ count: 1 });
    if (url.endsWith("/api/personas")) return Response.json([]);
    if (url === "https://ollama.com/api/chat") {
      assert.equal(init.headers.authorization, "Bearer fake-ollama");
      const chat = JSON.parse(init.body);
      assert.equal(chat.model, "deepseek-v4.1-flash:1214");
      chats.push(chat);
      if (chat.messages[0].content.includes("coherent visual arc")) {
        const { scenes, swaps } = JSON.parse(chat.messages[1].content);
        assert.deepEqual(swaps, []);
        const direction = {
          title: "Reveal",
          intent: "Highlight the script",
          scenes: scenes.map(({ scene }) => ({
            scene,
            reason: "Reveal the detail",
            x: 0.3,
            close: true,
            moves: [{ t: 3, x: 0.7, ease: "smooth" }],
            focus: [0.5, 0.5],
            zoom: 1.1,
            caption: [0.4, 0.7],
            light: 1,
            warmth: -1,
            tilt: 0,
          })),
        };
        return Response.json({ message: { content: JSON.stringify(direction) } });
      }
      if (chat.messages[0].content.includes("talking-head video script")) {
        const args = JSON.parse(chat.messages[1].content);
        return Response.json({
          message: {
            content:
              args.brief === "broken" ? "{}" : JSON.stringify({ clips: ["Look right here.", "Check the receipt."] }),
          },
        });
      }
      if (chat.messages[0].content.includes("searchable background")) {
        assert.deepEqual(chat.messages[1].images, ["AAAAAA=="]);
        return Response.json({ message: { content: "Checkout with shopping carts." } });
      }
      if (chat.messages[0].content.includes("LENGTH: The original") && chat.messages[1].content.includes("Overcap")) {
        const long =
          "Paying for a full year you never planned on really stings, and plenty of Overcap shoppers let it slide every single time because nobody ever points at the little date printed right there on the card.";
        const fits =
          "Your Overcap card hides a date that quietly decides what you pay next year, and almost nobody looks for it.";
        const { count } = JSON.parse(chat.messages[1].content);
        const items = [long, fits].slice(0, count).map((text) => ({ name: "Date", text, delivery: "Calm" }));
        return Response.json({ message: { content: JSON.stringify({ items }) } });
      }
      if (chat.messages[0].content.includes("LENGTH: The original")) {
        const text =
          chat.messages.length > 2
            ? "After two years at that store, {smirks} I can say nobody ever tells members this. The card does far more than the food court. Here is what you miss."
            : "There is a Martly perk.";
        return Response.json({
          message: {
            content: JSON.stringify({ items: [{ angle: "Perk angle", bridge: "rules", text, delivery: "Calm" }] }),
          },
        });
      }
      return Response.json({
        message: { content: JSON.stringify({ items: [{ name: "Warning", text: "Look!", delivery: "Firm" }] }) },
      });
    }
    if (url.endsWith("/uploads")) return Response.json({ url: "https://example.org/ref" });
    if (url.endsWith("/quote")) {
      quoted.push(JSON.parse(init.body).input.prompt);
      bodies.push(JSON.parse(init.body));
      return Response.json({ price_usd: 1, available_usd: 100 });
    }
    if (url.startsWith("https://vidlab.ai/v1/generations/mock"))
      return Response.json({
        status: "succeeded",
        outputs: [{ mime: "video/mp4", url: "https://example.test/clip.mp4" }],
      });
    if (url === "https://example.test/clip.mp4")
      return new Response("movie", { headers: { "content-type": "video/mp4" } });
    assert.equal(url, "https://vidlab.ai/v1/generations");
    sent.push(JSON.parse(init.body).input.prompt);
    bodies.push(JSON.parse(init.body));
    if (sent.length === 2) return Response.json({ error: { message: "fake failure" } }, { status: 400 });
    return Response.json({ id: "mock" + sent.length, status: "queued" });
  });
  const request = async (path, body?, method = body ? "POST" : "GET", expected = 200) => {
    const res = await worker.fetch(
      new Request("https://example.org/api/" + path, {
        method,
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: body && JSON.stringify(body),
      }),
      env,
      { waitUntil() {} },
    );
    const out = await res.json();
    assert.equal(res.status, expected, JSON.stringify(out).slice(0, 200));
    return out;
  };
  const items = ["One", "Two"].map((text) => ({
    text,
    name: text,
    delivery: "Smile",
    scene: { dur: 5, clip: "abcd", texts: [{ text }], keys: [{ t: 2, x: 0.05, h: 0.6 }] },
  }));
  const { style } = await request("hooks/styles", items[0]);
  assert.equal(style.scene.clip, null);
  assert.equal((await request("hooks/styles")).styles[0].scene.keys[0].t, 2);
  assert.equal((await request("hooks/concepts", { count: 1 })).items[0].text, "Look!");
  db.exec(
    "INSERT INTO assets(id,name,key,status,created_at,updated_at) VALUES('a12345678901','avatar','img','ready',1,1)",
  );
  await request("hooks/concepts", { count: 1, style: true, image: "data:image/jpeg;base64,YQ==" });
  assert.equal(chats[0].messages[1].images, undefined);
  assert.deepEqual(chats[1].messages[1].images, ["YQ=="]);
  {
    const opening =
      "Martly quietly rewrote the rules of its membership. The strange part? Members were never told. I spent two years working there, and now I'm laying out what they don't tell you.";
    const n = chats.length;
    const out = await request("hooks/concepts", {
      count: 1,
      context: { opening, body: "Rule one.", maxSeconds: 15 },
      slots: [{ seconds: 5, style: "The warning" }],
    });
    assert.equal(chats.length, n + 2);
    const system = chats[n].messages[0].content;
    assert.match(system, /original opening has 31 spoken words in 4 sentences/);
    assert.match(system, /Each text: 23-39 spoken words/);
    assert.doesNotMatch(system, /3 spoken words per second/);
    assert.equal(JSON.parse(chats[n].messages[1].content).slots[0].seconds, undefined);
    assert.match(chats[n + 1].messages[3].content, /item 1 has 5 words/);
    assert.match(chats[n + 1].messages[3].content, /points at what the next line \("Rule one\."\) is about/);
    assert.match(JSON.parse(chats[n].messages[1].content).slots[0].angle, /^Lead with the most concrete thing/);
    assert.match(system, /- bridge: the subject of "Rule one\."/);
    assert.match(out.items[0].text, /^After two years at that store, I can say nobody/);
    assert.equal(out.items[0].name, "Perk angle");
    assert.equal(out.items[0].angle, undefined);
    assert.equal(out.items[0].bridge, undefined);
  }
  {
    const n = chats.length;
    await request("hooks/concepts", {
      count: 1,
      context: {
        opening: "Martly hot dogs.",
        body: "They still cost a dollar fifty. Later tip: refills.",
        maxSeconds: 7,
        wps: 2.5,
      },
      slots: [{ style: "The warning" }],
    });
    const system = chats[n].messages[0].content;
    assert.match(system, /The next line they say is "They still cost a dollar fifty\."/);
    assert.equal(JSON.parse(chats[n].messages[1].content).slots[0].angle, undefined);
    assert.match(system, /Facts: only what context.opening and the next line state/);
    assert.doesNotMatch(chats[n].messages[1].content, /Later tip/);
    assert.match(system, /starts with "They", so every text must contain the exact words "Martly hot dogs"/);
  }
  {
    const context = {
      opening:
        "I spent years shopping at Overcap without knowing this. The membership has a reset date, and if you miss it you pay full price for another year. Most people never check, and honestly, I get it.",
      body: "It hits every year on your renewal month.",
      maxSeconds: 12,
      wps: 2.5,
    };
    const two = await request("hooks/concepts", { count: 2, context, slots: [{}, {}] });
    assert.equal(two.items.length, 1);
    assert.deepEqual(two.slots, [1]);
    assert.match(two.warning, /1 of 2 openings did not fit the clip \(at most 27 words\)/);
    assert.ok(two.items.every((x) => x.text.split(/\s+/).length <= 27));
    const none = await request("hooks/concepts", { count: 1, context, slots: [{}] }, "POST", 422);
    assert.match(none.error, /No opening fit the 12 s clip \(at most 27 words/);
    assert.doesNotMatch(chats.at(-1).messages[0].content, /exact words/);
  }
  db.exec("UPDATE assets SET kind='image' WHERE id='a12345678901'");
  const { avatar } = await request("avatars", {
    name: "Presenter",
    photos: ["a12345678901"],
    note: "Internal only",
    videoPrompt: "Speak softly",
  });
  assert.equal(avatar.videoPrompt, "Speak softly");
  const { id, folder } = await request("hooks/batch", {
    items,
    avatarId: avatar.id,
    body: "Shared line",
    prompt: "Speak {script}",
  });
  const path = "plans/" + id;
  const plan = (await request(path)).plan;
  const [a, b] = plan.data.hooks.cuts.map((c) => c.project);
  assert.equal(db.prepare("SELECT count(*) n FROM projects WHERE folder_id=?").get(folder).n, 2);
  const second = await request("projects/" + b);
  assert.equal(Object.keys(second.plan.waiting).length, 2);
  assert.equal(second.project.spec.scenes[0].texts[0].text, "Two");
  assert.equal((await request(path + "/quote", {})).total, 3);
  await request(path + "/send", { max_usd: 2 }, "POST", 409);
  assert.deepEqual(sent, []);
  await request(path + "/send", { max_usd: 3 });
  assert.deepEqual(sent, [
    "Speak softly\nSmile\nSpeak One",
    "Speak softly\nSmile\nSpeak Two",
    "Speak softly\nSpeak Shared line",
  ]);
  assert.deepEqual(quoted.slice(-3), sent);
  await request("avatars/" + avatar.id, { videoPrompt: "" }, "PATCH");
  const retry = await request(path + "/quote", { segments: [plan.data.segments[1].id] });
  assert.equal(retry.total, 1);
  await request(path + "/send", { max_usd: 1, segments: retry.segments.map((x) => x.id) });
  assert.equal(sent.length, 4);
  assert.equal(sent[3], "Smile\nSpeak Two");
  const data = (await request(path)).plan.data;
  data.segments.forEach((s, i) => {
    s.asset = "a0000000000" + i;
    s.status = "succeeded";
    if (i === 1) {
      s.status = "failed";
      s.review = "Transcript review";
      s.error = "Speech differs from the script.";
    }
    db.prepare(
      "INSERT INTO assets(id,name,key,status,meta,created_at,updated_at) VALUES(?,'test','k','ready',?,1,1)",
    ).run(
      s.asset,
      JSON.stringify({
        w: 480,
        h: 854,
        duration: 5,
        words: (i ? "Different words" : s.text).split(" ").map((w, j) => ({ w, s: j, e: 4.7 + j * 0.1 })),
      }),
    );
  });
  db.prepare("UPDATE plans SET data=? WHERE id=?").run(JSON.stringify(data), id);
  const filled = (await request(path + "/refresh", {})).plan;
  assert.equal(filled.status, "assembling");
  for (const seg of filled.data.segments.slice(1)) {
    assert.equal(seg.status, "succeeded");
    assert.equal(seg.filled, true);
    assert.equal(seg.error, null);
    assert.match(seg.speechWarning, /Speech differs/);
  }
  assert.equal(sent.length, 4);
  assert.deepEqual(
    filled.data.previews.map((p) => p.project),
    [a, b],
  );
  await Promise.all([plansCron(env, {}), plansCron(env, {})]);
  const previews = db.prepare("SELECT * FROM jobs WHERE quality='preview'").all();
  assert.equal(previews.length, 2);
  for (const job of previews) {
    const saved = db.prepare("SELECT * FROM projects WHERE id=?").get(job.project_id);
    assert.equal(saved.rev, job.project_rev);
    assert.equal(job.spec, saved.spec);
    assert.ok(JSON.parse(job.spec).scenes.every((sc) => sc.motionSeed && sc.keys.length));
  }
  assert.notEqual(JSON.parse(previews[0].spec).scenes[1].motionSeed, JSON.parse(previews[1].spec).scenes[1].motionSeed);
  db.exec("UPDATE jobs SET status='done' WHERE quality='preview'");
  await plansCron(env, {});
  assert.equal((await request(path)).plan.status, "done");
  await request(path + "/refresh", {});
  assert.equal(db.prepare("SELECT count(*) n FROM jobs WHERE quality='preview'").get().n, 2);
  const get = async (id) => (await request("projects/" + id)).project;
  const first = await get(a),
    other = await get(b);
  assert.notEqual(first.spec.scenes[0].clip, other.spec.scenes[0].clip);
  assert.equal(first.spec.scenes[1].clip, other.spec.scenes[1].clip);
  first.spec.scenes[1].height = 0.8;
  const edited = (await request("projects/" + a, first, "PUT")).project;
  await request("hooks/copy", { project: a, rev: edited.rev });
  const copied = await get(b);
  assert.deepEqual(copied.spec.scenes[0], other.spec.scenes[0]);
  assert.equal(copied.spec.scenes[1].height, 0.8);
  const next = await request("hooks/batch", { source: a, rev: edited.rev, items, cut: 2.5 });
  assert.equal(next.folder, folder);
  const reuse = (await request("plans/" + next.id)).plan;
  assert.equal(reuse.data.segments.length, 2);
  const tail = (await get(reuse.project_id)).spec.scenes;
  assert.equal(tail[1].trim.start, 2.5);
  assert.equal(tail[1].clip, first.spec.scenes[0].clip);
  assert.equal(tail[2].height, 0.8);
  const draft = (
    await request("plans", {
      name: "Inline",
      avatarId: avatar.id,
      prompt: "Say {script}",
      script: "Intro. Still intro.\n\nMiddle\n\nEnd",
    })
  ).plan;
  const hookDraft = { full: false, items: items.map((c, i) => ({ ...c, selected: i === 1, delivery: "Smile" })) };
  await request("plans/" + draft.id, { hookDraft }, "PATCH");
  draft.data.segments[1].dur = 12;
  const saved = (await request("plans/" + draft.id, { segments: draft.data.segments }, "PATCH")).plan;
  const reopened = (await request("plans/" + draft.id)).plan.data.hookDraft;
  assert.equal(reopened.full, false);
  assert.deepEqual(
    reopened.items.map((c) => [c.text, c.selected, c.delivery]),
    [
      ["One", false, "Smile"],
      ["Two", true, "Smile"],
    ],
  );
  assert.equal(reopened.items[0].scene.dur, saved.data.hookDraft.items[0].scene.dur);
  const fromPlan = { planId: draft.id, planRev: saved.rev, items };
  await request("hooks/batch", { ...fromPlan, planRev: draft.rev }, "POST", 400);
  await request("hooks/batch", { ...fromPlan, items: [items[0], items[0]] }, "POST", 400);
  const batch = await request("hooks/batch", fromPlan);
  const review = (await request("plans/" + batch.id)).plan;
  assert.equal(review.data.avatarId, avatar.id);
  assert.deepEqual(
    review.data.segments.map((s) => s.text),
    ["One", "Two", "Middle", "End"],
  );
  assert.equal(review.data.segments[2].dur, 12);
  assert.equal((await request("plans/" + batch.id + "/quote", {})).total, 4);
  assert.deepEqual(quoted.slice(-4), ["Smile\nSay One", "Smile\nSay Two", "Say Middle", "Say End"]);
  const drafts = await Promise.all(review.data.hooks.cuts.map((c) => get(c.project)));
  assert.deepEqual(drafts[0].spec.scenes.slice(1), drafts[1].spec.scenes.slice(1));
  assert.equal((await request("plans/" + draft.id)).plan.project_id, null);
  const done = (await request(path)).plan;
  const unchanged = await request("hooks/batch", { planId: done.id, planRev: done.rev, items });
  const retained = (await request("plans/" + unchanged.id)).plan;
  assert.equal(retained.status, "assembling");
  assert.equal(retained.data.previews.length, 2);
  const target = retained.data.previews[0].project;
  db.prepare("UPDATE projects SET rev=rev+1 WHERE id=?").run(target);
  await plansCron(env, {});
  assert.match((await request("plans/" + retained.id)).plan.data.previews[0].error, /changed/);
  assert.equal(db.prepare("SELECT count(*) n FROM jobs WHERE project_id=?").get(target).n, 0);
  assert.deepEqual(
    retained.data.segments.map((s) => s.asset),
    [first.spec.scenes[0].clip, other.spec.scenes[0].clip],
  );
  await request("plans/" + unchanged.id + "/quote", {}, "POST", 400);
  const again = await request("hooks/batch", {
    planId: done.id,
    planRev: done.rev,
    items: [items[0], { ...items[1], text: "New opening" }],
  });
  assert.notEqual(again.folder, folder);
  assert.equal(db.prepare("SELECT count(*) n FROM projects WHERE folder_id=?").get(again.folder).n, 2);
  assert.equal(db.prepare("SELECT folder_id FROM projects WHERE id=?").get(a).folder_id, folder);
  const variations = (await request("plans/" + again.id)).plan;
  const [kept, changed] = await Promise.all(variations.data.hooks.cuts.map((c) => get(c.project)));
  assert.equal(kept.spec.scenes[0].clip, first.spec.scenes[0].clip);
  assert.equal(changed.spec.scenes[0].clip, null);
  assert.deepEqual(changed.spec.scenes.slice(1), edited.spec.scenes.slice(1));
  assert.equal((await request("plans/" + again.id + "/quote", {})).total, 1);
  assert.equal(quoted.at(-1), "Smile\nSpeak New opening");
  for (const [i, sc] of edited.spec.scenes.entries()) {
    const meta = { duration: 5, words: [{ w: i ? "Shared" : "Intro", s: 1 }] };
    db.prepare("UPDATE assets SET meta=? WHERE id=?").run(JSON.stringify(meta), sc.clip);
  }
  const replacement = (
    await request("avatars", {
      name: "Replacement",
      photos: ["a12345678901"],
      videoPrompt: "Quiet voice",
    })
  ).avatar;
  const persona = await request("plans/persona", { project: a, avatarId: replacement.id });
  const copy = await get(persona.project.id);
  const input = { planId: persona.plan.id, planRev: persona.plan.rev, rev: copy.rev, items };
  await request("hooks/batch", { ...input, rev: copy.rev + 1 }, "POST", 400);
  const group = await request("hooks/batch", input);
  assert.notEqual(group.folder, folder);
  const reviewCopy = (await request("plans/" + group.id)).plan;
  assert.equal(reviewCopy.data.avatarId, replacement.id);
  assert.deepEqual(
    reviewCopy.data.segments.map((s) => s.text),
    ["One", "Two", "Shared"],
  );
  const copies = await Promise.all(reviewCopy.data.hooks.cuts.map((c) => request("projects/" + c.project)));
  for (const v of copies) {
    const scenes = v.project.spec.scenes;
    assert.equal(scenes[1].height, 0.8);
    assert.deepEqual(
      scenes.map((sc) => v.plan.waiting[sc.id].n),
      [v === copies[0] ? 1 : 2, 3],
    );
    assert.equal(scenes[1].clip, null);
  }
  assert.deepEqual(copies[0].project.spec.scenes[1], copies[1].project.spec.scenes[1]);
  assert.deepEqual((await get(persona.project.id)).spec, copy.spec);
  assert.equal((await request("plans/" + group.id + "/quote", {})).total, 3);
  assert.deepEqual(quoted.slice(-3), [
    "Quiet voice\nSmile\nSpeak One",
    "Quiet voice\nSmile\nSpeak Two",
    "Quiet voice\nSpeak Shared",
  ]);
  assert.equal(sent.length, 4);
  await t.test("delete a single draft clip and only its waiting scenes", async () => {
    const del = (p, i, expected = 200) =>
      request("plans/" + p.id + "/clips/" + p.data.segments[i].id, { rev: p.rev }, "DELETE", expected);
    const plain = (await request("plans", { script: "Intro\n\nMiddle\n\nEnd" })).plan;
    const reduced = (await del(plain, 1)).plan;
    assert.equal(reduced.data.script, "Intro\n\nEnd");
    assert.deepEqual(
      reduced.data.segments.map((s) => s.id),
      [plain.data.segments[0].id, plain.data.segments[2].id],
    );
    await del(plain, 0, 409);
    await del(done, 0, 409);
    const original = await get(a);
    const shortened = (await del(persona.plan, 1)).plan;
    assert.equal(shortened.data.segments.length, 1);
    assert.deepEqual((await get(persona.project.id)).spec.scenes, [copy.spec.scenes[0]]);
    assert.deepEqual(await get(a), original);
    const bodyRemoved = (await del(reviewCopy, 2)).plan;
    for (const v of copies) assert.deepEqual((await get(v.project.id)).spec.scenes, [v.project.spec.scenes[0]]);
    const withoutOpening = (await del(bodyRemoved, 0)).plan;
    assert.equal(withoutOpening.project_id, copies[1].project.id);
    assert.equal(withoutOpening.data.hooks.cuts.length, 1);
    assert.equal((await get(copies[0].project.id)).spec.scenes.length, 0);
    assert.equal((await get(copies[1].project.id)).spec.scenes.length, 1);
    assert.equal((await request("plans/" + group.id + "/quote", {})).total, 1);
    const manual = await get(copies[1].project.id);
    manual.spec.scenes[0].clip = first.spec.scenes[0].clip;
    await request("projects/" + manual.id, manual, "PUT");
    await del(withoutOpening, 0);
    assert.deepEqual((await get(manual.id)).spec, manual.spec);
  });
  await t.test("regenerate one shared scene with new dialogue and preserve the other projects", async () => {
    const source = await get(a);
    const sibling = await get(b);
    const sc = source.spec.scenes[1];
    const target = { project: a, scene: sc.id, clip: sc.clip };
    const defaults = await request("plans/retake", target);
    assert.equal(defaults.text, "Shared line");
    assert.equal(defaults.avatarId, avatar.id);
    const prompt = await request("plans/retake", {
      project: a,
      scene: source.spec.scenes[0].id,
      clip: source.spec.scenes[0].clip,
    });
    assert.equal(prompt.prompt, "Smile\nSpeak {script}");
    const price = () =>
      request("plans/retake/quote", {
        ...target,
        ...defaults,
        text: "Completely new script.",
        dur: 7,
        avatarId: replacement.id,
      });
    const q = await price(),
      otherQuote = await price();
    assert.equal(q.prompt, "Quiet voice\nSpeak Completely new script.");
    const take = "plans/" + q.id;
    await request(take + "/send", { max_usd: 0.5 }, "POST", 409);
    await request(take + "/send", { max_usd: 1 });
    await request("plans/" + otherQuote.id + "/send", { max_usd: 1 }, "POST", 409);
    assert.equal(sent.length, 5);
    assert.equal(sent.at(-1), q.prompt);
    assert.equal((await request("projects/" + a)).retakes[0].status, "generating");
    assert.equal(
      (await request("plans")).plans.some((p) => p.id === q.id),
      false,
    );
    assert.deepEqual((await get(a)).spec, source.spec);
    sc.rot = 7;
    sc.captions = [{ s: 0, e: 1, text: "old text" }];
    source.spec.scenes.reverse();
    const moved = (await request("projects/" + a, source, "PUT")).project;
    const processing = await request(take + "/refresh", {});
    const asset = processing.plan.data.segments[0].asset;
    assert.ok(asset);
    assert.deepEqual((await get(a)).spec, moved.spec);
    db.prepare("UPDATE assets SET status='ready',kind='video',meta=? WHERE id=?").run(
      JSON.stringify({
        duration: 7,
        words: [
          { w: "Completely", s: 1, e: 2 },
          { w: "new", s: 2, e: 3 },
          { w: "script", s: 3, e: 6 },
        ],
      }),
      asset,
    );
    assert.equal((await request(take + "/refresh", {})).plan.status, "done");
    const updated = await get(a);
    assert.equal(updated.rev, moved.rev + 1);
    assert.deepEqual(updated.spec.scenes[0], {
      ...moved.spec.scenes[0],
      clip: asset,
      trim: { start: 0.75, end: 6.4 },
      captions: null,
    });
    assert.deepEqual(updated.spec.scenes[1], moved.spec.scenes[1]);
    assert.deepEqual(await get(b), sibling);
    assert.equal((await request("plans/retake", { ...target, clip: asset })).text, "Completely new script.");
    await request(take + "/refresh", {});
    assert.equal((await get(a)).rev, updated.rev);
    await request("plans/" + otherQuote.id + "/send", { max_usd: 1 }, "POST", 409);
    const second = await request("plans/retake/quote", { ...target, ...defaults, clip: asset, text: "One more" });
    const again = "plans/" + second.id;
    await request(again + "/send", { max_usd: 1 });
    updated.spec.scenes[0].clip = sc.clip;
    const changed = (await request("projects/" + a, updated, "PUT")).project;
    const nextAsset = (await request(again + "/refresh", {})).plan.data.segments[0].asset;
    db.prepare("UPDATE assets SET status='ready',kind='video' WHERE id=?").run(nextAsset);
    await request(again + "/refresh", {});
    assert.deepEqual(await get(a), changed);
  });
  await t.test("Brand matching, custom background, transcript warning and capped repair", async () => {
    const actor = "a12345678901";
    for (const [id, name] of [
      ["a99999999991", "trolley"],
      ["a99999999992", "receipt"],
      ["a99999999993", "custom image"],
    ]) {
      db.prepare(
        "INSERT INTO assets(id,name,key,status,kind,created_at,updated_at) VALUES(?,?,?,'ready','image',1,1)",
      ).run(id, name, id);
    }
    const { brand } = await request("plans/brands", {
      name: "Store",
      images: [
        { id: "a99999999991", description: "cart outside" },
        { id: "a99999999992", description: "receipt total" },
      ],
    });
    assert.equal((await request("plans/brands")).brands[0].id, brand.id);
    await request("plans/brands", { ...brand, rev: 0 }, "POST", 409);
    const asset = { id: "a99999999993" };
    await request("plans/imessage", {}, "POST", 404);
    const { plan } = await request("plans", {
      brandId: brand.id,
      script: "Your receipt\n\nCheck the cart",
      avatar: actor,
    });
    const path = "plans/" + plan.id;
    const segments = plan.data.segments;
    Object.assign(segments[1], { background: asset.id, dur: 7 });
    await request(path, { segments }, "PATCH");
    db.prepare(
      `UPDATE plans SET data=json_set(json_remove(data,'$.segments[1].customBackdrop'),
      '$.segments[1].chat',json_object('contact','Jo')) WHERE id=?`,
    ).run(plan.id);
    const legacy = (await request(path, { name: "Custom background" }, "PATCH")).plan.data.segments[1];
    assert.equal(legacy.background, asset.id);
    assert.equal(legacy.customBackdrop, true);
    assert.ok(!("chat" in legacy));
    const before = sent.length;
    await request(path + "/send", { max_usd: 2, retry: true }, "POST", 409);
    assert.equal(sent.length, before);
    const result = await request(path + "/send", { max_usd: 4, retry: true });
    const scenes = async () => (await get(result.project.id)).spec.scenes;
    assert.deepEqual(
      (await scenes()).map((s) => s.background),
      ["a99999999992", asset.id],
    );
    const poll = async () => (await request(path + "/refresh", {})).plan;
    const [one, two] = (await poll()).data.segments;
    const ready = (s, words) =>
      db
        .prepare("UPDATE assets SET status='ready',kind='video',meta=? WHERE id=?")
        .run(JSON.stringify({ duration: 7, words }), s.asset);
    ready(one, [
      { w: "Your", s: 0, e: 1 },
      { w: "receipt!", s: 1, e: 5 },
      { w: "garbage", s: 5.1, e: 6 },
    ]);
    ready(two, [{ w: "Wrong", s: 1, e: 2 }]);
    const fixed = await poll();
    assert.equal(fixed.status, "generating");
    assert.equal(sent.length, before + 3);
    assert.match(sent.at(-1), /exactly.*Check the cart/);
    assert.equal(fixed.data.segments[1].dur, 4);
    assert.equal((await scenes())[0].trim.end, 5.1);
    assert.equal((await scenes())[1].clip, null);
    const second = (await poll()).data.segments[1];
    ready(second, []);
    const held = await poll();
    assert.equal(held.status, "assembling");
    assert.equal(held.data.segments[1].status, "succeeded");
    assert.equal(held.data.segments[1].error, null);
    assert.match(held.data.segments[1].speechWarning, /No speech/);
    assert.equal((await scenes())[1].clip, second.asset);
    await request(path + "/assemble", {});
    assert.equal((await scenes())[1].clip, second.asset);
    assert.equal(sent.length, before + 3);
  });
  await t.test("Corrected narration fills its own scene and preserves the background", async () => {
    const script = "Narrator: [smiles] Get the receipt";
    const { brand } = await request("plans/brands", {
      name: "Checkout",
      images: [{ id: "a12345678901", description: "checkout" }],
    });
    const { plan } = await request("plans", { script, avatar: "a12345678901", brandId: brand.id });
    const path = "plans/" + plan.id;
    const before = sent.length;
    const { project } = await request(path + "/send", { max_usd: 2, retry: true });
    const poll = async () => (await request(path + "/refresh", {})).plan;
    const prepare = async (text) => {
      const s = (await poll()).data.segments[0];
      db.prepare("UPDATE assets SET status='ready',kind='video',meta=? WHERE id=?").run(
        JSON.stringify({
          w: 480,
          h: 854,
          duration: 5,
          words: text.split(" ").map((w, j) => ({ w, s: j, e: j + 0.9 })),
        }),
        s.asset,
      );
      return s.asset;
    };
    const first = await prepare("Wrong line");
    assert.equal((await poll()).status, "generating");
    assert.doesNotMatch(sent.at(-1), /Narrator|smiles/);
    const replacement = await prepare("Get the receipt extra");
    assert.notEqual(replacement, first);
    const complete = await poll();
    assert.equal(complete.status, "assembling");
    await plansCron(env, {});
    const preview = db.prepare("SELECT * FROM jobs WHERE quality='preview' AND project_id=?").get(project.id);
    assert.equal(preview.status, "queued");
    assert.equal(JSON.parse(preview.spec).scenes[0].trim.end, 3);
    assert.equal(complete.data.script, script);
    assert.equal(complete.data.segments[0].previousAsset, first);
    const [scene] = (await get(project.id)).spec.scenes;
    assert.equal(scene.background, "a12345678901");
    assert.equal(scene.clip, replacement);
    assert.equal(scene.trim.end, 3);
    await poll();
    assert.equal(sent.length, before + 2);
  });
  await t.test("Brand uploads attach during preparation and use cached vision descriptions unless edited", async () => {
    const path = "plans/brands";
    const { brand } = await request(path, {
      name: "Photo test",
      images: [{ id: "a12345678901", description: "Logo" }],
    });
    const ids = ["a88888888881", "a88888888882"];
    for (const [i, id] of ids.entries()) {
      db.prepare(
        "INSERT INTO assets(id,name,key,type,status,created_at,updated_at) VALUES(?,'photo',?,'image/jpeg','queued',1,1)",
      ).run(id, id);
      const add = { asset: id, brandId: brand.id, rev: brand.rev + i };
      const { brand: linked } = await request(path + "/add", add);
      assert.equal(linked.images.at(-1).id, id);
      await request(path + "/add", add, "POST", 409);
      await request(path + "/describe/" + id, {}, "POST", 409);
      db.prepare("UPDATE assets SET status='ready',kind='image',meta=? WHERE id=?").run(
        JSON.stringify({ thumb_key: "der/" + id + "/thumb.jpg" }),
        id,
      );
    }
    const before = chats.length;
    const [a, b] = ids;
    const result = await request(path + "/describe/" + a, {});
    assert.equal(result.description, "Checkout with shopping carts.");
    await describePending(env);
    assert.equal((await request(path + "/describe/" + b, {})).description, result.description);
    assert.equal(chats.length, before + 2);
    const get = async () => (await request(path)).brands.find((x) => x.id === brand.id);
    const saved = await get();
    assert.deepEqual(
      saved.images.map((i) => i.description),
      ["Logo", result.description, result.description],
    );
    saved.images[1].description = "My custom wording";
    await request(path, saved);
    await describePending(env);
    assert.equal((await get()).images[1].description, "My custom wording");
    assert.equal(chats.length, before + 2);
  });
  await t.test("DeepSeek previews brand-aware scripts without changing plans or starting video jobs", async () => {
    const brand = (await request("plans/brands")).brands.find((b) => b.name === "Photo test");
    const count = db.prepare("SELECT count(*) n FROM plans").get().n;
    const generations = sent.length;
    const path = "plans/script";
    await request(path, {}, "POST", 400);
    await request(path, { brief: "test", seconds: 181 }, "POST", 400);
    const draft = await request(path, {
      brief: "Make it punchy",
      source: "Check this receipt",
      brandId: brand.id,
      seconds: 20,
    });
    assert.equal(draft.script, "Look right here.\n\nCheck the receipt.");
    const input = JSON.parse(chats.at(-1).messages[1].content);
    assert.ok(input.brand.availableBackgrounds.includes("My custom wording"));
    assert.equal(input.source, "Check this receipt");
    await request(path, { brief: "broken" }, "POST", 502);
    assert.equal(db.prepare("SELECT count(*) n FROM plans").get().n, count);
    assert.equal(sent.length, generations);
  });
  await t.test("script amounts expand before both VidLab quote and send, even after a raw API edit", async () => {
    const { plan } = await request("plans", {
      script: "Get $150 today.",
      avatar: "a12345678901",
      prompt: "Take 2: {script}",
    });
    assert.equal(plan.data.script, "Get one hundred and fifty dollars today.");
    const path = "plans/" + plan.id;
    await request(path, { segments: [{ ...plan.data.segments[0], text: "Save $150 and 25%." }] }, "PATCH");
    await request(path + "/quote", {});
    const expected = "Take 2: Save one hundred and fifty dollars and twenty five percent.";
    assert.equal(quoted.at(-1), expected);
    await request(path + "/send", { max_usd: 1 });
    assert.equal(sent.at(-1), expected);
  });
  await t.test("a video style sets the layouts from the script to the scenes, hooks and a new persona", async () => {
    const brand = (await request("plans/brands")).brands.find((b) => b.name === "Store");
    const script = "Your receipt\n\nCheck the cart\n\nRead the receipt total\n\nDo it now";
    await request("plans/script", { brief: "Martly", style: "nope" }, "POST", 400);
    await request("plans/script", { brief: "Martly", style: "psa", seconds: 30 });
    assert.match(chats.at(-1).messages[0].content, /STRUCTURE \(PSA\).*Clip 1/);
    const { plan } = await request("plans", { brandId: brand.id, script, avatar: "a12345678901", style: "psa" });
    const looks = (p) => p.data.segments.map((s) => s.layout ?? "green");
    assert.deepEqual(looks(plan), ["full", "full", "card", "full"]);
    const path = "plans/" + plan.id;
    await request(path, { style: "nope" }, "PATCH", 409);
    assert.deepEqual(looks((await request(path, { style: "reveal" }, "PATCH")).plan), [
      "full",
      "green",
      "green",
      "green",
    ]);
    const plain = (await request(path, { style: null }, "PATCH")).plan;
    assert.deepEqual([plain.data.style, ...looks(plain)], [undefined, "green", "green", "green", "green"]);
    const list = (await request(path, { style: "list" }, "PATCH")).plan;
    assert.deepEqual(looks(list), ["full", "photo", "photo", "full"]);
    const segments = list.data.segments.map((s, i) => ({
      id: s.id,
      text: s.text,
      dur: s.dur,
      layout: i === 2 ? "card" : i === 3 ? null : undefined,
    }));
    assert.deepEqual(looks((await request(path, { segments }, "PATCH")).plan), ["full", "photo", "card", "green"]);
    const copy = (await request("plans/persona", { plan: plan.id, avatarId: replacement.id })).plan;
    assert.deepEqual([copy.data.style, ...looks(copy)], ["list", "full", "photo", "card", "green"]);
    const batch = await request("hooks/batch", {
      planId: copy.id,
      planRev: copy.rev,
      items: [{ text: "Wait!", scene: { dur: 4 } }],
    });
    const hooked = (await request("plans/" + batch.id)).plan;
    assert.deepEqual(looks(hooked), ["full", "photo", "card", "green"]);
    const hookScenes = (await get(hooked.data.hooks.cuts[0].project)).spec.scenes;
    assert.deepEqual(
      hookScenes.map((s) => s.layout ?? "green"),
      ["full", "photo", "card", "green"],
    );
    const done = await request(path + "/send", { max_usd: 9 });
    const scenes = (await get(done.project.id)).spec.scenes;
    assert.deepEqual(
      scenes.map((s) => s.layout ?? "green"),
      ["full", "photo", "card", "green"],
    );
    assert.equal(scenes[0].background, null);
    assert.ok(scenes[1].background && scenes[2].background);
    assert.equal(scenes[2].capPos.y, 0.61);
    const remake = await request("plans/persona", { project: done.project.id, avatarId: replacement.id });
    assert.deepEqual(looks(remake.plan), ["full", "photo", "card", "green"]);
    assert.deepEqual(
      (await get(remake.project.id)).spec.scenes.map((s) => s.layout ?? "green"),
      ["full", "photo", "card", "green"],
    );
    await request("hooks/batch", {
      settings: {},
      style: "psa",
      avatar: "a12345678901",
      body: "One thing here\n\nTwo things here\n\nGo now",
      items: [{ text: "Listen!", scene: { dur: 4 } }],
    })
      .then((r) => request("plans/" + r.id))
      .then((r) => assert.deepEqual(looks(r.plan), ["full", "full", "card", "full"]));
  });
  await t.test("Muse Video 2 quotes and sends only the options it takes", async () => {
    const { plan } = await request("plans", {
      script: "Look!",
      avatar: "a12345678901",
      settings: { model: "muse-video-2", resolution: "480p", sound: false },
    });
    const path = "plans/" + plan.id;
    const start = bodies.length;
    await request(path + "/quote", {});
    await request(path + "/send", { max_usd: 1 });
    const calls = bodies.slice(start);
    assert.equal(calls.length, 3);
    for (const { model, input } of calls) {
      assert.equal(model, "muse-video-2");
      assert.equal(input.resolution, "720p");
      assert.equal(input.duration, 4);
      assert.equal(input.image_mode, "reference");
      assert.equal("generate_audio" in input, false);
    }
    const wan = (
      await request("plans", {
        script: "Look!",
        avatar: "a12345678901",
        settings: { model: "wan-4-preview", sound: false },
      })
    ).plan;
    await request("plans/" + wan.id + "/quote", {});
    assert.equal(bodies.at(-1).input.generate_audio, false);
    assert.equal(bodies.at(-1).input.resolution, "480p");
  });
  await t.test("One Wan clip in a Muse plan keeps its model through edits, quotes, send and reload", async () => {
    const { plan } = await request("plans", { script: "Opening\n\nBody", avatar: "a12345678901" });
    const path = "plans/" + plan.id;
    const [a, b] = plan.data.segments;
    const edit = async (model) => (await request(path, { segments: [a, { ...b, model, dur: 38 }] }, "PATCH")).plan;
    await request(path, { segments: [a, { ...b, model: "unknown" }] }, "PATCH", 409);
    assert.equal((await edit("wan-4-preview")).data.segments[1].dur, 38);
    const reset = await edit(null);
    assert.equal(reset.data.segments[1].model, undefined);
    assert.equal(reset.data.segments[1].dur, 30);
    await edit("wan-4-prime");
    const updated = await request(path, { segments: [a, { id: b.id, text: "Edited body" }] }, "PATCH");
    assert.equal(updated.plan.data.settings.model, "muse-video-2");
    assert.equal(updated.plan.data.segments[1].model, "wan-4-prime");
    const copy = await request("plans/persona", { plan: plan.id, avatar: "a12345678901" });
    assert.equal(copy.plan.data.segments[1].model, "wan-4-prime");
    const start = bodies.length;
    const quote = await request(path + "/quote", {});
    assert.deepEqual(
      quote.segments.map((x) => x.model),
      ["muse-video-2", "wan-4-prime"],
    );
    await request(path + "/send", { max_usd: 2 });
    const calls = bodies.slice(start);
    assert.equal(calls.length, 6);
    for (const { model, input } of calls) {
      const wan = input.prompt.includes("Edited body");
      assert.equal(model, wan ? "wan-4-prime" : "muse-video-2");
      assert.equal(input.duration, wan ? 38 : 4);
      assert.equal(input.resolution, "720p");
      assert.equal(input.generate_audio, wan ? true : undefined);
    }
    await request(path, { settings: { model: "wan-4-preview" }, segments: [a, { ...b, model: null }] }, "PATCH");
    const reloaded = (await request(path)).plan.data.segments;
    assert.deepEqual(
      reloaded.map((s) => s.sentSettings.model),
      ["muse-video-2", "wan-4-prime"],
    );
  });
  await t.test("A Muse override in a silent Wan plan alone receives speech review and retry budget", async () => {
    const { plan } = await request("plans", {
      script: "One\n\nTwo",
      avatar: "a12345678901",
      settings: { model: "wan-4-preview", resolution: "1080p", sound: false },
    });
    const path = "plans/" + plan.id;
    const [a, b] = plan.data.segments;
    await request(path, { segments: [a, { ...b, model: "muse-video-2", dur: 2 }] }, "PATCH");
    const q = await request(path + "/quote", {});
    assert.deepEqual(
      q.segments.map((s) => s.sound),
      [false, true],
    );
    assert.deepEqual(
      bodies.slice(-2).map((b) => b.input.resolution),
      ["1080p", "720p"],
    );
    await request(path + "/send", { max_usd: 2, retry: true }, "POST", 409);
    const { plan: sentPlan } = await request(path + "/send", { max_usd: 3, retry: true });
    assert.deepEqual(
      sentPlan.data.segments.map((s) => [s.dur, s.checkSpeech, s.retryCap]),
      [
        [3, false, undefined],
        [4, true, 1],
      ],
    );
  });
  await t.test("camera roll stays with the selected speaker, album and opening", async () => {
    const brand = (await request("plans/brands")).brands.find((b) => b.name === "Photo test");
    const a = "a00000000991",
      b = "a00000000992";
    for (const id of [a, b])
      db.prepare(
        "INSERT INTO assets(id,name,key,status,kind,created_at,updated_at) VALUES(?,?,?,'ready','image',1,1)",
      ).run(id, id, id);
    const album = {
      id: "work",
      title: "At the store",
      role: "Cashier",
      period: "2022",
      context: "I worked the closing shift.",
      brandId: brand.id,
      origin: "recreated",
      photos: [
        { id: a, description: "Mirror selfie" },
        { id: b, description: "Closing shift at register" },
      ],
    };
    const form = new FormData();
    form.set("name", "Test speaker");
    form.set("videoPrompt", "Wave.");
    form.set("backstory", "I was in college.");
    form.set("albums", JSON.stringify([album]));
    form.append("photo", new File(["reference"], "face.jpg", { type: "image/jpeg" }));
    const create = await worker.fetch(
      new Request("https://example.org/api/personas", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: form,
      }),
      env,
      {},
    );
    const result = await create.json();
    assert.equal(create.status, 200, JSON.stringify(result));
    const person = (await request("personas")).personas.find((p) => p.id === result.id);
    assert.deepEqual(person.albums, [album]);
    assert.equal(person.photos.length, 1);
    const source = { personaId: person.id, brandId: brand.id, intro: { albumId: "work", photoId: b, seconds: 1.5 } };
    await request("plans/script", { ...source, brief: "Use a personal intro." });
    const story = JSON.parse(chats.at(-1).messages[1].content).story;
    assert.equal(story.backstory, person.backstory);
    assert.equal(story.album.brand, brand.name);
    assert.deepEqual(story.album.photos, [album.photos[1].description]);
    await request("hooks/concepts", { ...source, count: 1, context: { opening: "Hello" } });
    assert.deepEqual(JSON.parse(chats.at(-1).messages[1].content).story, story);
    await request("plans/script", { ...source, brief: "Wrong brand", brandId: null }, "POST", 400);
    await request(
      "hooks/concepts",
      { ...source, count: 1, intro: { albumId: "work", photoId: "a12345678901" } },
      "POST",
      400,
    );
    const { plan } = await request("plans", { ...source, script: "This was my last shift.\n\nCheck your receipt." });
    const path = "plans/" + plan.id;
    const batch = await request("hooks/batch", { planId: plan.id, planRev: plan.rev, items });
    const hooks = await request("plans/" + batch.id + "/send", { max_usd: 3 });
    for (const cut of hooks.plan.data.hooks.cuts) {
      const [opening, body] = (await get(cut.project)).spec.scenes;
      assert.equal(opening.background, b);
      assert.equal(opening.photoCue.personaId, person.id);
      assert.equal(opening.photoCue.recreated, true);
      assert.equal(opening.photoCue.seconds, 1.5);
      assert.ok(body.background && ![a, b].includes(body.background));
      assert.equal(body.photoCue, undefined);
    }
    await request(path, { intro: { albumId: "work", seconds: 0 } }, "PATCH");
    const regular = await request(path + "/send", { max_usd: 2 });
    const [opening] = (await get(regular.project.id)).spec.scenes;
    assert.equal(opening.background, b);
    assert.equal(opening.photoCue.seconds, 0);
    const stale = await request("plans", { ...source, script: "Outdated album" });
    db.prepare("UPDATE assets SET deleted_at=1 WHERE id=?").run(b);
    const before = sent.length;
    await request("plans/" + stale.plan.id + "/send", { max_usd: 1 }, "POST", 400);
    assert.equal(sent.length, before);
  });
  await t.test("New persona rematches the album and rotates shared body photos across hook previews", async () => {
    const previewBundle = await build({
      entryPoints: ["worker/planPreviews.ts"],
      bundle: true,
      format: "esm",
      write: false,
    });
    const { advancePreviews } = await import(
      "data:text/javascript;base64," + Buffer.from(previewBundle.outputFiles[0].contents).toString("base64")
    );
    const photos = Array.from({ length: 34 }, (_, i) => "a" + String(5000 + i).padStart(11, "0"));
    for (const id of photos)
      db.prepare(
        "INSERT INTO assets(id,name,key,status,kind,created_at,updated_at) VALUES(?,?,?,'ready','image',1,1)",
      ).run(id, id, id);
    const images = photos.slice(5).map((id) => ({ id, description: "Martly register" }));
    const { brand } = await request("plans/brands", { name: "Martly", images });
    for (const [id, title, ids] of [
      [101, "Working at Martly", photos.slice(0, 1)],
      [102, "working at martly", photos.slice(1, 5)],
    ]) {
      const album = {
        id: "work-" + id,
        title,
        brandId: null,
        origin: id === 102 ? "recreated" : "original",
        photos: ids.map((id) => ({ id, description: "Register" })),
      };
      db.prepare("INSERT INTO personas(id,data) VALUES(?,?)").run(
        id,
        JSON.stringify({
          name: "Speaker " + id,
          avatar_ids: [],
          photos: [{ id: 1 }],
          prompts: {},
          albums: [album],
        }),
      );
    }
    const { id } = await request("hooks/batch", {
      brandId: brand.id,
      personaId: 101,
      intro: { albumId: "work-101", photoId: photos[0], seconds: 0 },
      items: ["One", "Two", "Three", "Four"].map((text) => ({ text, scene: { dur: 5 } })),
      body: ["Refund", "Gift", "Cash", "Early", "Bye"].join("\n\n"),
    });
    const finish = async (id: string) => {
      const path = "plans/" + id;
      await request(path + "/send", { max_usd: 10 });
      const { plan } = await request(path + "/refresh", {});
      for (const s of plan.data.segments) {
        const words = [{ s: 0, e: 4.7, w: s.text }];
        db.prepare("UPDATE assets SET status='ready',kind='video',meta=? WHERE id=?").run(
          JSON.stringify({ w: 480, h: 854, duration: 5, words }),
          s.asset,
        );
      }
      await request(path + "/refresh", {});
      for (let i = 0; i < plan.data.hooks.cuts.length; i++) await advancePreviews(env, (await request(path)).plan);
      const { data } = (await request(path)).plan;
      assert.ok(
        data.previews.every((p) => p.job),
        JSON.stringify(data.previews),
      );
      return Promise.all(data.hooks.cuts.map(async (c) => (await get(c.project)).spec.scenes));
    };
    const source = await finish(id);
    assert.ok(source.every((scenes) => scenes[0].background === photos[0]));
    const copy = await request("plans/persona", { plan: id, personaId: 102 });
    assert.deepEqual(copy.plan.data.intro, { albumId: "work-102", photoId: null, seconds: 0 });
    assert.ok((await get(copy.project.id)).spec.scenes.every((s) => !s.background));
    const cuts = await finish(copy.plan.id);
    assert.deepEqual(cuts.map((scenes) => scenes[0].background).sort(), photos.slice(1, 5));
    assert.ok(cuts.every(([s]) => s.photoCue.personaId === 102 && s.photoCue.seconds === 0 && s.photoCue.recreated));
    assert.equal(new Set(cuts.flatMap((scenes) => scenes.slice(1).map((s) => s.background))).size, 20);
    assert.deepEqual(
      cuts[0].slice(1).map((s) => s.clip),
      cuts[3].slice(1).map((s) => s.clip),
    );
    assert.equal((await get((await request("plans/" + id)).plan.project_id)).spec.scenes[0].background, photos[0]);
  });
  await t.test("New persona from a plan copies that plan, with or without a project", async () => {
    const made = (
      await request("plans", {
        script: "First part here\n\nSecond part here",
        avatar: "a12345678901",
        prompt: "Say: {script}",
      })
    ).plan;
    await request("plans/" + made.id + "/send", { max_usd: 5 });
    const before = sent.length;
    const src = (await request("plans/" + made.id)).plan;
    assert.ok(src.project_id);
    const fromDone = await request("plans/persona", { plan: made.id, avatarId: replacement.id });
    assert.ok(fromDone.project);
    assert.equal(fromDone.plan.data.from, src.project_id);
    assert.equal(fromDone.plan.data.avatarId, replacement.id);
    assert.equal(fromDone.plan.data.prompt, src.data.prompt);
    assert.ok(fromDone.plan.data.segments.every((s) => s.status === "draft"));
    assert.equal((await get(fromDone.project.id)).spec.scenes.length, (await get(src.project_id)).spec.scenes.length);
    const draft = (
      await request("plans", { script: "Alpha\n\nBeta", avatar: "a12345678901", prompt: "Take: {script}" })
    ).plan;
    const plain = await request("plans/persona", { plan: draft.id, personaId: 0, avatarId: replacement.id });
    assert.equal(plain.project, null);
    assert.equal(plain.plan.project_id, null);
    assert.equal(plain.plan.data.avatarId, replacement.id);
    assert.equal(plain.plan.data.avatar, null);
    assert.equal(plain.plan.data.prompt, "Take: {script}");
    assert.deepEqual(
      plain.plan.data.segments.map((s) => [s.text, s.dur]),
      draft.data.segments.map((s) => [s.text, s.dur]),
    );
    assert.ok(plain.plan.data.segments.every((s, i) => s.id !== draft.data.segments[i].id));
    const wan = (
      await request("plans", { script: "Alpha", avatar: "a12345678901", settings: { model: "wan-4-preview" } })
    ).plan;
    const age = (id, wanToo) =>
      db
        .prepare(
          "UPDATE plans SET created_at=1" +
            (wanToo ? ",data=json_set(data,'$.settings.model','wan-4-preview','$.settings.resolution','480p')" : "") +
            " WHERE id=?",
        )
        .run(id);
    const model = (r) => [r.plan.data.settings.model, r.plan.data.settings.resolution];
    assert.deepEqual(model(await request("plans/persona", { plan: wan.id, avatarId: replacement.id })), [
      "wan-4-preview",
      "480p",
    ]);
    const undo = [made.id, again.id].map((id) => [
      id,
      db.prepare("SELECT data,created_at FROM plans WHERE id=?").get(id),
    ]);
    for (const id of [wan.id, made.id, again.id]) {
      age(id, true);
      const copy = await request("plans/persona", { plan: id, avatarId: replacement.id });
      assert.deepEqual(model(copy), ["muse-video-2", "720p"]);
      assert.ok(copy.plan.data.segments.every((s) => s.dur >= 4));
      assert.equal(model(await request("plans/" + id))[0], "wan-4-preview");
    }
    const batch = await request("hooks/batch", {
      planId: wan.id,
      planRev: (await request("plans/" + wan.id)).plan.rev,
      items: [{ text: "Wait!", scene: { dur: 3 } }],
    });
    assert.deepEqual(model(await request("plans/" + batch.id)), ["muse-video-2", "720p"]);
    for (const [id, row] of undo)
      db.prepare("UPDATE plans SET data=?,created_at=? WHERE id=?").run(row.data, row.created_at, id);
    const hookSrc = (await request("plans/" + again.id)).plan;
    const plansBefore = (await request("plans")).plans.length;
    const hookCopy = await request("plans/persona", { plan: again.id, avatarId: replacement.id });
    assert.ok(hookCopy.plan.data.hooks);
    assert.notEqual(hookCopy.plan.id, again.id);
    assert.equal(hookCopy.plan.data.avatarId, replacement.id);
    assert.equal(hookCopy.plan.data.hooks.cuts.length, hookSrc.data.hooks.cuts.length);
    assert.deepEqual(
      hookCopy.plan.data.hooks.cuts.map((c) => c.name),
      hookSrc.data.hooks.cuts.map((c) => c.name),
    );
    const openText = (p) => p.data.hooks.cuts.map((c) => p.data.segments.find((s) => s.id === c.id).text);
    assert.deepEqual(openText(hookCopy.plan), openText(hookSrc));
    assert.ok(hookCopy.plan.data.segments.every((s) => s.status === "draft" && !s.asset));
    assert.equal((await request("plans")).plans.length, plansBefore + 1);
    for (const c of hookCopy.plan.data.hooks.cuts) {
      const v = await request("projects/" + c.project);
      assert.ok(v.project.spec.scenes.every((sc) => !v.plan.waiting[sc.id] || sc.clip === null));
      assert.ok(Object.keys(v.plan.waiting).length >= 1);
      assert.deepEqual(
        v.project.spec.scenes.map((sc) => sc.clip),
        v.project.spec.scenes.map(() => null),
      );
    }
    assert.ok((await request("plans/" + hookCopy.plan.id + "/quote", {})).total > 0);
    await request("plans/persona", { plan: draft.id }, "POST", 400);
    assert.equal(sent.length, before);
  });
});
test("hook checks: endings, shared phrases, body reveals, referents, invented facts, clip cap, cue punctuation", () => {
  assert.equal(tidy("Stop filling up at Martly on Sundays,."), "Stop filling up at Martly on Sundays.");
  assert.equal(tidy("Wait , what ?"), "Wait, what?");
  assert.equal(
    hookTarget(
      "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty",
      7,
      2.5,
    )?.limit,
    15,
  );
  const opening =
    "I worked at Martly for six years, and nobody at the desk explains the executive membership. It's not the two percent back. It's what happens when you stack it with the citi card. Let me show you.";
  const body = "First, the reward cap resets every year in your renewal month.";
  const [a, b, c] = hookIssues(
    [
      "If you renew this year, wait. The desk never mentions the stacking trick that changes everything. Let me show you.",
      "Here is a warning about renewals. Six years on the floor taught me the cap matters. The reward cap resets every year, so watch.",
      "Before you pay for executive, think about the card in your wallet and what it really earns you every single month.",
    ],
    { opening, body, most: 40 },
  );
  assert.ok(a.some((x) => x.includes("copies the original sentence")));
  assert.ok(b.some((x) => x.includes("repeats what the body says")));
  assert.ok(
    hookIssues(["Your membership has a deadline. The reset hits every year on your renewal month."], {
      opening,
      body,
    })[0].some((x) => x.includes("gives away what the body says")),
  );
  assert.deepEqual(c, []);
  assert.ok(
    hookIssues(["Same ending here. Watch this one now.", "Other start. Watch this one now."], {
      opening: "A b c d. E f g h.",
      most: 40,
    })[1].some((x) => x.includes("same sentence as item 1")),
  );
  const tiny = hookIssues(["Nobody talks about these.", "Why are Martly hot dogs still this cheap?"], {
    opening: "Martly hot dogs.",
    body: "They still cost a dollar fifty.",
  });
  assert.ok(tiny[0].some((x) => x.includes('never names "Martly hot dogs"')));
  assert.deepEqual(tiny[1], []);
  assert.ok(
    hookIssues(["Never doubt Martly's hot dog."], {
      opening: "Martly hot dogs.",
      body: "They still cost a dollar fifty.",
    })[0].some((x) => x.includes('never names "Martly hot dogs"')),
  );
  const made = hookIssues(["I tested this for 3 weeks.", "You need to see this deal."], {
    opening: "Martly gas is a trap on Sundays.",
    body: "Lines are long.",
  });
  assert.ok(made[0].some((x) => x.includes("adds a number")));
  assert.ok(made[0].some((x) => x.includes("invents a personal experience")));
  assert.deepEqual(made[1], []);
  assert.ok(
    hookIssues(["Most Martly members I know assume returns work the old way."], {
      opening: "Martly changed its return policy.",
      body: "Exception one.",
    })[0].some((x) => x.includes("first-person speaker")),
  );
  assert.ok(
    hookIssues(["The card helps. I'm not talking about the cash back, it's something else."], {
      opening,
      body,
    })[0].some((x) => x.includes("it's not X, it's Y")),
  );
  assert.ok(
    hookIssues(["The ninety day rule has three exceptions, starting with open-box."], {
      opening: "Martly changed its return policy. The ninety day window has three exceptions.",
      body: "Exception one is open-box items.",
    })[0].some((x) => x.includes("gives away what the body says")),
  );
  assert.ok(
    hookIssues(["I counted three exceptions to that window."], {
      opening: "Martly changed its return policy. The window has three exceptions.",
      body: "Exception one.",
    })[0].some((x) => x.includes("invents a personal experience")),
  );
  assert.deepEqual(
    hookIssues(["Let me show you the three exceptions in that window."], {
      opening: "Martly changed its return policy. The window has three exceptions. Let me show you.",
      body: "Exception one.",
    })[0],
    [],
  );
  assert.ok(
    hookIssues(["Probably never, and honestly, neither have I."], {
      opening: "Martly changed its return policy.",
      body: "Exception one.",
    })[0].some((x) => x.includes("invents a personal experience")),
  );
  assert.equal(
    bodyReferent("I spent years at Martly. Most people never check, and honestly, I get it.", "It hits every year."),
    null,
  );
  assert.equal(bodyReferent("Martly hot dogs.", "It costs a dollar fifty."), null);
  assert.deepEqual(bodyReferent("Martly hot dogs.", "They still cost a dollar fifty."), {
    pronoun: "They",
    words: ["Martly", "hot", "dogs"],
  });
  assert.deepEqual(bodyReferent("Nobody reads this. The executive membership.", "It pays back two percent."), {
    pronoun: "It",
    words: ["executive", "membership"],
  });
  assert.equal(
    keepCues("{sighs} I have a list. {laughs} One more {laughs} thing.", "Wait. {laughs} Send this."),
    "I have a list. {laughs} One more thing.",
  );
  assert.equal(keepCues("Stop {smirks} now.", "Stop now."), "Stop now.");
  const ivy =
    "Three things I learned the hard way before Gala let me go. One: never trust the testers. Two: I can't say the third thing on camera. {laughs} Send this to your Gala bestie — I'm about to air it out.";
  const [l1, l2] = hookIssues(
    [
      "Before Gala showed me the door, there were three things I wish I'd known. The first is about those tester bottles. And the third one I still can't say out loud.",
      "Send this to your Gala bestie right now. Gala has a tester rule nobody explains.",
    ],
    { opening: ivy, body: "Tester bottles only get swapped when they're empty.", most: 42 },
  );
  assert.deepEqual(l1, []);
  assert.ok(l2.some((x) => x.includes("reuses the original")));
  const ivyBody =
    "Tester bottles only get swapped when they're empty. That's all I'll say. Bought something and it dropped two weeks later? Ask for the difference. Old memberships came with free makeovers. I used mine to test before buying.";
  const spoil = hookIssues(
    [
      "I bought something at Gala and the price dropped later. I was so mad. But then I remembered a trick that gets you the difference back.",
      "Did you ever use your Gala membership for free makeovers? Because I did, and it changed how I shop.",
      "You've walked past Gala tester shelves without ever questioning them. I have a bit of behind-the-counter tea that'll change how you shop.",
    ],
    { opening: ivy, body: ivyBody, most: 42 },
  );
  assert.ok(spoil[0].some((x) => x.includes("gives away what the body says")));
  assert.ok(spoil[1].some((x) => x.includes("gives away what the body says")));
  assert.deepEqual(spoil[2], []);
  assert.deepEqual(hookTarget("w ".repeat(47), 12, 2.5), { words: 47, sentences: 1, least: 18, most: 24, limit: 27 });
  assert.ok(
    hookIssues(["one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen"], {
      opening: "x y z",
      most: 15,
    })[0][0].includes("more than the clip can hold"),
  );
});
test("keepCues drops (sighs) and [laughs] written outside braces", () => {
  assert.equal(
    keepCues("I never checked. (sighs) Paying full price hurts. [laughs] Really.", "No cues here."),
    "I never checked. Paying full price hurts. Really.",
  );
  assert.equal(keepCues("Wait {laughs} what (Martly) is", "Hi {laughs} there"), "Wait {laughs} what (Martly) is");
});
