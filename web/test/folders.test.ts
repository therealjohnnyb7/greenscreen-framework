import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `export {default} from "./worker/index.ts"; export {folderTree} from "./src/lib/folderTree.ts"; export {videoTree,nextTreatments} from "./src/lib/videoTree.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const {
  default: worker,
  folderTree,
  videoTree,
  nextTreatments,
} = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
test("nested folders move together and promote children on deletion", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      let params = [];
      return {
        bind(...args) {
          params = args;
          return this;
        },
        first: () => stmt.get(...params),
        all: () => ({ results: stmt.all(...params) }),
        run: () => ({ meta: stmt.run(...params) }),
      };
    },
    batch(items) {
      db.exec("BEGIN");
      const results = items.map((x) => x.run());
      db.exec("COMMIT");
      return results;
    },
  };
  const token = "gsa_" + "b".repeat(32);
  const env = { DB, AGENT_TOKENS: "tester:" + createHash("sha256").update(token).digest("hex") };
  async function request(path, body?, method = body ? "POST" : "GET", expected = 200) {
    const res = await worker.fetch(
      new Request("https://example.org/api/" + path, {
        method,
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      env,
      { waitUntil() {} },
    );
    const out = await res.json();
    assert.equal(res.status, expected, JSON.stringify(out).slice(0, 200));
    return out;
  }
  const create = async (name, parent_id = null) => (await request("folders", { name, parent_id })).folder.id;
  const brand = await create("Gala"),
    persona = await create("Oscar", brand),
    group = await create("Clips", persona),
    cuts = await create("Variations", group);
  const listed = (await request("folders")).folders;
  const tree = folderTree(listed);
  const kept = new Set(listed.filter((f) => f.kind).map((f) => f.id));
  assert.deepEqual(
    listed
      .filter((f) => f.kind)
      .map((f) => f.name)
      .sort(),
    ["Tests", "Unassigned"],
  );
  assert.equal(tree.label(cuts), "Projects / Gala / Oscar / Clips / Variations");
  assert.deepEqual(
    tree
      .destinations({ id: persona })
      .map((x) => x.id)
      .filter((id) => !kept.has(id)),
    [null, brand],
  );
  await request("folders/" + brand, { parent_id: cuts }, "PATCH", 409);
  await request("folders/" + brand, { parent_id: brand }, "PATCH", 409);
  await request("folders/" + persona, { name: "Pete" }, "PATCH");
  const project = (await request("projects", { name: "Video", folder: group })).project;
  const copy = (await request("projects/" + project.id + "/duplicate", {})).project;
  const ids = [project.id, copy.id];
  await request("projects/move", { ids: [...ids, "missing"], folder: persona }, "POST", 409);
  assert.equal((await request("projects/" + project.id)).project.folder_id, group);
  await request("projects/move", { ids, folder: persona });
  await request("projects/" + copy.id + "/archive", { archived: true });
  await request("folders/" + brand, { parent_id: null }, "PATCH");
  const other = await create("Brand");
  await request("folders/" + brand, { parent_id: other }, "PATCH");
  const after = folderTree((await request("folders")).folders);
  assert.equal(after.label(cuts), "Projects / Brand / Gala / Pete / Clips / Variations");
  await request("folders/" + persona, undefined, "DELETE");
  await request("folders", { name: "Oops", parent_id: persona }, "POST", 404);
  assert.equal((await request("folders/" + group)).folder.parent_id, brand);
  assert.equal((await request("folders/" + cuts)).folder.parent_id, group);
  db.exec(
    "WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<305) INSERT INTO projects(id,name,spec,created_at,updated_at) SELECT i,'Other','{}',9999999999999,9999999999999 FROM seq",
  );
  const projects = (await request("projects")).projects;
  assert.equal(projects.length, 307);
  for (const id of ids) {
    const row = projects.find((p) => p.id === id);
    assert.equal(row.folder_id, brand);
    assert.equal(row.rev, 1);
  }
  const duplicate = projects.find((p) => p.id === copy.id);
  assert.equal(duplicate.source_kind, "Copy");
  assert.equal(duplicate.source_id, project.id);
  assert.equal(duplicate.source_rev, 1);
  assert.ok(duplicate.archived_at);
  const originals = await Promise.all(
    ["One", "Two", "Three"].map(
      async (name) =>
        (await request("projects", { name, folder: brand, spec: { scenes: [{ id: "scene1", clip: "video" }] } }))
          .project,
    ),
  );
  const url = (id) => "folders/" + brand + "/variations/" + id;
  const make = async (p, count, treatment) =>
    request(url(p.id), { rev: p.rev, count, treatment, label: "Reveal", spec: p.spec });
  await make(originals[0], 0, 1);
  const created = [];
  for (const p of originals) {
    const { cuts } = await request(url(p.id));
    const treatments = nextTreatments(cuts, 3);
    if (p === originals[0]) assert.deepEqual(treatments, [0, 2, 3]);
    for (const [i, treatment] of treatments.entries()) {
      const child = await make(p, cuts.length + i, treatment);
      created.push({ child, parent: p });
    }
  }
  assert.equal(created.length, 9);
  const grandchild = await make({ ...created[0].child, spec: originals[0].spec }, 0, 0);
  await request("projects/" + originals[0].id, { name: "Renamed", rev: 1 }, "PUT");
  const latest = (await request("projects")).projects;
  const families = videoTree(latest);
  assert.equal(families.familyRoots(created.map(({ child }) => families.byId.get(child.id))).length, 3);
  assert.equal(families.root(grandchild.id), originals[0].id);
  assert.equal(families.color(grandchild.id), families.color(originals[0].id));
  for (const { child, parent } of created) {
    const row = families.byId.get(child.id);
    assert.equal(row.source_id, parent.id);
    assert.equal(row.source_rev, 1);
    assert.equal(row.source_kind, "Variation");
    assert.equal(families.byId.get(row.source_id).name, parent === originals[0] ? "Renamed" : parent.name);
  }
  const orphan = videoTree([{ id: "a", source_id: "missing" }]);
  assert.equal(orphan.root("a"), "a");
  const cycle = videoTree([
    { id: "a", source_id: "b" },
    { id: "b", source_id: "a" },
  ]);
  assert.equal(cycle.root("a"), cycle.root("b"));
  await request("folders/" + brand, { parent_id: null }, "PATCH");
  assert.equal((await request("folders/" + brand)).folder.parent_id, null);
});
