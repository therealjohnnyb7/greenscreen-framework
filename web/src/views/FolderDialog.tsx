import { useEffect, useRef, useState } from "react";
import type { Folder, ProjectSummary } from "../lib/api";
import { folderTree } from "../lib/folderTree";
import { Icon } from "../icons";
import "../folders.css";
export type FolderAction =
  | {
      kind: "create";
    }
  | {
      kind: "folder";
      item: Folder;
    }
  | {
      kind: "videos";
      items: ProjectSummary[];
    };
export function FolderDialog({
  action,
  tree,
  current,
  close,
  submit,
}: {
  action: FolderAction;
  tree: ReturnType<typeof folderTree>;
  current: string | null;
  close: () => void;
  submit: (parent: string | null, name: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [query, search] = useState("");
  const [name, rename] = useState("");
  const [creating, create] = useState(action.kind === "create");
  const moving = action.kind === "folder" ? action.item : undefined;
  const from = moving ? moving.parent_id : current;
  const [parent, choose] = useState<string | null>(from);
  const choices = tree.destinations(moving).filter((x) => x.label.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const title =
    action.kind === "create"
      ? "New folder"
      : action.kind === "folder"
        ? "Move " + action.item.name
        : action.items.length === 1
          ? "Move " + action.items[0].name
          : "Move " + action.items.length + " projects";
  return (
    <dialog
      className="folder-dialog"
      aria-labelledby="folder-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || (creating ? !name.trim() : parent === from)) return;
          setBusy(true);
          try {
            await submit(parent, creating ? name.trim() : "");
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 id="folder-title">{title}</h2>
        {action.kind !== "create" && (
          <>
            <input
              type="search"
              autoFocus
              aria-label="Find a folder"
              placeholder="Search folders"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <div className="folder-options">
              {choices.map((x) => (
                <button type="button" key={x.id ?? "root"} aria-pressed={x.id === parent} onClick={() => choose(x.id)}>
                  <Icon n="folder" />
                  <span>{x.label}</span>
                  {x.id === from && <small>Current</small>}
                  {x.id === parent && <Icon n="check" />}
                </button>
              ))}
              {!choices.length && <p>No matching folders</p>}
            </div>
            <label>
              <input type="checkbox" checked={creating} onChange={(e) => create(e.target.checked)} /> Create a new
              folder here
            </label>
          </>
        )}
        <div className="muted">
          {creating ? "Create in " : "Move to "}
          {tree.label(parent)}
        </div>
        {creating && (
          <input
            autoFocus
            required
            maxLength={120}
            placeholder="Folder name"
            aria-label="Folder name"
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
        )}
        <div className="btnrow">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || (creating ? !name.trim() : parent === from)}>
            {action.kind === "create" ? "Create folder" : creating ? "Create and move" : "Move here"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
