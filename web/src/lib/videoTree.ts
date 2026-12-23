import type { ProjectSummary } from "./api";
export function videoTree(list: ProjectSummary[]) {
  const byId = new Map(list.map((p) => [p.id, p]));
  const children = new Map<string, ProjectSummary[]>();
  const roots = new Map<string, string>();
  for (const p of list) {
    if (!p.source_id || p.source_id === p.id) continue;
    const siblings = children.get(p.source_id) ?? [];
    siblings.push(p);
    children.set(p.source_id, siblings);
  }
  function root(id: string) {
    const path = new Set<string>();
    while (!roots.has(id) && !path.has(id)) {
      path.add(id);
      const parent = byId.get(id)?.source_id;
      if (!parent || !byId.has(parent)) break;
      id = parent;
    }
    const result = roots.get(id) ?? id;
    for (const key of path) roots.set(key, result);
    return result;
  }
  function color(id: string) {
    let n = 0;
    for (const c of root(id)) n = (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0;
    return `hsl(${n % 360} 61% 49%)`;
  }
  function familyRoots(shown: ProjectSummary[]) {
    return [...new Set(shown.filter((p) => p.source_id || children.has(p.id)).map((p) => root(p.id)))];
  }
  return { byId, children, root, color, familyRoots };
}
export function nextTreatments(
  existing: {
    treatment: number;
  }[],
  count: number,
) {
  if (!Number.isSafeInteger(count) || count < 1) return [];
  const used = new Set(existing.map((p) => p.treatment));
  const result: number[] = [];
  for (let n = 0; result.length < count; n++) if (!used.has(n)) result.push(n);
  return result;
}
