import type { Folder } from "./api";
export function folderTree(folders: Folder[]) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const children = new Map<string | null, Folder[]>();
  for (const f of folders) {
    const parent = f.parent_id ?? null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(f);
  }
  function path(id: string | null) {
    const result: Folder[] = [];
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      const f = byId.get(id);
      if (!f) break;
      seen.add(id);
      result.push(f);
      id = f.parent_id;
    }
    return result.reverse();
  }
  function label(id: string | null) {
    return ["Projects", ...path(id).map((f) => f.name)].join(" / ");
  }
  function destinations(moving?: Folder) {
    return [null, ...folders.map((f) => f.id)]
      .filter((id) => !moving || !path(id).some((f) => f.id === moving.id))
      .map((id) => ({ id, label: label(id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }
  return { path, label, destinations, children };
}
