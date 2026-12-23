import { Looks, WardrobeEditor } from "./Wardrobe";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import "./persona.css";
import { parseWardrobe, type Outfit } from "../lib/wardrobe";
import { useEffect, useRef, useState } from "react";
import { api, type Persona, type PersonaDirectory } from "../lib/api";
import { CameraRoll, PhotoViewer } from "./CameraRoll";
import { matches } from "./Browse";
import "../planner.css";
export function usePersonas() {
  const [looks, setLooks] = useState<PersonaDirectory["avatars"]>([]);
  const [people, setPeople] = useState<Persona[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const load = () =>
      api
        .personas()
        .then(({ personas, avatars }) => {
          if (active) {
            setLooks(avatars);
            setPeople(personas);
            setError("");
          }
        })
        .catch((e) => {
          if (active) {
            setPeople(undefined);
            setError(e.message);
          }
        });
    load();
    window.addEventListener("focus", load);
    window.addEventListener("personas-changed", load);
    return () => {
      active = false;
      window.removeEventListener("personas-changed", load);
      window.removeEventListener("focus", load);
    };
  }, []);
  return { people, error, looks };
}
export function selectedPersona(people: Persona[] | undefined, id?: number | null, look?: string | null) {
  return people?.find((p) => (id ? p.id === id : p.avatars.some((a) => a.id === look)));
}
export function unlinkedLooks<
  T extends {
    id: string;
  },
