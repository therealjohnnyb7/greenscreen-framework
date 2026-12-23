import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `export {listAssetRows, PER_KIND, MAX_IDS} from "./worker/assetList.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { listAssetRows, PER_KIND, MAX_IDS } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
type Row = {
  id: string;
  kind: string;
  created_at: number;
};
function db() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const add = sql.prepare(
    "INSERT INTO assets(id,kind,name,key,status,created_at,updated_at,deleted_at) VALUES(?,?,?,?, 'ready', ?, ?, ?)",
  );
  let n = 0;
  const id = () => "a" + String(n++).padStart(11, "0");
  return {
    sql,
    add(kind: string, count: number, at: number, deleted = false) {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const x = id();
        ids.push(x);
        add.run(x, kind, x + ".bin", "src/" + x, at + i, at + i, deleted ? at : null);
      }
      return ids;
    },
    DB: {
      prepare(q: string) {
        const stmt = sql.prepare(q);
        let params: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            params = args;
            return this;
          },
          all: () => ({ results: stmt.all(...(params as never[])) }),
        };
      },
    },
  };
}
const list = (d: ReturnType<typeof db>, q = "") => listAssetRows(d.DB, new URLSearchParams(q)) as Promise<Row[]>;
test("a big photo import does not push clips and music out of the plain list", async () => {
  const d = db();
  const clips = d.add("video", 61, 1000);
  const music = d.add("audio", 12, 2000);
  d.add("image", 1300, 5000);
  const rows = await list(d);
  const kinds = (k: string) => rows.filter((r) => r.kind === k).length;
  assert.equal(kinds("video"), clips.length);
  assert.equal(kinds("audio"), music.length);
  assert.equal(kinds("image"), 1300);
  assert.ok(rows.every((r, i) => i === 0 || rows[i - 1].created_at >= r.created_at));
});
test("each kind keeps its own window of PER_KIND", async () => {
  const d = db();
  d.add("video", 3, 1);
  d.add("image", PER_KIND + 5, 100);
  const rows = await list(d);
  assert.equal(rows.filter((r) => r.kind === "image").length, PER_KIND);
  assert.equal(rows.filter((r) => r.kind === "video").length, 3);
  assert.equal((await list(d, "kind=image")).length, PER_KIND);
  assert.equal((await list(d, "kind=video")).length, 3);
});
test("ids= returns exactly those assets, old or new, never deleted ones", async () => {
  const d = db();
  const [old] = d.add("image", 1, 1);
  d.add("image", PER_KIND + 10, 1000);
  const [gone] = d.add("image", 1, 9000, true);
  const [clip] = d.add("video", 1, 9500);
  const rows = await list(d, `ids=${old},${gone},${clip},bad-id,${old}`);
  assert.deepEqual(rows.map((r) => r.id).sort(), [old, clip].sort());
  assert.deepEqual(await list(d, "ids="), []);
});
test("ids= is capped at MAX_IDS", async () => {
  const d = db();
  const ids = d.add("image", MAX_IDS + 20, 1);
  assert.equal((await list(d, "ids=" + ids.join(","))).length, MAX_IDS);
});
