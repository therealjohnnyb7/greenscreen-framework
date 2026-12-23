import { ProjectPoster } from "./ProjectPoster";
import { useEffect, useRef, useState } from "react";
import { api, fmtDur, type Asset, type ProjectSummary, type Folder } from "../lib/api";
import { folderTree } from "../lib/folderTree";
import { insertScenes, unavailable } from "../lib/sceneCopy";
import { timing, type Spec } from "../lib/spec";
import type { Waiting } from "../lib/plan";
import { MiniCanvas } from "./MiniCanvas";
import "../sceneCopy.css";
type Loaded = Awaited<ReturnType<typeof api.project>>;
type Props = {
  mode: "copy" | "import";
  id: string;
  name: string;
  spec: Spec;
  assets: Map<string, Asset>;
  waiting: Record<string, Waiting>;
  current: number;
  close: () => void;
  copied: (message: string) => void;
  insert: (next: Spec, media: Asset[], at: number) => void;
};
export function SceneCopy({ mode, id, name, spec, assets, waiting, current, close, copied, insert }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const importing = mode === "import";
  const [projects, setProjects] = useState<ProjectSummary[]>();
  const [folders, setFolders] = useState<Folder[]>([]);
  const [query, search] = useState("");
  const [remote, setRemote] = useState<Loaded>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, select] = useState<Set<string>>(new Set());
  const [at, position] = useState(0);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    let active = true;
    Promise.all([api.projects(), api.folders()])
      .then(([list, dirs]) => {
        if (!active) return;
        setFolders(dirs);
        setProjects(list.filter((p) => p.id !== id && !p.archived_at && (!importing || p.scenes > 0)));
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
      d.close();
    };
  }, [id, importing]);
  const tree = folderTree(folders);
  const matches = projects?.filter((p) =>
    (tree.label(p.folder_id) + " / " + p.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const load = async (pid: string) => {
    setBusy(true);
    setError("");
    try {
      const data = await api.project(pid);
      setRemote(data);
      const sc = spec.scenes[current];
      select(new Set(!importing && sc && !unavailable(sc, assets, waiting) ? [sc.id] : []));
      position(importing ? Math.min(spec.scenes.length, current + 1) : data.project.spec.scenes.length);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const source = importing ? remote?.project.spec : spec;
  const target = importing ? spec : remote?.project.spec;
  const media = importing ? new Map(remote?.assets.map((a) => [a.id, a])) : assets;
  const pending = importing ? (remote?.plan?.waiting ?? {}) : waiting;
  const durations = source ? timing(source, (c) => media.get(c || "")?.meta.duration || 0).durs : [];
  const available = source?.scenes.filter((s) => !unavailable(s, media, pending)).map((s) => s.id) ?? [];
  const valid = selected.size > 0 && [...selected].every((s) => available.includes(s));
  const tooMany = (target?.scenes.length ?? 0) + selected.size > 50;
  const destination = importing ? name : remote?.project.name;
  const apply = async () => {
    if (!remote || !source || !target || !valid || tooMany || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = insertScenes(target, source, selected, at);
      if (importing) insert(next, remote.assets, at);
      else await api.saveProject(remote.project.id, remote.project.rev, next, remote.project.name);
      copied(`Copied ${selected.size} scene${selected.size === 1 ? "" : "s"} to ${destination}.`);
      close();
    } catch (e) {
      if (
        (
          e as {
            status?: number;
          }
        ).status === 409
      ) {
        setRemote(undefined);
        setError("That project changed. Select it again to review the latest timeline.");
      } else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      role="dialog"
      className="scene-copy"
      aria-labelledby="copy-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2 id="copy-title">{importing ? "Import scenes" : "Copy scenes to another project"}</h2>
        <button className="btn sm" disabled={busy} onClick={close}>
          Cancel
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {!remote ? (
        <>
          <input
            type="search"
            autoFocus
            aria-label="Search projects and folders"
            placeholder={importing ? "Find a source project or folder" : "Find a destination project or folder"}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="sc-list">
            {matches?.map((p) => (
              <button key={p.id} disabled={busy} onClick={() => load(p.id)}>
                <ProjectPoster project={p} />
                <span>
                  <b>{p.name}</b>
                  <small>{tree.label(p.folder_id)}</small>
                </span>
                <small>
                  {p.scenes} scene{p.scenes === 1 ? "" : "s"} · {p.format}
                </small>
              </button>
            ))}
            {!projects && !error && <span className="spin" />}
            {matches?.length === 0 && <p>No matching projects.</p>}
          </div>
        </>
      ) : (
        source &&
        target && (
          <>
            <div className="sc-row">
              <span>
                {importing ? "From" : "To"} <b>{remote.project.name}</b>
                <small>{tree.label(remote.project.folder_id ?? null)}</small>
              </span>
              <button
                className="btn sm"
                disabled={busy}
                onClick={() => {
                  setRemote(undefined);
                  setError("");
                }}
              >
                Change project
              </button>
            </div>
            <div className="sc-row">
              <b>{selected.size} selected</b>
              <button
                className="linkbtn"
                disabled={busy}
                onClick={() => select(new Set(selected.size === available.length ? [] : available))}
              >
                {selected.size === available.length ? "Clear" : "Select all"}
              </button>
            </div>
            <div className="sc-list">
              {source.scenes.map((sc, i) => {
                const clip = media.get(sc.clip || "");
                const blocked = unavailable(sc, media, pending);
                const line =
                  sc.captions?.map((c) => c.text).join(" ") ||
                  clip?.words
                    .filter((w) => w.e > sc.trim.start && w.s < (sc.trim.end ?? Infinity))
                    .map((w) => w.w)
                    .join(" ") ||
                  sc.texts.map((t) => t.text).join(" ") ||
                  clip?.name ||
                  "Background";
                return (
                  <label key={sc.id} className={selected.has(sc.id) ? "is-selected" : ""}>
                    <input
                      type="checkbox"
                      disabled={busy || !!blocked}
                      checked={selected.has(sc.id)}
                      onChange={() =>
                        select((prev) => {
                          const next = new Set(prev);
                          if (next.has(sc.id)) next.delete(sc.id);
                          else next.add(sc.id);
                          return next;
                        })
                      }
                    />
                    <MiniCanvas spec={source} sc={sc} assets={media} />
                    <span>
                      <b>
                        Scene {i + 1} · {fmtDur(durations[i])}
                      </b>
                      <small>{blocked || line}</small>
                    </span>
                  </label>
                );
              })}
            </div>
            <label className="sc-row">
              Insert at
              <select value={at} disabled={busy} onChange={(e) => position(+e.target.value)}>
                <option value={0}>Beginning</option>
                {target.scenes.map((s, i) => (
                  <option key={s.id} value={i + 1}>
                    After scene {i + 1}
                    {i === target.scenes.length - 1 ? " · End" : ""}
                  </option>
                ))}
              </select>
            </label>
            <small>
              Copies stay editable and reuse existing media. The destination keeps its caption style, music and motion
              settings.{" "}
              {source.format !== target.format &&
                `Check framing after copying from ${source.format} to ${target.format}.`}
            </small>
            {tooMany && <p role="alert">This project has room for {50 - target.scenes.length} more scenes.</p>}
            <button className="btn primary" disabled={!valid || busy || tooMany} onClick={apply}>
              {busy
                ? "Copying…"
                : (importing ? "Import" : "Copy") + " " + selected.size + " scene" + (selected.size === 1 ? "" : "s")}
            </button>
          </>
        )
      )}
    </dialog>
  );
}
