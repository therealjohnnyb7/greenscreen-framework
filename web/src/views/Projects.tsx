import { ProjectPoster } from "./ProjectPoster";
import { ConvertButton } from "./Slides";
import { videoTree } from "../lib/videoTree";
import { VideoTree, familyStyle } from "./VideoTree";
import { BrowseBar, NoMatches, matches } from "./Browse";
import { useCallback, useEffect, useRef, useState } from "react";
import { FolderDialog, type FolderAction } from "./FolderDialog";
import { folderTree } from "../lib/folderTree";
import { useApp } from "../App";
import { Icon } from "../icons";
import { ago, api, fmtDur, type Folder, type ProjectSummary } from "../lib/api";
import type { Outfit } from "../lib/wardrobe";
import { normalizeSpec, type Format } from "../lib/spec";
import { AvatarPicker } from "./Planner";
import { BatchVariations, Variations, VarySelected } from "./Variations";
import { BulkPublishDialog } from "./Publisher";
export function ProjectsView({ folder, archived }: { folder: string | null; archived: boolean }) {
  const { go, toast, features } = useApp();
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [family, showFamily] = useState<string | null>(null);
  const [media, setMedia] = useState<"all" | "video" | "slideshow">("all");
  const [query, search] = useState("");
  const [name, setName] = useState("");
  const [format, setFormat] = useState<Format>("9:16");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [action, setAction] = useState<FolderAction | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [personaFor, setPersonaFor] = useState<ProjectSummary | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const lastPick = useRef<number | null>(null);
  const [batch, setBatch] = useState<ProjectSummary[] | null>(null);
  const [inPlace, setInPlace] = useState<ProjectSummary[] | null>(null);
  const [variations, setVariations] = useState<string | null>(null);
  const [bulk, setBulk] = useState(false);
  const stopSelecting = () => {
    setSelecting(false);
    setSel(new Set());
    lastPick.current = null;
  };
  const newPersona = async (
    p: ProjectSummary,
    pick: {
      personaId?: number;
      outfit?: Outfit | null;
      avatarId?: string;
      avatar?: string;
    },
  ) => {
    setPersonaFor(null);
    try {
      const r = await api.persona(p.id, pick);
      toast(`New persona: ${r.project.name}. Check the prompt, get the price, then send.`);
      go({ view: "plan", id: r.plan.id });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const [checking, setChecking] = useState(false);
  const checkUnique = async () => {
    const picked = [...sel];
    setChecking(true);
    try {
      const r = await api.similarCheck({
        name: here?.name,
        new: picked.length > 1 ? picked.map((project) => ({ project })) : [{ folder: folder! }],
      });
      const n = r.check.items.filter((i) => i.role === "new").length;
      toast(
        `Checking ${n} video${n === 1 ? "" : "s"} for uniqueness…` +
          (r.skipped.length ? ` Skipped ${r.skipped.length} without a final render.` : ""),
      );
      let c = r.check;
      for (let i = 0; i < 240 && (c.status === "queued" || c.status === "running"); i++) {
        await new Promise((ok) => setTimeout(ok, 5000));
        c = await api.similar(c.id);
      }
      if (c.status === "done")
        toast(
          c.flagged
            ? `${c.flagged} of ${c.videos.length} videos look like the same video (FLAG).`
            : `All ${c.videos.length} videos pass.`,
        );
      else if (c.status === "error") toast("Uniqueness check failed: " + (c.error || "error"));
      load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setChecking(false);
    }
  };
  const statusOf = (p: ProjectSummary) =>
    features.publisher ? p.status || "draft" : p.last_render?.quality === "final" ? "exported" : "draft";
  const load = useCallback(
    () => Promise.all([api.projects().then(setList), api.folders().then(setFolders)]).catch((e) => toast(e.message)),
    [toast],
  );
  useEffect(() => {
    load();
  }, [load]);
  const [faces, setFaces] = useState<Map<number, string>>(new Map());
  useEffect(() => {
    api
      .personas()
      .then((d) =>
        setFaces(new Map(d.personas.flatMap((p) => (p.photos[0] ? [[p.id, p.photos[0].url] as const] : [])))),
      )
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".pmenu, .pmore")) setMenu(null);
    };
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [menu]);
  const here = folders?.find((f) => f.id === folder) || null;
  const tree = folderTree(folders || []);
  const children = (tree.children.get(folder) || []).filter((f) => matches(query, f.name)).sort(folderOrder);
  const system = !!here && isSystem(here);
  const sections = folder
    ? [{ title: here?.kind === "persona" ? "Sessions" : "", items: children }]
    : [
        { title: "Personas", items: children.filter((f) => f.kind === "persona") },
        { title: "To sort", items: children.filter((f) => f.kind === "unassigned" || f.kind === "tests") },
        { title: "Other folders", items: children.filter((f) => !isSystem(f)) },
      ].filter((x) => x.items.length);
  const subtree = (id: string): string[] => [id, ...(tree.children.get(id) || []).flatMap((c) => subtree(c.id))];
  const parent = here?.parent_id ?? null;
  const openFolder = (id: string | null) => go({ view: "projects", folder: id ?? undefined });
  const gone = !!folder && !!folders && !here;
  useEffect(() => {
    if (gone) go({ view: "projects" });
  }, [gone, go]);
  const live = list?.filter((p) => !p.archived_at) ?? null;
  const pick = (i: number, shift: boolean) => {
    const ids = (shown || []).map((p) => p.id);
    const from = lastPick.current;
    lastPick.current = i;
    setSel((cur) => {
      const n = new Set(cur);
      if (shift && from !== null) {
        for (let k = Math.min(from, i); k <= Math.max(from, i); k++) n.add(ids[k]);
      } else if (n.has(ids[i])) n.delete(ids[i]);
      else n.add(ids[i]);
      return n;
    });
  };
  const archivedList = (list || [])
    .filter((p) => p.archived_at)
    .sort((a, b) => (b.archived_at || 0) - (a.archived_at || 0));
  const inFolder = archived
    ? list
      ? archivedList
      : null
    : (live?.filter((p) => (folder ? p.folder_id === folder : !p.folder_id)) ?? null);
  const lineage = videoTree(list || []);
  const matched =
    inFolder?.filter((p) =>
      matches(
        query,
        p.name,
        p.updated_by,
        p.format,
        p.media_type,
        p.media_type === "slideshow" ? "carousel" : "video",
        lineage.byId.get(p.source_id || "")?.name,
        lineage.byId.get(lineage.root(p.id))?.name,
      ),
    ) ?? null;
  const shown = matched?.filter((p) => media === "all" || (p.media_type ?? "video") === media) ?? null;
  const videos = (shown ?? []).filter((p) => p.media_type !== "slideshow");
  const selectedSlides = !!shown?.some((p) => sel.has(p.id) && p.media_type === "slideshow");
  const roots = lineage.familyRoots(shown || []);
  const changeSearch = (value: string) => {
    search(value);
    setMenu(null);
    setSel(new Set());
    lastPick.current = null;
  };
  const archive = async (p: ProjectSummary, on: boolean) => {
    setMenu(null);
    setList((l) => l && l.map((x) => (x.id === p.id ? { ...x, archived_at: on ? Date.now() : null } : x)));
    try {
      await api.archiveProject(p.id, on);
      toast(
        on
          ? `Archived: ${p.name}. Find it under Archived.`
          : `Restored: ${p.name}${p.folder_id ? ` (back in ${folders?.find((f) => f.id === p.folder_id)?.name || "its folder"})` : ""}.`,
      );
      api
        .folders()
        .then(setFolders)
        .catch(() => {});
    } catch (e) {
      toast((e as Error).message);
      load();
    }
  };
  const create = async () => {
    setBusy(true);
    try {
      const p = await api.createProject(name.trim() || "Untitled", normalizeSpec({ format, scenes: [] }), folder);
      go({ view: "project", id: p.id });
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };
  const fileItems = async (target: FolderAction, destination: string | null, name = "") => {
    try {
      const to = name ? (await api.createFolder(name, destination)).id : destination;
      if (target.kind === "folder") await api.moveFolder(target.item.id, to);
      if (target.kind === "videos") {
        await api.moveProjects(
          target.items.map((p) => p.id),
          to,
        );
        stopSelecting();
      }
      setAction(null);
      if (target.kind === "create") openFolder(to);
      else {
        toast("Moved to " + tree.label(destination) + (name ? " / " + name : ""));
        await load();
      }
    } catch (e) {
      setAction(null);
      stopSelecting();
      toast((e as Error).message);
      await load();
    }
  };
  const duplicate = async (p: ProjectSummary) => {
    setMenu(null);
    try {
      const c = await api.duplicateProject(p.id);
      toast(`Duplicated: ${c.name}`);
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const renameProject = async (p: ProjectSummary, n: string) => {
    setRenaming(null);
    const v = n.trim();
    if (!v || v === p.name) return;
    setList((l) => l && l.map((x) => (x.id === p.id ? { ...x, name: v } : x)));
    try {
      await api.renameProject(p.id, v);
    } catch (e) {
      toast((e as Error).message);
      load();
    }
  };
  const renameFolder = async (n: string) => {
    setRenaming(null);
    const v = n.trim();
    if (!here || !v || v === here.name) return;
    setFolders((l) => l && l.map((f) => (f.id === here.id ? { ...f, name: v } : f)));
    try {
      await api.renameFolder(here.id, v);
    } catch (e) {
      toast((e as Error).message);
      load();
    }
  };
  const deleteFolder = async () => {
    if (!here) return;
    try {
      await api.deleteFolder(here.id);
      toast("Contents moved to " + tree.label(parent));
      openFolder(parent);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const dropOn = (to: string | null) => (e: React.DragEvent) => {
    e.preventDefault();
    setOver(null);
    const p = list?.find((x) => x.id === (dragId || e.dataTransfer.getData("text/x-project")));
    setDragId(null);
    const f = folders?.find((x) => x.id === dragId);
    if (f && f.id !== to) fileItems({ kind: "folder", item: f }, to);
    if (p && p.folder_id !== to) fileItems({ kind: "videos", items: [p] }, to);
  };
  const dropTarget = (key: string, to: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (dragId && dragId !== to) {
        e.preventDefault();
        setOver(key);
      }
    },
    onDragLeave: () => setOver((o) => (o === key ? null : o)),
    onDrop: dropOn(to),
  });
  return (
    <div className="pad browse-page projects-page">
      {family !== null && (
        <VideoTree
          tree={lineage}
          roots={family ? [lineage.root(family)] : roots}
          focus={family}
          location={tree.label}
          close={() => showFamily(null)}
        />
      )}
      {archived && (
        <div className="fhead">
          <button
            className="iconbtn"
            aria-label="All projects"
            title="All projects"
            onClick={() => go({ view: "projects" })}
          >
            <Icon n="back" />
          </button>
          <Icon n="inbox" />
          <h2 className="fname">Archived</h2>
          <span className="grow" />
          <button
            className={"btn sm" + (selecting ? " primary" : "")}
            onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
          >
            <Icon n="check" />
            {selecting ? "Done" : "Select"}
          </button>
        </div>
      )}
      {action && (
        <FolderDialog
          action={action}
          tree={tree}
          current={folder}
          close={() => setAction(null)}
          submit={(to, name) => fileItems(action, to, name)}
        />
      )}
      {folder && (
        <nav className="folder-trail" aria-label="Folder path">
          <button
            className={over === "top" ? "dropover" : ""}
            onClick={() => openFolder(null)}
            {...dropTarget("top", null)}
          >
            Projects
          </button>
          {tree.path(parent).map((f) => (
            <button
              key={f.id}
              className={over === f.id ? "dropover" : ""}
              onClick={() => openFolder(f.id)}
              {...dropTarget(f.id, f.id)}
            >
              {" "}
              / {f.name}
            </button>
          ))}
          <span aria-current="page"> / {here?.name}</span>
        </nav>
      )}
      {folder && (
        <div className="fhead">
          <button
            className="iconbtn"
            aria-label="Up one folder"
            title={tree.label(parent)}
            onClick={() => openFolder(parent)}
            {...dropTarget(parent || "top", parent)}
          >
            <Icon n="back" />
          </button>
          <Icon
            n={
              here?.kind === "persona"
                ? "user"
                : here?.kind === "tests"
                  ? "wand"
                  : here?.kind === "unassigned"
                    ? "inbox"
                    : "folder"
            }
          />
          {renaming === "folder" && here && !system ? (
            <NameInput value={here.name} onDone={renameFolder} label="Folder name" />
          ) : (
            <h2
              className="fname"
              title={system ? (here?.kind === "persona" ? "persona (rename it in Personas)" : undefined) : "Rename"}
              onClick={() => !system && setRenaming("folder")}
            >
              {here?.name ?? "…"}
            </h2>
          )}
          <div className="grow" />
          {confirmDel ? (
            <span className="btnrow">
              Move contents to {tree.label(parent)}?
              <button className="btn sm danger" onClick={deleteFolder}>
                Delete folder
              </button>
              <button className="btn sm" onClick={() => setConfirmDel(false)}>
                Keep
              </button>
            </span>
          ) : (
            <>
              {features.ai && !!videos.length && !selecting && (
                <button className="btn sm primary" onClick={() => setVariations(sel.size === 1 ? [...sel][0] : "")}>
                  <Icon n="sparkle" />
                  Variations
                </button>
              )}
              {features.similar && !!shown?.length && (!selecting || sel.size > 1) && (
                <button
                  className="btn sm"
                  disabled={checking}
                  title="Are these videos too alike? Compares the newest final render of each video (or the selected videos)"
                  onClick={checkUnique}
                >
                  {checking ? <span className="spin" /> : <Icon n="check" />}
                  {selecting ? `Check ${sel.size} for uniqueness` : "Check uniqueness"}
                </button>
              )}
              {here && !system && (
                <button className="btn sm" onClick={() => setAction({ kind: "folder", item: here })}>
                  Move folder…
                </button>
              )}
              {!system && (
                <button className="btn sm" onClick={() => setRenaming("folder")}>
                  Rename
                </button>
              )}
              {!system && (
                <button
                  className="iconbtn"
                  aria-label="Delete folder"
                  title="Delete folder and move contents up one level"
                  onClick={() => setConfirmDel(true)}
                >
                  <Icon n="trash" />
                </button>
              )}
            </>
          )}
        </div>
      )}
      {!archived && (
        <section className="browse-create" aria-label="New video">
          <label>
            New video
            <input
              placeholder="Video name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !busy && create()}
            />
          </label>
          <div className="seg" role="group" aria-label="Video format">
            {(["9:16", "1:1", "4:5", "16:9"] as const).map((f) => (
              <button key={f} aria-pressed={format === f} onClick={() => setFormat(f)}>
                {f}
              </button>
            ))}
          </div>
          <button className="btn primary" disabled={busy} onClick={create}>
            <Icon n="plus" />
            Create video
          </button>
          <button className="btn" onClick={() => setAction({ kind: "create" })}>
            <Icon n="folder" />
            New folder
          </button>
        </section>
      )}
      <BrowseBar
        title={archived ? "Archived media" : folder ? "Folder contents" : "Projects"}
        count={shown ? shown.length + (archived ? 0 : children.length) : undefined}
        query={query}
        change={changeSearch}
        hint={archived ? "Search archived media" : "Search this folder"}
      >
        {!!roots.length && !selecting && (
          <button className="btn sm" onClick={() => showFamily("")}>
            <Icon n="flow" />
            Video tree
          </button>
        )}
        {!folder && !archived && archivedList.length > 0 && (
          <button className="btn sm" onClick={() => go({ view: "projects", archived: true })}>
            <Icon n="inbox" />
            Archived ({archivedList.length})
          </button>
        )}
        {!archived && (
          <button
            className={"btn sm" + (selecting ? " primary" : "")}
            onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
          >
            <Icon n="check" />
            {selecting ? "Done" : "Select media"}
          </button>
        )}
      </BrowseBar>
      {!!inFolder?.length && (
        <div className="seg media-kind" role="group" aria-label="Media type">
          {(["all", "video", "slideshow"] as const).map((type) => (
            <button
              key={type}
              aria-pressed={media === type}
              onClick={() => {
                setMedia(type);
                changeSearch(query);
              }}
            >
              {type === "all" ? "All" : type === "video" ? "Videos" : "Slideshows"}{" "}
              {matched?.filter((p) => type === "all" || (p.media_type ?? "video") === type).length}
            </button>
          ))}
        </div>
      )}
      {media !== "all" && !shown?.length && (
        <div className="empty">
          No matching {media === "video" ? "videos" : "slideshows"}.{" "}
          <button
            className="linkbtn"
            onClick={() => {
              setMedia("all");
              changeSearch("");
            }}
          >
            Show all
          </button>
        </div>
      )}
      {media === "all" && query.trim() && shown && !shown.length && (archived || !children.length) && (
        <NoMatches clear={() => changeSearch("")} />
      )}
      {!archived &&
        sections.map((sec) => (
          <section key={sec.title} aria-label={sec.title || "Folders"}>
            {sec.title && (
              <h3 className="browse-section">
                {sec.title} · {sec.items.length}
              </h3>
            )}
            <div className="folder-grid">
              {sec.items.map((f) => {
                const subfolders = tree.children.get(f.id)?.length || 0;
                const inside = (live || []).filter((p) => p.folder_id === f.id);
                const all = new Set(subtree(f.id));
                const deep = (live || []).filter((p) => p.folder_id && all.has(p.folder_id));
                const slideCount = deep.filter((p) => p.media_type === "slideshow").length;
                const videoCount = deep.length - slideCount;
                const posters = inside.filter((p) => p.last_render?.poster || p.draft_poster).slice(0, 4);
                const face = f.kind === "persona" && f.persona_id != null ? faces.get(f.persona_id) : undefined;
                const exported = deep.filter((p) => statusOf(p) === "exported").length,
                  posted = deep.filter((p) => statusOf(p) === "posted").length;
                const sys = isSystem(f);
                return (
                  <div className={"pcardwrap" + (dragId === f.id ? " dragging" : "")} key={f.id}>
                    <button
                      draggable={!sys}
                      onDragStart={(e) => {
                        setDragId(f.id);
                        e.dataTransfer.setData("text/x-folder", f.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setOver(null);
                      }}
                      className={"dcard fcard" + (over === f.id ? " dropover" : "") + (f.kind ? " k-" + f.kind : "")}
                      onClick={() => go({ view: "projects", folder: f.id })}
                      {...dropTarget(f.id, f.id)}
                    >
                      <span className="thumbbox pthumb fthumb">
                        {face ? (
                          <img className="face" src={face} alt="" loading="lazy" />
                        ) : posters.length ? (
                          <span className={"mosaic n" + posters.length}>
                            {posters.map((p) => (
                              <ProjectPoster key={p.id} project={p} />
                            ))}
                          </span>
                        ) : (
                          <Icon
                            n={
                              f.kind === "persona"
                                ? "user"
                                : f.kind === "tests"
                                  ? "wand"
                                  : f.kind === "unassigned"
                                    ? "inbox"
                                    : "folder"
                            }
                          />
                        )}
                      </span>
                      <span className="dmeta">
                        <span className="dname">
                          <Icon n="folder" className="ico fico" />
                          {f.name}
                        </span>
                        <span className="drow">
                          {subfolders > 0 && (
                            <span>
                              {subfolders} {f.kind === "persona" ? "session" : "folder"}
                              {subfolders === 1 ? "" : "s"}
                            </span>
                          )}
                          {(videoCount > 0 || (!subfolders && !slideCount)) && (
                            <span>
                              {videoCount} video{videoCount === 1 ? "" : "s"}
                            </span>
                          )}
                          {slideCount > 0 && (
                            <span>
                              {slideCount} slideshow{slideCount === 1 ? "" : "s"}
                            </span>
                          )}
                        </span>
                        {(exported > 0 || posted > 0) && (
                          <span className="drow">
                            {exported > 0 && <span className="chip st-exported">{exported} exported</span>}
                            {posted > 0 && <span className="chip pass">{posted} posted</span>}
                          </span>
                        )}
                      </span>
                    </button>
                    {!sys && (
                      <button
                        className="iconbtn pmore"
                        aria-label={"Move " + f.name}
                        title="Move folder"
                        onClick={() => setAction({ kind: "folder", item: f })}
                      >
                        <Icon n="folder" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      {!archived && children.length > 0 && !!shown?.length && (
        <h3 className="browse-section">
          {folder ? "Media" : "Not filed"} · {shown.length}
        </h3>
      )}
      <div className="deckgrid video-grid">
        {shown === null ? (
          <div className="empty">
            <span className="spin" />
          </div>
        ) : (
          shown.map((p, idx) => (
            <div
              key={p.id}
              className={
                "pcardwrap" +
                (dragId === p.id ? " dragging" : "") +
                (selecting ? " selecting" : "") +
                (sel.has(p.id) ? " picked" : "")
              }
            >
              <div
                className="dcard"
                role="link"
                tabIndex={0}
                aria-label={p.name}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && renaming !== p.id && e.target === e.currentTarget)
                    selecting ? pick(idx, e.shiftKey) : go({ view: "project", id: p.id });
                }}
                draggable={renaming !== p.id}
                onDragStart={(e) => {
                  setDragId(p.id);
                  e.dataTransfer.setData("text/x-project", p.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setOver(null);
                }}
                onClick={(e) => {
                  if (selecting) pick(idx, e.shiftKey);
                  else if (renaming !== p.id) go({ view: "project", id: p.id });
                }}
                aria-pressed={selecting ? sel.has(p.id) : undefined}
              >
                {selecting && (
                  <span className="pcheck" aria-hidden="true">
                    {sel.has(p.id) && <Icon n="check" />}
                  </span>
                )}
                <span className="thumbbox pthumb">
                  <ProjectPoster project={p} />
                </span>
                <span className="dmeta">
                  {renaming === p.id ? (
                    <NameInput value={p.name} onDone={(n) => renameProject(p, n)} label="Project name" />
                  ) : (
                    <span className="dname">{p.name}</span>
                  )}
                  <span className="drow">
                    <span
                      className={"chip st-" + statusOf(p) + (statusOf(p) === "posted" ? " pass" : "")}
                      title={STATUS_HINT[statusOf(p)]}
                    >
                      {STATUS[statusOf(p)]}
                    </span>
                    <span className="chip">
                      {p.media_type === "slideshow" ? "Slideshow · 4:5 + 9:16" : "Video · " + p.format}
                    </span>
                    <span>
                      {p.scenes} {p.media_type === "slideshow" ? "slide" : "scene"}
                      {p.scenes === 1 ? "" : "s"}
                    </span>
                    {p.last_render?.result?.duration ? <span>· {fmtDur(p.last_render.result.duration)}</span> : null}
                    {p.last_render?.similar && (
                      <span
                        className={"chip " + (p.last_render.similar.result === "FLAG" ? "fail" : "pass")}
                        title={
                          `Uniqueness grade ${p.last_render.similar.grade.toFixed(2)}` +
                          (p.last_render.similar.reason ? `: ${p.last_render.similar.reason}` : "")
                        }
                      >
                        {p.last_render.similar.result === "FLAG" ? "Same as other" : "Unique"}
                      </span>
                    )}
                  </span>
                  <span className="drow">
                    {ago(p.updated_at)} · {p.updated_by}
                  </span>
                  {!selecting && (p.source_id || lineage.children.has(p.id)) && (
                    <button
                      className="vt-tag"
                      style={familyStyle(lineage, p.id)}
                      title={"Show video tree for " + p.name}
                      onClick={(e) => {
                        e.stopPropagation();
                        showFamily(p.id);
                      }}
                    >
                      <Icon n="flow" />
                      <span>
                        {p.source_id
                          ? "From " + (lineage.byId.get(p.source_id)?.name ?? "unavailable source")
                          : "Original · " + lineage.children.get(p.id)!.length + " derived"}
                      </span>
                    </button>
                  )}
                </span>
              </div>
              {!selecting && (
                <button
                  className="iconbtn pmore"
                  aria-expanded={menu === p.id}
                  aria-label={`More for ${p.name}`}
                  title="Rename, duplicate, move"
                  onClick={(e) => {
                    const anchor = e.currentTarget.getBoundingClientRect();
                    e.currentTarget.parentElement?.classList.toggle("menu-left", anchor.right < 220);
                    e.currentTarget.parentElement?.classList.toggle(
                      "menu-up",
                      anchor.bottom > window.innerHeight - 300 && anchor.top > 300,
                    );
                    setMenu(menu === p.id ? null : p.id);
                  }}
                >
                  <Icon n="more" />
                </button>
              )}
              {menu === p.id && (
                <div className="menu pmenu" role="menu">
                  <button
                    role="menuitem"
                    onClick={() => {
                      setMenu(null);
                      setRenaming(p.id);
                    }}
                  >
                    <Icon n="type" />
                    Rename
                  </button>
                  <button role="menuitem" onClick={() => duplicate(p)}>
                    <Icon n="copy" />
                    Duplicate
                  </button>
                  {p.media_type !== "slideshow" && (
                    <>
                      {!archived && <ConvertButton id={p.id} menu revision={async () => p.rev} />}
                      {features.ai && folder && !archived && (
                        <button
                          role="menuitem"
                          onClick={() => {
                            setMenu(null);
                            setVariations(p.id);
                          }}
                        >
                          <Icon n="film" />
                          Variations…
                        </button>
                      )}
                      {features.video && features.ai && (
                        <button role="menuitem" onClick={() => go({ view: "hooks", id: p.id })}>
                          <Icon n="sparkle" />
                          Create hooks…
                        </button>
                      )}
                      {features.video && (
                        <button
                          role="menuitem"
                          onClick={() => {
                            setMenu(null);
                            setPersonaFor(p);
                          }}
                          title="Remake the video with a persona or another look (same script, prompt and edits)"
                        >
                          <Icon n="user" />
                          New persona…
                        </button>
                      )}
                    </>
                  )}
                  {archived ? (
                    <button role="menuitem" onClick={() => archive(p, false)}>
                      <Icon n="undo" />
                      Restore
                    </button>
                  ) : (
                    <button role="menuitem" onClick={() => archive(p, true)}>
                      <Icon n="inbox" />
                      Archive
                    </button>
                  )}
                  {!archived && (
                    <>
                      <hr />
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenu(null);
                          setAction({ kind: "videos", items: [p] });
                        }}
                      >
                        <Icon n="folder" />
                        Move to…
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
      {selecting && (
        <div className="selbar">
          <b>{sel.size} selected</b>
          <button className="btn sm" onClick={() => setSel(new Set((shown || []).map((p) => p.id)))}>
            Select all
          </button>
          {sel.size > 0 && (
            <button className="btn sm" onClick={() => setSel(new Set())}>
              Clear
            </button>
          )}
          <div className="grow" />
          {!archived && (
            <button
              className="btn sm"
              disabled={!sel.size}
              onClick={() => setAction({ kind: "videos", items: (shown || []).filter((p) => sel.has(p.id)) })}
            >
              <Icon n="folder" />
              Move to…
            </button>
          )}
          {features.ai && folder && !archived && !selectedSlides && (
            <button
              className="btn sm"
              disabled={!sel.size}
              onClick={() => setBatch((shown || []).filter((p) => sel.has(p.id)))}
            >
              <Icon n="flow" />
              Create variations
            </button>
          )}
          {features.ai && folder && !archived && !selectedSlides && (
            <button
              className="btn sm primary"
              disabled={!sel.size}
              onClick={() => setInPlace((shown || []).filter((p) => sel.has(p.id)))}
            >
              <Icon n="sparkle" />
              Vary in place
            </button>
          )}
          {features.publisher && (
            <button className="btn sm primary" disabled={!sel.size} onClick={() => setBulk(true)}>
              <Icon n="send" />
              Send to publisher…
            </button>
          )}
          <button className="btn sm" onClick={stopSelecting}>
            Done
          </button>
        </div>
      )}
      {folder && batch && (
        <BatchVariations
          folder={folder}
          projects={batch}
          close={(changed) => {
            setBatch(null);
            if (changed) {
              stopSelecting();
              load();
            }
          }}
        />
      )}
      {folder && inPlace && (
        <VarySelected
          folder={folder}
          projects={inPlace}
          close={(applied) => {
            setInPlace(null);
            if (applied) {
              stopSelecting();
              load();
            }
          }}
        />
      )}
      {folder && shown && variations !== null && (
        <Variations
          folder={folder}
          projects={videos}
          initial={variations}
          close={() => {
            setVariations(null);
            stopSelecting();
            load();
          }}
        />
      )}
      {bulk && (
        <BulkPublishDialog
          projects={(list || []).filter((p) => sel.has(p.id))}
          onClose={() => {
            setBulk(false);
            stopSelecting();
            load();
          }}
        />
      )}
      {personaFor && (
        <AvatarPicker
          onClose={() => setPersonaFor(null)}
          onPickPersona={(p, outfit) => newPersona(personaFor, { personaId: p.id, outfit })}
          onPickSaved={(a) => newPersona(personaFor, { avatarId: a.id })}
          onPick={(a) => newPersona(personaFor, { avatar: a.id })}
        />
      )}
      {media === "all" && !query && shown && !shown.length && archived && (
        <div className="empty">
          <b>Nothing archived</b>Archive a project with its ⋯ menu to hide it from Projects.
        </div>
      )}
      {media === "all" &&
        !query &&
        shown &&
        folders &&
        !children.length &&
        !shown.length &&
        !archived &&
        (folder ? (
          <div className="empty">
            <b>This folder is empty</b>Create a video above, or move projects here with their ⋯ menu (or drag them onto
            the folder).
          </div>
        ) : (
          !folders?.length && (
            <div className="empty">
              <b>No videos yet</b>Create one above. Upload clips and backgrounds in the Library or straight from the
              editor.
            </div>
          )
        ))}
    </div>
  );
}
const STATUS = { draft: "Draft", exported: "Exported", posted: "Posted" } as const;
const STATUS_HINT = {
  draft: "No final export yet",
  exported: "Final export made or sent to the publisher",
  posted: "Posted",
} as const;
const isSystem = (f: Folder) => f.kind === "persona" || f.kind === "unassigned" || f.kind === "tests";
const RANK = { persona: 0, unassigned: 1, tests: 2 } as Record<string, number>;
function folderOrder(a: Folder, b: Folder) {
  return (
    (RANK[a.kind || ""] ?? 3) - (RANK[b.kind || ""] ?? 3) ||
    (a.kind === "session" && b.kind === "session" ? (b.created_at || 0) - (a.created_at || 0) : 0) ||
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
}
function NameInput({ value, onDone, label }: { value: string; onDone: (v: string) => void; label: string }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (x: string) => {
    if (!done.current) {
      done.current = true;
      onDone(x);
    }
  };
  return (
    <input
      className="nameedit"
      aria-label={label}
      autoFocus
      value={v}
      onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.target.select()}
      onBlur={() => finish(v)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(v);
        if (e.key === "Escape") finish(value);
      }}
    />
  );
}
