import { ProjectPoster } from "./ProjectPoster";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Icon } from "../icons";
import type { videoTree } from "../lib/videoTree";
import "../videoTree.css";
type Tree = ReturnType<typeof videoTree>;
export const familyStyle = (tree: Tree, id: string) => ({ "--family": tree.color(id) }) as CSSProperties;
export function VideoTree({
  tree,
  roots,
  focus,
  location,
  close,
}: {
  tree: Tree;
  roots: string[];
  focus: string;
  location: (id: string | null) => string;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
    return () => dialog.close();
  }, []);
  const seen = new Set<string>();
  function branch(id: string): ReactNode {
    const p = tree.byId.get(id);
    if (!p || seen.has(id)) return null;
    seen.add(id);
    const parent = tree.byId.get(p.source_id || "");
    const kids = tree.children.get(id);
    return (
      <li key={id}>
        <a href={`#/p/${p.id}`} aria-current={focus === id ? "true" : undefined} onClick={close}>
          <span className="vt-poster">
            <ProjectPoster project={p} />
          </span>
          <span className="vt-info">
            <small>
              {p.source_kind || "Original"}
              {p.source_rev ? ` · from revision ${p.source_rev}` : ""}
              {p.source_id && !parent ? " · source unavailable" : ""}
              {p.archived_at ? " · Archived" : ""}
            </small>
            <strong>{p.name}</strong>
            <small>
              {location(p.folder_id)} · Rev {p.rev}
            </small>
          </span>
          {id === focus && <span className="vt-here">Selected</span>}
          <Icon n="chev" />
        </a>
        {kids?.length ? <ul>{kids.map((k) => branch(k.id))}</ul> : null}
      </li>
    );
  }
  return (
    <dialog
      ref={ref}
      className="video-tree"
      aria-labelledby="vt-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <header>
        <Icon n="flow" />
        <h2 id="vt-title">Video tree</h2>
        <button className="iconbtn" aria-label="Close" onClick={close}>
          <Icon n="x" />
        </button>
      </header>
      <div className="vt-scroll">
        {roots.map((id) => (
          <ul key={id} style={familyStyle(tree, id)}>
            {branch(id)}
          </ul>
        ))}
      </div>
    </dialog>
  );
}
