import { rid, type Spec, type Scene } from "./spec";
import type { Asset } from "./api";
import type { Waiting } from "./plan";
export function unavailable(sc: Scene, assets: Map<string, Asset>, waiting: Record<string, Waiting>) {
  if (waiting[sc.id]) return "Waiting for a talking clip";
  for (const id of [sc.clip, sc.background]) {
    if (id && assets.get(id)?.status !== "ready") return "Media unavailable or still preparing";
  }
  return "";
}
export function insertScenes(target: Spec, source: Spec, selection: Set<string>, at: number): Spec {
  const chosen = source.scenes.filter((s) => selection.has(s.id));
  if (!chosen.length || chosen.length !== selection.size) throw Error("Select available scenes.");
  if (!Number.isInteger(at) || at < 0 || at > target.scenes.length) throw Error("Choose a valid insertion point.");
  if (target.scenes.length + chosen.length > 50) throw Error("A project can contain up to 50 scenes.");
  const copies = chosen.map((s) => {
    const sc = structuredClone(s);
    sc.id = rid(8);
    sc.side ??= source.style.person.side;
    sc.height ??= source.style.person.height;
    for (const text of sc.texts) {
      text.id = rid(6);
      text.font ??= source.style.captions.font;
    }
    return sc;
  });
  return { ...target, scenes: [...target.scenes.slice(0, at), ...copies, ...target.scenes.slice(at)] };
}
