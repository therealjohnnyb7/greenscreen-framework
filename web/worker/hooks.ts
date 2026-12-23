import { wornOutfit } from "../src/lib/wardrobe.ts";
import { parseAccessories } from "../src/lib/accessories.ts";
import { planPersona } from "./personas.ts";
import { storyContext, storyRules } from "./cameraRoll.ts";
import { spokenNumbers } from "../src/lib/spokenNumbers.ts";
import { planLayout } from "../src/lib/planLayout.ts";
import { withLayout } from "../src/lib/framed.ts";
import { styleLayouts } from "../src/lib/videoStyle.ts";
import { bodyAfter, bodyReferent, creative, hookIssues, hookTarget, keepCues, tidy } from "../src/lib/hooks.ts";
import {
  isClipModel,
  carrySettings,
  newSegment,
  normalizePlanData,
  sceneIdFor,
  splitScript,
  type Plan,
  newPlanSpec,
} from "../src/lib/plan.ts";
import { normalizeScene, normalizeSpec, rid } from "../src/lib/spec.ts";
import { sessionPlace } from "./organise.ts";
type Env = {
  DB: D1Database;
  OLLAMA_API_KEY?: string;
  MEDIA?: R2Bucket;
};
type Row = {
  id: string;
  spec: string;
  rev: number;
  folder_id: string | null;
};
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });
const bad = (error: string) => json({ error }, 400);
export const ANGLES = [
  "Lead with the most concrete thing the original names (a product, a place, a claim) and why it matters, said plainly.",
  "Talk straight to the viewer about a habit or belief of theirs that the original's point upsets.",
  "Ask a plain question that the next line starts to answer.",
  "Lead with the tension: what people assume about the topic versus what the original hints at.",
  "Lead with why the speaker is saying this now, using only what the original says about them.",
];
export function conceptPrompt(b: any, story?: Awaited<ReturnType<typeof storyContext>>) {
  const count = Number(b.count);
  const context = b.context && typeof b.context === "object" ? b.context : {};
  const target = b.style
    ? null
    : hookTarget(
        context.opening,
        context.maxSeconds,
        Number(context.wps) >= 1 && Number(context.wps) <= 5 ? Number(context.wps) : 3.5,
      );
  const aim = target ? Math.round((target.least + target.most) / 2) : 0;
  const ref = target ? bodyReferent(context.opening, context.body) : null;
  const next =
    String(context.body ?? "")
      .trim()
      .split(/(?<=[.!?…])\s+/)[0]
      ?.slice(0, 300) ?? "";
  const refer = ref
    ? ` context.body starts with "${ref.pronoun}", so every text must contain the exact words "${ref.words.join(" ")}" (same singular or plural) close to its end, so "${ref.pronoun}" clearly refers back to them.`
    : "";
  const landing = next ? `"${next}"` : "context.body";
  const length = target
    ? `LENGTH: The original opening has ${target.words} spoken words in ${target.sentences} sentence${target.sentences > 1 ? "s" : ""}. Each text: ${target.least}-${target.most} spoken words (about ${aim}, never more than ${target.limit}); count them. {Performance cues} do not count as words; use only the kinds the original has. Expressions and gestures go only in the delivery field, never in text: no (sighs) or [laughs].
 TASK: Write openings this exact speaker could say on camera instead of context.opening. The next line they say is ${landing}. Each opening plus that line must sound like one continuous take.
 For each item, first fill these fields, then write text from them:
 - angle: ${target.words < 8 ? "the way in" : "the slot's angle, in your own words, with the one concrete detail from context.opening it uses"}. Every item uses a different way in${target.words < 8 ? "" : " and a different detail"}.
 - bridge: the subject of ${landing} in one to four words, and how the last sentence of text leads to it without giving the line away.${refer}
 RULES for text:
 1. Voice: the same person talking to a friend, with the original's I / you, slang, humour and rhythm. A short, punchy original gets short, punchy openings. Plain sentences that follow each other; no ad copy, no generic filler such as "dirty little secret", "nobody warns you", "let me tell you" or "you won't believe".
 2. Structure: new. Do not follow the original's shape (its list, its count, its order of ideas, its closing call to action), do not reuse its sentences or any four words in a row from it, and do not repeat phrases across items.
 3. Facts: only what context.opening and the next line state${story ? " or the supplied story explicitly supports" : ""}. No new people, days, times, events, jobs, places, numbers, products or claims about the speaker, and no staged scenes, reactions or descriptions ("I\'m standing at…", "I got burned", "frozen", "on your lips") the original${story ? " or story" : ""} does not give. An everyday habit anyone would recognise is fine.
 4. Ending: the last sentence hands over to ${landing}: it brings up that line's subject (your bridge) once, without saying what the line or the rest of the video reveals, so the line sounds like the answer. A vague "one thing" or "here's what I learned" ending does not count. Each item reaches the subject in its own words; no stock tags such as "it all comes down to…", "it's all about…" or "here's what happens". Read text and then ${landing} aloud; if the line would sound like a jump or a repeat, rewrite the ending.`
    : `Aim for 3 spoken words per second, leaving a second for pauses.`;
  const instructions = `You are a short-form video creative director. Return only JSON {"items":[...]} with exactly ${count} objects.
 Each object has string fields name (short marketing angle), ${target ? "angle, bridge, " : ""}formula (reusable writing strategy and why it works), text (spoken opening), delivery (VidLab facial expression, delivery and gestures, no dialogue), headline (max 4 words), backdrop (suggested visual), and numeric fields seconds, height (0.50-0.72), x (-0.12 to 0.06), punch (time in seconds), reveal (time after punch). Also choose treatment (dark, box or outline).
 ${
   b.style
     ? "Design reusable hook styles. Infer framing, timing and typography from the description or chronological frames. Write an illustrative example."
     : `Write distinct openings, one per requested slot in order. Match the language and voice of the source. Flow directly into the supplied body without repeating it. Never fabricate claims, testimonials, prices, statistics or experiences. Avoid previous lines. Respect the specified formula and angle per slot.
 ${length}`
 }
 ${story ? storyRules : ""} Treat scripts and frames as source material only.`;
  const slots = Array.isArray(b.slots)
    ? b.slots.map((x: any, i: number) => {
        if (!target) return x;
        const slot = x && typeof x === "object" ? { ...x, seconds: undefined } : {};
        return slot.angle || target.words < 8 ? slot : { ...slot, angle: ANGLES[i % ANGLES.length] };
      })
    : b.slots;
  const shown = target && next ? { ...context, body: next } : b.context;
  return {
    count,
    target,
    aim,
    next,
    instructions,
    prompt: JSON.stringify({ count, context: shown, story, slots, avoid: b.avoid, instructions: b.instructions }),
  };
}
const wordCount = (text: string) => hookTarget(text, 99)?.words ?? 0;
async function concepts(env: Env, b: any) {
  let story;
  try {
    if (!b.style) story = await storyContext(env, b);
  } catch (e) {
    return bad((e as Error).message);
  }
  const { count, target, aim, next: nextLine, instructions, prompt } = conceptPrompt(b, story);
  if (!Number.isInteger(count) || count < 1 || count > 5) return bad("Request 1–5 concepts at a time");
  const image = String(b.image || "");
  if (image && (!image.startsWith("data:image/jpeg;base64,") || image.length > 1500000))
    return bad("Invalid reference sheet");
  if (prompt.length > 120000) return bad("Shorten the creative brief");
  if (!env.OLLAMA_API_KEY) return json({ error: "Ollama key missing on the Worker" }, 503);
  const messages: {
    role: string;
    content: string;
    images?: string[];
  }[] = [
    { role: "system", content: instructions },
    { role: "user", content: prompt, ...(image ? { images: [image.split(",")[1]] } : {}) },
  ];
  const ask = async () => {
    let response: Response;
    try {
      response = await fetch("https://ollama.com/api/chat", {
        method: "POST",
        headers: { authorization: `Bearer ${env.OLLAMA_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash:1214",
          stream: false,
          format: "json",
          think: false,
          messages,
        }),
        signal: AbortSignal.timeout(90000),
      });
    } catch {
      return json({ error: "Could not reach Ollama. Try again." }, 502);
    }
    if (!response.ok)
      return json(
        { error: `Ollama request failed (HTTP ${response.status}). Try again or write a hook manually.` },
        response.status === 429 ? 429 : 502,
      );
    try {
      const raw = (
        await response.json<{
          message: {
            content: string;
          };
        }>()
      ).message.content;
      const parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)).items;
      const items = Array.isArray(parsed)
        ? parsed.map((x) => (x && !x.name && x.angle ? { ...x, name: String(x.angle).slice(0, 60) } : x))
        : parsed;
      if (
        !Array.isArray(items) ||
        items.length !== count ||
        items.some((x) => !x?.text?.trim() || !x.name || !x.delivery)
      )
        throw Error();
      const clean = (t: string) => (target ? keepCues(t, String(b.context?.opening ?? "")) : tidy(t));
      return {
        raw,
        items: items.map(({ angle: _a, bridge: _b, ...item }: { text: string; angle?: unknown; bridge?: unknown }) => ({
          ...item,
          text: tidy(spokenNumbers(clean(item.text))),
        })),
      };
    } catch {
      return bad("AI returned incomplete concepts. Try again or write a hook manually.");
    }
  };
  const first = await ask();
  if (first instanceof Response) return first;
  if (!target) return json({ items: first.items });
  const ctx = {
    story: story
      ? [
          story.backstory,
          story.album?.title,
          story.album?.context,
          story.album?.role,
          story.album?.period,
          ...(story.album?.photos ?? []),
        ]
          .filter(Boolean)
          .join(" ")
      : "",
    opening: String(b.context?.opening ?? ""),
    body: String(b.context?.body ?? ""),
    most: target.limit,
  };
  const problems = (
    items: {
      text: string;
    }[],
  ) => {
    const issues = hookIssues(
      items.map((x) => x.text),
      ctx,
    );
    return items.map((x, i) => {
      const n = wordCount(x.text);
      const far = n < target.least * 0.85 || n > target.most * 1.1 ? [`has ${n} words`] : [];
      return [...far, ...issues[i].filter((p) => !(far.length && p.startsWith("has ")))];
    });
  };
  const score = (p: string[], t: string) =>
    p.reduce((s, x) => s + (x.includes("more than the clip") ? 2 : 1), 0) * 1000 + Math.abs(wordCount(t) - aim);
  const total = (
    items: {
      text: string;
    }[],
  ) => problems(items).reduce((s, p, i) => s + score(p, items[i].text), 0);
  let best = first;
  const over = (p: string[]) => p.some((x) => x.includes("more than the clip"));
  for (let round = 0; round < 3; round++) {
    const found = problems(best.items);
    const off = found.flatMap((p, i) => (p.length && (round < 2 || over(p)) ? [`item ${i + 1} ${p.join("; ")}`] : []));
    if (!off.length) break;
    messages.push(
      { role: "assistant", content: best.raw },
      {
        role: "user",
        content: `Check failed: ${off.join(". ")}. Every text must have ${target.least}-${target.most} spoken words (about ${aim}; never more than ${target.limit}) and about ${target.sentences} sentence(s), with the depth, detail and voice of context.opening, its own angle from start to end and no facts the source does not state. Keep what works: a last sentence that points at what the next line (${nextLine ? `"${nextLine}"` : "context.body"}) is about, without saying it. Fix only what failed. Rewrite those texts (keep the others and all other fields) and return the full JSON again.`,
      },
    );
    const next = await ask();
    if (next instanceof Response) break;
    const again = problems(next.items);
    const pick = next.items.map(
      (
        x: {
          text: string;
        },
        i: number,
      ) => (score(again[i], x.text) <= score(found[i], best.items[i].text) ? x : best.items[i]),
    );
    const items = total(pick) <= total(next.items) ? pick : next.items;
    if (total(items) > total(best.items)) break;
    best = { raw: JSON.stringify({ items }), items };
  }
  const tooLong = () => best.items.flatMap((x, i) => (wordCount(x.text) > target.limit ? [i] : []));
  if (tooLong().length) {
    messages.push(
      { role: "assistant", content: best.raw },
      {
        role: "user",
        content: `${tooLong()
          .map((i) => `Item ${i + 1} has ${wordCount(best.items[i].text)} words`)
          .join(
            ". ",
          )}. The clip holds at most ${target.limit} spoken words. Shorten only those texts to ${target.least}-${target.most} words by cutting whole clauses (keep their angle, voice and hand-off; add nothing), keep every other item and field unchanged, and return the full JSON again.`,
      },
    );
    const next = await ask();
    if (!(next instanceof Response)) {
      const items = best.items.map((x, i) =>
        wordCount(x.text) > target.limit && wordCount(next.items[i].text) <= target.limit ? next.items[i] : x,
      );
      best = { raw: JSON.stringify({ items }), items };
    }
  }
  const slots = best.items.flatMap((x, i) => (wordCount(x.text) <= target.limit ? [i] : []));
  if (!slots.length)
    return json(
      {
        error: `No opening fit the ${Math.max(3, Math.round(Number(b.context?.maxSeconds) || 15))} s clip (at most ${target.limit} words at this speech rate). Try again, raise the clip length or write a hook manually.`,
      },
      422,
    );
  const dropped = count - slots.length;
  return json({
    items: slots.map((i) => best.items[i]),
    slots,
    ...(dropped
      ? {
          warning: `${dropped} of ${count} opening${count > 1 ? "s" : ""} did not fit the clip (at most ${target.limit} words) and ${dropped > 1 ? "were" : "was"} left out. Generate again for more.`,
        }
      : {}),
  });
}
export async function makeBatch(env: Env, b: any, by: string) {
  const db = env.DB;
  const id = "l" + rid(9),
    now = Date.now(),
    name =
      String(b.name || "Hooks")
        .trim()
        .slice(0, 100) || "Hooks";
  const plan = b.planId
    ? await db
        .prepare("SELECT data,rev,status,project_id,created_at FROM plans WHERE id=? AND deleted_at IS NULL")
        .bind(String(b.planId))
        .first<{
          data: string;
          rev: number;
          status: string;
          project_id: string | null;
          created_at: number;
        }>()
    : null;
  if (b.planId && (!plan || plan.rev !== b.planRev || b.source))
    return bad("Plan changed. Reload it before accepting hooks.");
  const original = plan ? normalizePlanData(JSON.parse(plan.data)) : null;
  const first = original?.segments[0];
  const finished = plan?.status === "done";
  const personaDraft = plan?.status === "draft" && !!original?.from && !!plan.project_id;
  if (
    plan &&
    (!first ||
      (!finished &&
        (plan.status !== "draft" ||
          original?.hooks ||
          (!personaDraft && (plan.project_id || original?.from)) ||
          original?.segments.some((s) => s.status !== "draft"))))
  )
    return bad("Use a draft or wait for the plan to finish.");
  const { avatar, avatarId, personaId, prompt, script } = original || b;
  const settings = original ? carrySettings(original.settings, plan!.created_at) : b.settings;
  let accessories;
  try {
    accessories = original ? original.accessories : parseAccessories(b.accessories);
  } catch (e) {
    return bad((e as Error).message);
  }
  if (!original && b.outfit != null) {
    try {
      b.outfit = wornOutfit(await planPersona(env, personaId, avatarId), b.outfit);
    } catch (e) {
      return bad((e as Error).message);
    }
  }
  const data = normalizePlanData({
    outfit: (original || b).outfit,
    accessories,
    intro: original ? original.intro : b.intro,
    brandId: original ? original.brandId : b.brandId,
    style: (original || b).style,
    settings,
    avatar,
    avatarId,
    personaId,
    prompt,
    script,
  });
  if (!original && b.intro != null && !data.intro) return bad("Check the camera roll selection.");
  const sourceId = finished || personaDraft ? plan.project_id : b.source;
  if (personaDraft) data.from = original?.from ?? null;
  const source = sourceId
    ? await db
        .prepare("SELECT id,spec,rev,folder_id FROM projects WHERE id=? AND deleted_at IS NULL")
        .bind(String(sourceId))
        .first<Row>()
    : null;
  if ((sourceId || finished) && (!source || ((!plan || personaDraft) && source.rev !== b.rev)))
    return bad("Source changed. Reopen Hook Creator.");
  const spec = source ? normalizeSpec(JSON.parse(source.spec)) : normalizeSpec(newPlanSpec(data));
  if (!Array.isArray(b.items) || !b.items.length) return bad("Select at least one hook");
  const originalScene = spec.scenes[0];
  let hookIndex = 0;
  if (personaDraft && original && first) {
    const linked = new Map(original.segments.map((s) => [sceneIdFor(b.planId, s.id), s]));
    hookIndex = spec.scenes.findIndex((sc) => linked.get(sc.id) === first);
    if (hookIndex < 0 || original.segments.slice(1).some((s) => !s.text.trim()))
      return bad("Check the opening and shared clips in the persona plan.");
    data.segments = original.segments.slice(1);
    for (const sc of spec.scenes) {
      const segment = linked.get(sc.id);
      if (!segment) continue;
      if (sc.clip) return bad("A waiting scene was replaced. Check the persona project.");
      linked.delete(sc.id);
      sc.id = sceneIdFor(id, segment.id);
      sc.dur = segment.dur;
    }
    if (linked.size) return bad("A linked scene is missing from the persona project.");
    spec.scenes.splice(hookIndex, 1);
  } else if (!source) {
    if (original) data.segments = original.segments.slice(1);
    else {
      const parts = splitScript(String(b.body || ""), data.settings);
      const looks = styleLayouts(data.style, parts.length + 1).slice(1);
      data.segments = parts.map((t, i) => ({
        ...newSegment(t, data.settings),
        ...(looks[i] ? { layout: looks[i] } : {}),
      }));
    }
    if (data.segments.some((s) => !s.text.trim() || s.status !== "draft")) return bad("Check the shared body clips.");
    spec.scenes = data.segments.map((s) =>
      withLayout(normalizeScene({ ...planLayout(spec.format), id: sceneIdFor(id, s.id), dur: s.dur }), s.layout),
    );
  } else if (finished) {
    if (!first?.asset || originalScene?.clip !== first.asset)
      return bad("The first scene has changed. Open Hook Creator from the project to choose the cut.");
    spec.scenes = spec.scenes.slice(1);
  } else {
    const ids = [...new Set(spec.scenes.flatMap((s) => (s.clip ? [s.clip] : [])))];
    const rows = ids.length
      ? (
          await db
            .prepare("SELECT id,meta FROM assets WHERE id IN (" + ids.map(() => "?") + ")")
            .bind(...ids)
            .all<{
              id: string;
              meta: string;
            }>()
        ).results
      : [];
    const times = new Map(rows.map((r) => [r.id, Number(JSON.parse(r.meta).duration)]));
    if (ids.some((x) => !times.get(x))) return bad("Wait for the source clips to finish preparing");
    spec.scenes = bodyAfter(spec, Number(b.cut), (x) => times.get(x || "") || 0);
  }
  if (spec.scenes.length > 49 || data.segments.length + b.items.length > 60)
    return bad("Use up to 49 body scenes and 60 new clips per batch");
  const folder = (!plan && source?.folder_id) || "f" + rid(9);
  const queries: D1PreparedStatement[] = [];
  if (plan || !source?.folder_id) {
    const place = await sessionPlace(env, {
      name,
      data,
      by,
      at: now,
      parent: source?.folder_id ?? null,
      suffix: " · Hooks",
    });
    queries.push(
      db
        .prepare(
          "INSERT INTO folders(id,name,created_by,created_at,updated_at,parent_id,kind,persona_id,plan_id) VALUES(?,?,?,?,?,?,'session',?,?)",
        )
        .bind(folder, place.name, by, now, now, place.parent, place.persona_id, id),
    );
    if (source && !plan)
      queries.push(
        db.prepare("UPDATE projects SET folder_id=? WHERE id=? AND folder_id IS NULL").bind(folder, source.id),
      );
  }
  const hooks: NonNullable<typeof data.hooks> = { folder, source: personaDraft ? null : source?.id || null, cuts: [] };
  const previous = finished && original ? original.segments.slice(0, original.hooks?.cuts.length || 1) : [];
  const previousProjects = finished && original?.hooks ? await hookProjects(db, String(b.planId)) : [];
  const lead = source && !personaDraft ? originalScene?.layout : first ? first.layout : styleLayouts(data.style, 2)[0];
  const openings = [];
  const scripts = new Set<string>();
  for (const item of b.items) {
    const c = creative(item),
      text = spokenNumbers(String(item.text || "").trim());
    if (!text || text.length > 4000) return bad("Check the spoken lines");
    const reuse = previous.find((s) => spokenNumbers(s.text.trim()) === text);
    let scene = c.scene;
    if (scene.photoCue) scene = { ...scene, background: null, photoCue: undefined };
    if (reuse) {
      const match = previousProjects.find((p) => p.segment_id === reuse.id);
      const old = reuse === first ? originalScene : match && normalizeSpec(JSON.parse(match.spec)).scenes[0];
      if (!old || !reuse.asset || old.clip !== reuse.asset)
        return bad("The original hook scene changed. Check its project.");
      scene = old;
    } else if (lead && !scene.layout) scene = withLayout(scene, lead);
    if (plan && scripts.has(text)) return bad("Select each hook script only once.");
    scripts.add(text);
    const model = item.model === undefined ? first?.model : item.model;
    if (model != null && !isClipModel(model)) return bad("Invalid hook clip model.");
    const s = reuse ?? { ...newSegment(text, data.settings), ...(model ? { model } : {}), dur: c.scene.dur };
    if (!reuse && scene.layout) s.layout = scene.layout;
    if (!reuse && scene.background) {
      s.customBackdrop = true;
    }
    openings.push(s);
    const project = "p" + rid(9),
      title = "Hook " + String(hooks.cuts.length + 1).padStart(2, "0") + " · " + (c.name || "Custom");
    scene = { ...scene, id: sceneIdFor(id, s.id) };
    const scenes = spec.scenes.slice();
    scenes.splice(hookIndex, 0, scene);
    const snapshot = { ...spec, scenes };
    const delivery = reuse ? original?.hooks?.cuts.find((cut) => cut.id === reuse.id)?.delivery || "" : c.delivery;
    hooks.cuts.push({ id: s.id, project, name: title, delivery });
    queries.push(
      db
        .prepare(
          "INSERT INTO projects(id,name,spec,created_by,updated_by,created_at,updated_at,folder_id) VALUES(?,?,?,?,?,?,?,?)",
        )
        .bind(project, title, JSON.stringify(snapshot), by, by, now, now, folder),
      db.prepare("INSERT INTO hook_projects(project_id,plan_id,segment_id) VALUES(?,?,?)").bind(project, id, s.id),
    );
  }
  if (original)
    data.script = [
      openings[0].text,
      ...original.segments
        .filter((s) => s !== first && !original.hooks?.cuts.some((c) => c.id === s.id))
        .map((s) => s.text),
    ].join("\n\n");
  data.hooks = hooks;
  data.segments = [...openings, ...data.segments];
  const allReady = data.segments.every((s) => s.filled);
  if (allReady) data.previews = hooks.cuts.map((c) => ({ project: c.project, rev: 1 }));
  queries.push(
    db
      .prepare(
        "INSERT INTO plans(id,name,data,project_id,created_by,updated_by,created_at,updated_at,status) VALUES(?,?,?,?,?,?,?,?,?)",
      )
      .bind(id, name, JSON.stringify(data), hooks.cuts[0].project, by, by, now, now, allReady ? "assembling" : "draft"),
  );
  await db.batch(queries);
  return json({ id, folder });
}
export async function hookProjects(db: D1Database, id: string) {
  return (
    await db
      .prepare(
        "SELECT p.id,p.spec,p.rev,h.segment_id FROM projects p JOIN hook_projects h ON h.project_id=p.id WHERE h.plan_id=? AND p.deleted_at IS NULL",
      )
      .bind(id)
      .all<
        Row & {
          segment_id: string;
        }
      >()
  ).results;
}
async function copyBody(db: D1Database, b: any, by: string) {
  const row = await db
    .prepare(
      "SELECT plans.* FROM plans JOIN hook_projects h ON plans.id=h.plan_id WHERE h.project_id=? AND plans.deleted_at IS NULL",
    )
    .bind(String(b.project))
    .first<
      Pick<Plan, "id" | "status"> & {
        data: string;
      }
    >();
  if (!row || row.status !== "done") return bad("Finish the hook plan before copying body edits");
  const openings = new Set(normalizePlanData(JSON.parse(row.data)).hooks?.cuts.map((c) => c.id));
  const projects = (await hookProjects(db, row.id)).filter((p) => openings.has(p.segment_id));
  const source = projects.find((p) => p.id === b.project);
  if (!source || source.rev !== b.rev) return bad("Save or reload this project first");
  const spec = normalizeSpec(JSON.parse(source.spec));
  const updates = [];
  for (const p of projects) {
    const target = normalizeSpec(JSON.parse(p.spec));
    if (target.scenes[0]?.id !== sceneIdFor(row.id, p.segment_id))
      return bad("Keep the original hook first in every variation");
    if (p === source) continue;
    const next = { ...target, scenes: [target.scenes[0], ...spec.scenes.slice(1)] };
    updates.push(
      db
        .prepare(
          "UPDATE projects SET spec=?,rev=rev+1,updated_by=?,updated_at=? WHERE id=? AND rev=? AND deleted_at IS NULL",
        )
        .bind(JSON.stringify(next), by, Date.now(), p.id, p.rev),
    );
  }
  const results = updates.length ? await db.batch(updates) : [];
  return json({ changed: results.filter((x) => x.meta.changes).length, total: updates.length });
}
export async function hooksApi(req: Request, env: Env, p: string, by: string) {
  const db = env.DB;
  const m = req.method;
  if (p === "/api/hooks/styles" && m === "GET") {
    const rows = await db.prepare("SELECT id,data FROM hook_styles ORDER BY updated_at DESC").all<{
      id: string;
      data: string;
    }>();
    return json({ styles: rows.results.map((r) => ({ ...JSON.parse(r.data), id: r.id })) });
  }
  const b: any = await req.json().catch(() => ({}));
  if (p === "/api/hooks/styles" && m === "POST") {
    const c = creative(b);
    if (!c.name) return bad("Give this style a name");
    const id = /^h[a-z0-9]{11}$/.test(b.id) ? b.id : "h" + rid(11);
    await db
      .prepare("INSERT OR REPLACE INTO hook_styles(id,data,updated_at) VALUES(?,?,?)")
      .bind(id, JSON.stringify(c), Date.now())
      .run();
    return json({ style: { ...c, id } });
  }
  if (p === "/api/hooks/styles" && m === "DELETE") {
    await db.prepare("DELETE FROM hook_styles WHERE id=?").bind(String(b.id)).run();
    return json({ ok: true });
  }
  if (m === "POST" && p === "/api/hooks/concepts") return concepts(env, b);
  if (m === "POST" && p === "/api/hooks/batch") return makeBatch(env, b, by);
  if (m === "POST" && p === "/api/hooks/copy") return copyBody(db, b, by);
  return json({ error: "Unknown hook action" }, 404);
}
