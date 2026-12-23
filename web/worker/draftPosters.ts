export async function draftPosters(db: D1Database, ids: string[]) {
  const posters = new Map<
    string,
    {
      scene: Opening;
      assets: object[];
    }
  >();
  if (!ids.length) return posters;
  type Opening = {
    clip?: string;
    background?: string;
    layout?: string;
  };
  const rows = await db
    .prepare(
      `
    SELECT id, json_remove(json_extract(spec,'$.scenes[0]'),'$.captions','$.keys') scene
    FROM projects WHERE id IN (SELECT value FROM json_each(?))
      AND CASE WHEN json_valid(spec) THEN json_type(spec,'$.scenes[0]')='object' END
  `,
    )
    .bind(JSON.stringify(ids))
    .all<{
      id: string;
      scene: string;
    }>();
  const scenes = rows.results.map(({ id, scene }) => ({ id, scene: JSON.parse(scene) as Opening }));
  const assets = [...new Set(scenes.flatMap(({ scene }) => [scene.clip, scene.background]).filter(Boolean))];
  if (!assets.length) return posters;
  const media = await db
    .prepare(
      `
    SELECT id,kind,name,type,size,status,error,created_at,created_by,
      json_extract(meta,'$.w') w, json_extract(meta,'$.h') h, json_extract(meta,'$.duration') duration,
      json_extract(meta,'$.thumb_key') thumb, json_extract(meta,'$.cutout_key') cutout
    FROM assets WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
      AND status='ready' AND json_valid(meta)
  `,
    )
    .bind(JSON.stringify(assets))
    .all<{
      id: string;
      w: number;
      h: number;
      duration: number;
      thumb: string;
      cutout: string;
    }>();
  const byId = new Map(
    media.results.map(({ w, h, duration, thumb, cutout, ...a }) => {
      const url = thumb ? "/media/" + thumb : null;
      return [
        a.id,
        {
          ...a,
          meta: { w, h, duration },
          thumb: url,
          cutout: cutout ? "/media/" + cutout : null,
          image: null,
          words: [],
          url: url || "",
        },
      ];
    }),
  );
  for (const { id, scene } of scenes) {
    const clip = byId.get(scene.clip || ""),
      photo = byId.get(scene.background || "");
    if (!clip?.thumb && !clip?.cutout && !photo?.thumb) continue;
    if (!clip?.thumb && scene.layout !== "photo") delete scene.layout;
    if (!clip?.cutout && !photo?.thumb && clip?.thumb) scene.layout = "full";
    posters.set(id, { scene, assets: [clip, photo].filter(Boolean) as object[] });
  }
  return posters;
}
