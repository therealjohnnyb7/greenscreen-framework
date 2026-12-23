import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const bundle = await build({
  stdin: {
    contents: `export * from "./src/lib/brandGallery.ts"; export { attachUpload } from "./worker/brandVision.ts"; export { brandsApi } from "./worker/brands.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { cleanCredit, sceneOf, describe, brandsApi, attachUpload } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
test("scene tag from the description, else from the file name", () => {
  assert.equal(sceneOf("Scene: store-aisle. Long aisle with pallets."), "store-aisle");
  assert.equal(sceneOf("A Martly food court hot dog", "martly-food-011.jpg"), "food");
  assert.equal(sceneOf("", "example-closet-045.jpg"), "closet");
  assert.equal(sceneOf("Shoppers lift meat", "meat.webp"), "");
  assert.equal(describe("Scene: flatlay. Lipsticks on pink."), "Lipsticks on pink.");
  assert.equal(describe("No tag here."), "No tag here.");
});
test("credits keep only clean fields and https links", () => {
  assert.deepEqual(
    cleanCredit({
      license: "CC BY 2.0",
      by: " John Doe ",
      source: "commons",
      url: "https://commons.wikimedia.org/wiki/File:X.jpg",
      licenseUrl: "http://bad",
      extra: 1,
    }),
    { license: "CC BY 2.0", by: "John Doe", source: "commons", url: "https://commons.wikimedia.org/wiki/File:X.jpg" },
  );
  assert.equal(cleanCredit({ by: "no licence" }), undefined);
  assert.equal(cleanCredit("CC0"), undefined);
  assert.equal(cleanCredit({ license: "x".repeat(200) })!.license.length, 80);
  assert.equal(cleanCredit({ license: "CC0", url: "javascript:alert(1)" })!.url, undefined);
});
function brandDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  db.exec(`insert into assets(id,kind,name,key,status,created_at,updated_at) values
    ('a00000000001','image','apple-desk-001.jpg','src/a1','ready',1,1),('a00000000002','image','meat.webp','src/a2','ready',1,1);`);
  const DB: any = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      let args: any[] = [];
      return {
        bind(...v: any[]) {
          args = v;
          return this;
        },
        first: () => stmt.get(...args) ?? null,
        all: () => ({ results: stmt.all(...args) }),
        run: () => ({ meta: stmt.run(...args) }),
      };
    },
  };
  return { db, DB };
}
test("brand saves and individual uploads both allow 500 photos and reject a 501st", async () => {
  const { db, DB } = brandDb();
  const insert = db.prepare(
    "insert into assets(id,kind,name,key,status,created_at,updated_at) values (?, 'image', ?, ?, 'ready', 1, 1)",
  );
  const images = Array.from({ length: 501 }, (_, i) => {
    const id = "a" + String(1000 + i).padStart(11, "0");
    insert.run(id, id + ".jpg", "src/" + id);
    return { id, description: "" };
  });
  const request = (body: unknown) =>
    new Request("https://gs.test/api/plans/brands", { method: "POST", body: JSON.stringify(body) });
  const save = (count: number) => brandsApi(request({ name: "Brand " + count, images: images.slice(0, count) }), DB);
  assert.equal((await save(500)).status, 200);
  assert.equal((await save(501)).status, 400);
  const { brand } = await (await save(499)).json();
  const add = (index: number, rev: number) =>
    attachUpload(request({ brandId: brand.id, asset: images[index].id, rev }), DB);
  const full = await (await add(499, brand.rev)).json();
  assert.equal(full.brand.images.length, 500);
  assert.equal((await add(500, full.brand.rev)).status, 409);
  db.close();
});
test("a brand saves and returns each photo's credit; photos without one stay as they were", async () => {
  const { DB } = brandDb();
  const post = (body: unknown) =>
    brandsApi(new Request("https://gs.test/api/plans/brands", { method: "POST", body: JSON.stringify(body) }), DB);
  const r = await (
    await post({
      name: "Apple",
      images: [
        {
          id: "a00000000001",
          description: "Scene: desk. MacBook on oak desk.",
          credit: {
            license: "Unsplash License",
            by: "Jane Doe",
            source: "unsplash",
            url: "https://unsplash.com/photos/abc",
          },
        },
        { id: "a00000000002", description: "Meat counter" },
      ],
    })
  ).json();
  assert.deepEqual(r.brand.images[0].credit, {
    license: "Unsplash License",
    by: "Jane Doe",
    source: "unsplash",
    url: "https://unsplash.com/photos/abc",
  });
  assert.equal("credit" in r.brand.images[1], false);
  const list = await (await brandsApi(new Request("https://gs.test/api/plans/brands"), DB)).json();
  assert.equal(list.brands[0].images[0].credit.by, "Jane Doe");
  const again = await (await post({ ...r.brand, images: list.brands[0].images })).json();
  assert.equal(again.brand.images[0].credit.license, "Unsplash License");
});
