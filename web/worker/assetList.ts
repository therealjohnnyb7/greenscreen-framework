export const PER_KIND = 2000;
export const MAX_IDS = 200;
const ID = /^a[a-z0-9]{11}$/;
type Stmt = {
  bind(...v: unknown[]): Stmt;
  all<T>():
    | Promise<{
        results: T[];
      }>
    | {
        results: T[];
      };
};
type DB = {
  prepare(sql: string): Stmt;
};
export async function listAssetRows<T>(db: DB, params: URLSearchParams): Promise<T[]> {
  if (params.has("ids")) {
    const ids = [
      ...new Set(
        (params.get("ids") || "")
          .split(",")
          .map((s) => s.trim())
          .filter((s) => ID.test(s)),
      ),
    ].slice(0, MAX_IDS);
    if (!ids.length) return [];
    const r = await db
      .prepare(
        "SELECT * FROM assets WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC",
      )
      .bind(JSON.stringify(ids))
      .all<T>();
    return r.results;
  }
  const kind = params.get("kind");
  const r = kind
    ? await db
        .prepare("SELECT * FROM assets WHERE deleted_at IS NULL AND kind=? ORDER BY created_at DESC LIMIT ?")
        .bind(kind, PER_KIND)
        .all<T>()
    : await db
        .prepare(
          `SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY created_at DESC) AS kind_rank
           FROM assets WHERE deleted_at IS NULL) WHERE kind_rank <= ? ORDER BY created_at DESC`,
        )
        .bind(PER_KIND)
        .all<T>();
  return r.results;
}