>(people: Persona[] | undefined, looks: T[] | null | undefined) {
  if (!people || !looks) return undefined;
  return looks.filter((a) => !people.some((p) => p.avatars.some((x) => x.id === a.id)));
}
type Pick = (p: Persona, outfit: Outfit | null) => void;
export function PersonaCard({
  person,
  pick,
  edit,
  value,
  wear,
  locked,
}: {
  edit?: () => void;
  person: Persona;
  pick?: Pick;
  value?: Outfit | null;
  wear?: (o: Outfit | null) => void;
  locked?: boolean;
}) {
  const prompts = Object.entries(person.prompts).filter(([, text]) => text?.trim());
  return (
    <article className="persona-card">
      <div className="btnrow">
        <b className="grow">{person.name}</b>
        {edit && (
          <button className="linkbtn" onClick={edit}>
            Edit
          </button>
        )}
      </div>
      <Looks person={person} value={value} locked={locked} wear={pick ? (o) => pick(person, o) : wear} />
      {person.backstory && (
        <details>
          <summary>Backstory</summary>
          <div>{person.backstory}</div>
        </details>
      )}
      {!!person.albums?.length && (
        <details>
          <summary>Camera roll · {person.albums.length} albums</summary>
          {person.albums.map((a) => (
            <div key={a.id}>
              {a.title} · {a.photos.length} photos
            </div>
          ))}
        </details>
      )}
      {prompts.length ? (
        prompts.map(([key, text]) => (
          <details key={key}>
            <summary>{key === "videoPrompt" ? "Video prompt" : key}</summary>
            <div>{text}</div>
          </details>
        ))
      ) : (
        <small>No prompts</small>
      )}
    </article>
  );
}
function looksLabel(p: Persona | null) {
  const n = Number(!!p?.photos.length) + (p?.outfits?.length ?? 0);
  return n + (n === 1 ? " look" : " looks");
}
const sections = [
  ["Profile", "user"],
  ["Wardrobe", "hanger"],
  ["Direction", "film"],
  ["Camera roll", "images"],
] as const;
type Section = (typeof sections)[number][0];
function PersonaForm({
  person,
  directory,
  close,
  initial,
}: {
  person: Persona | null;
  directory: ReturnType<typeof usePersonas>;
  close: () => void;
  initial: Section;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, open] = useState(initial);
  const [name, rename] = useState(person?.name || "");
  const [niche, describe] = useState(person?.niche || "");
  const [photos, add] = useState<File[]>([]);
  const [removed, remove] = useState<string[]>([]);
  const [previews, show] = useState<string[]>([]);
  const [dirty, mark] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const kept = (person?.photos || []).filter((p) => !removed.includes(String(p.id)));
  const [view, enlarge] = useState<number | null>(null);
  const saved = person?.photos || [];
  const gallery = [...saved, ...previews.map((url) => ({ url }))];
  const portrait = kept[0]?.url || previews[0];
  const looks = directory.looks.filter((a) => !a.persona_id || a.persona_id === person?.id);
  const dismiss = () => {
    if (!busy && !uploading && (!dirty || confirm("Discard unsaved persona changes?"))) close();
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const links = photos.map((file) => URL.createObjectURL(file));
    show(links);
    return () => links.forEach((link) => URL.revokeObjectURL(link));
  }, [photos]);
  return createPortal(
    <dialog
      ref={dialog}
      className="persona-studio"
      aria-label={person ? "Edit persona" : "New persona"}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <form
        className="persona-form"
        noValidate
        onChange={() => mark(true)}
        onSubmit={async (e) => {
          e.preventDefault();
          if (uploading || busy) return;
          const data = new FormData(e.currentTarget);
          if (!name.trim() || photos.length + kept.length > 10) {
            open("Profile");
            setError(!name.trim() ? "Enter a name." : "Choose up to 10 default photos.");
            return;
          }
          try {
            parseWardrobe(JSON.parse(String(data.get("wardrobe"))));
          } catch (err) {
            open("Wardrobe");
            setError((err as Error).message);
            return;
          }
          for (const file of photos) data.append("photo", file);
          if (person) data.set("rev", String(person.rev));
          setBusy(true);
          try {
            const result = await fetch("/api/personas" + (person ? "/" + person.id : ""), {
              method: person ? "PATCH" : "POST",
              body: data,
            });
            const reply = await result.json();
            if (!result.ok) throw Error(reply.error || "Could not save persona");
            window.dispatchEvent(new Event("personas-changed"));
            close();
          } catch (e) {
            setError((e as Error).message);
            setBusy(false);
          }
        }}
      >
        <aside>
          <div className="studio-portrait">
            {portrait ? (
              <button
                className="photo-zoom"
                type="button"
                aria-label="Enlarge portrait"
                onClick={() => enlarge(gallery.findIndex((p) => p.url === portrait))}
              >
                <img src={portrait} alt="" />
              </button>
            ) : (
              <Icon n="user" />
            )}
            <div>
              <strong>{name.trim() || "New persona"}</strong>
              {niche && <span>{niche}</span>}
            </div>
          </div>
          <nav aria-label="Persona sections">
            {sections.map(([key, icon]) => (
              <button key={key} type="button" aria-pressed={section === key} onClick={() => open(key)}>
                <Icon n={icon} />
                {key}
              </button>
            ))}
          </nav>
        </aside>
        {view !== null && gallery[view] && (
          <PhotoViewer
            title={(name || "Persona") + " · References"}
            photos={gallery}
            index={view}
            move={enlarge}
            close={() => enlarge(null)}
          />
        )}
        <header>
          <div>
            <small>{person ? "Edit persona" : "New persona"}</small>
            <h2>{section}</h2>
          </div>
          <button
            type="button"
            className="iconbtn"
            aria-label="Close persona editor"
            disabled={busy || uploading}
            onClick={dismiss}
          >
            <Icon n="x" />
          </button>
        </header>
        <div className="studio-pane" hidden={section !== "Profile"}>
          <div className="studio-pair">
            <label>
              Name
              <input
                name="name"
                required
                maxLength={120}
                value={name}
                onChange={(e) => rename(e.target.value)}
                placeholder="Persona name"
              />
            </label>
            <label>
              Niche
              <input
                name="niche"
                value={niche}
                onChange={(e) => describe(e.target.value)}
                placeholder="Cooking, travel, fitness…"
              />
            </label>
          </div>
          <div>
            <div className="btnrow">
              <b className="grow">Default photos</b>
              <small>{kept.length + photos.length} / 10</small>
            </div>
            <small>The default look: these photos are used together. Put other outfits in Wardrobe.</small>
          </div>
          <div className="studio-gallery">
            {gallery.map((ph, i) => (
              <div className="studio-reference" key={ph.url}>
                <button
                  type="button"
                  className="photo-zoom"
                  aria-label={"Enlarge reference " + (i + 1)}
                  onClick={() => enlarge(i)}
                >
                  <img src={ph.url} alt={"Reference " + (i + 1)} />
                </button>
                {i < saved.length ? (
                  <input
                    type="checkbox"
                    name="keep"
                    value={saved[i].id}
                    defaultChecked
                    aria-label={"Keep photo " + (i + 1)}
                    onChange={(e) => {
                      const id = String(saved[i].id);
                      remove(e.target.checked ? removed.filter((key) => key !== id) : [...removed, id]);
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="remove-reference"
                    aria-label={"Remove new photo " + (i + 1)}
                    onClick={() => add(photos.filter((_, index) => index !== i - saved.length))}
                  >
                    <Icon n="x" />
                  </button>
                )}
              </div>
            ))}
            <label className="studio-upload">
              <Icon n="plus" />
              Add photos
              <input
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  add([...photos, ...Array.from(e.target.files || [])]);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          <button type="button" className="studio-shortcut" onClick={() => open("Wardrobe")}>
            <Icon n="hanger" />
            <b>Wardrobe</b>
            <span>{looksLabel(person)}</span>
            <Icon n="chev" />
          </button>
          {!!looks.length && (
            <details>
              <summary>Linked looks · {person?.avatars.length || 0}</summary>
              {looks.map((a) => (
                <label key={a.id}>
                  <input type="checkbox" name="look" value={a.id} defaultChecked={a.persona_id === person?.id} />{" "}
                  {a.name}
                </label>
              ))}
            </details>
          )}
        </div>
        <div className="studio-pane" hidden={section !== "Wardrobe"}>
          <WardrobeEditor
            changed={() => mark(true)}
            person={person}
            portrait={portrait}
            openDefault={() => open("Profile")}
            busy={uploading || busy}
            block={setUploading}
          />
        </div>
        <div className="studio-pane" hidden={section !== "Direction"}>
          <label>
            Video prompt<small>How should this person speak, move and appear on camera?</small>
            <textarea rows={6} name="videoPrompt" defaultValue={person?.prompts.videoPrompt} />
          </label>
          <label>
            Backstory<small>Personal details for the script writer and Hook Creator.</small>
            <textarea rows={5} name="backstory" maxLength={3000} defaultValue={person?.backstory || ""} />
          </label>
          <label>
            Notes
            <textarea rows={3} name="notes" defaultValue={person?.notes || ""} />
          </label>
        </div>
        <div className="studio-pane" hidden={section !== "Camera roll"}>
          <CameraRoll person={person} uploading={uploading} setUploading={setUploading} />
        </div>
        <footer>
          {error && <span role="alert">{error}</span>}
          <button className="btn" type="button" disabled={busy || uploading} onClick={dismiss}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || uploading}>
            {busy ? "Saving…" : "Save persona"}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}
export function PersonaList({
  directory,
  query,
  pick,
}: {
  directory: ReturnType<typeof usePersonas>;
  query: string;
  pick?: Pick;
}) {
  const { people, error } = directory;
  const [editing, edit] = useState<Persona | null>();
  const [viewer, view] = useState<{
    person: Persona;
    index: number;
  }>();
  const [initial, start] = useState<Section>("Profile");
  const visible = people?.filter((p) =>
    matches(
      query,
      p.name,
      p.niche,
      p.backstory,
      ...(p.outfits ?? []).map((o) => o.name),
      ...(p.albums ?? []).map((a) => a.title),
      ...Object.values(p.prompts),
    ),
  );
  return (
    <section className="persona-directory">
      <div className="btnrow">
        <b className="grow">Personas</b>
        <button
          className="btn sm"
          disabled={!people || editing !== undefined}
          onClick={() => {
            start("Profile");
            edit(null);
          }}
        >
          + New persona
        </button>
      </div>
      {viewer && (
        <PhotoViewer
          title={viewer.person.name + " · References"}
          photos={viewer.person.photos}
          index={viewer.index}
          move={(index) => view({ ...viewer, index })}
          close={() => view(undefined)}
        />
      )}
      {editing !== undefined && (
        <PersonaForm initial={initial} person={editing} directory={directory} close={() => edit(undefined)} />
      )}
      {error ? (
        <div className="note bad">{error}</div>
      ) : !visible ? (
        <span className="spin" />
      ) : visible.length ? (
        <div className={pick ? "persona-grid" : "persona-catalog"}>
          {visible.map((p) =>
            !pick ? (
              <article className="persona-cover" key={p.id}>
                <div className="cover-images">
                  {p.photos.length ? (
                    p.photos.slice(0, 3).map((ph, index) => (
                      <button
                        type="button"
                        className="photo-zoom"
                        key={ph.id}
                        aria-label={`Enlarge ${p.name} reference ${index + 1}`}
                        onClick={() => view({ person: p, index })}
                      >
                        <img src={ph.url} loading="lazy" alt="" />
                      </button>
                    ))
                  ) : (
                    <Icon n="user" />
                  )}
                </div>
                <button
                  className="cover-edit"
                  onClick={() => {
                    start("Profile");
                    edit(p);
                  }}
                >
                  <div>
                    <strong>{p.name}</strong>
                    <span>Edit persona</span>
                  </div>
                  <small>
                    {p.niche || "No niche"} · {p.photos.length} photos
                  </small>
                </button>
                <button
                  className="cover-wardrobe"
                  onClick={() => {
                    start("Wardrobe");
                    edit(p);
                  }}
                >
                  <Icon n="hanger" />
                  Wardrobe <span>{looksLabel(p)}</span>
                  <Icon n="chev" />
                </button>
              </article>
            ) : (
              <PersonaCard key={p.id} person={p} pick={pick} edit={editing === undefined ? () => edit(p) : undefined} />
            ),
          )}
        </div>
      ) : (
        <small>{query ? "No matching personas" : "No personas yet"}</small>
      )}
    </section>
  );
}
