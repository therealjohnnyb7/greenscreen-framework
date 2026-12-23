import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { draftPosters } from "../worker/draftPosters.ts";
test("draft cards share opening assets and omit timeline data and unavailable media", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE projects(id TEXT, spec TEXT);
    CREATE TABLE assets(id TEXT,kind TEXT,name TEXT,type TEXT,size INT,status TEXT,error TEXT,created_at INT,created_by TEXT,meta TEXT,deleted_at INT);`);
  const add = db.prepare("INSERT INTO projects VALUES(?,?)");
  const scene = { clip: "c", background: "b", layout: "mix", solo: { s: 0, e: 3 } };
  add.run("a", JSON.stringify({ scenes: [{ ...scene, captions: [{}], keys: [{}] }, { clip: "other" }] }));
  add.run("b", JSON.stringify({ scenes: [{ background: "b" }] }));
  add.run("empty", '{"scenes":[]}');
  add.run("missing", '{"scenes":[{"clip":"missing"}]}');
  add.run("bad", "bad");
  const media = db.prepare("INSERT INTO assets(id,status,meta) VALUES(?,'ready',?)");
  media.run("c", JSON.stringify({ thumb_key: "c.jpg", cutout_key: "c.png", words: ["omit"], duration: 12 }));
  media.run("b", JSON.stringify({ thumb_key: "b.jpg" }));
  let queries = 0;
  const store = {
    prepare(sql: string) {
      queries++;
      return { bind: (v: string) => ({ all: () => ({ results: db.prepare(sql).all(v) }) }) };
    },
  };
  const results = await draftPosters(store as any, ["a", "b", "empty", "missing", "bad"]);
  assert.equal(queries, 2);
  assert.equal(results.size, 2);
  assert.deepEqual(results.get("a")?.scene, scene);
  const assets = results.get("a")!.assets as any[];
  assert.equal(assets[0].cutout, "/media/c.png");
  assert.equal(assets[0].meta.duration, 12);
  assert.equal(assets[1].thumb, "/media/b.jpg");
  assert.equal(results.get("b")!.assets.length, 1);
  assert.ok(!JSON.stringify(assets).includes("omit"));
  db.close();
});
