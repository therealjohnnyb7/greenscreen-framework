import { usePersonas, PersonaList, PersonaCard, selectedPersona, unlinkedLooks } from "./Persona";
import { matches } from "./Browse";
import { useEffect, useRef, useState } from "react";
import { useApp } from "../App";
import { Icon } from "../icons";
import { ago, api, MAX_AVATAR_PHOTOS, type Avatar } from "../lib/api";
import { AssetTile, Uploader, useAssets } from "./Library";
import "../planner.css";
const photoSrc = (p: Avatar["photo"][number]) => p.thumb || p.image || p.url;
export function AvatarsView() {
  const { go, toast } = useApp();
  const directory = usePersonas();
  const [query, search] = useState("");
  const [list, setList] = useState<Avatar[] | null>(null);
  useEffect(() => {
    api
      .avatars()
      .then(setList)
      .catch((e) => toast(e.message));
  }, [toast]);
  const visible = unlinkedLooks(directory.people, list)?.filter((a) => matches(query, a.name, a.note, a.videoPrompt));
  return (
    <div className="pad browse-page">
      <input
        type="search"
        className="browse-search"
        aria-label="Search personas"
        placeholder="Search personas"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <PersonaList directory={directory} query={query} />
      {!!visible?.length && (
        <>
          <section className="persona-directory">
            <b>Unlinked looks · {visible.length}</b>
            <div className="muted">
              Looks that no persona uses. To use one as a persona, link it in the persona editor.
            </div>
          </section>
          <div className="deckgrid avatar-grid">
            {visible.map((a) => (
              <button key={a.id} className="avcard" onClick={() => go({ view: "avatar", id: a.id })}>
                <div className="avcover">
                  {a.photo[0] ? <img loading="lazy" src={photoSrc(a.photo[0])} alt="" /> : <Icon n="user" />}
                </div>
                <div className="avmeta">
                  <b>{a.name}</b>
                  <span className="muted">
                    {a.photos.length} photo{a.photos.length === 1 ? "" : "s"} · {ago(a.updated_at)}
                  </span>
                  {a.note && <span className="avnote">{a.note}</span>}
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
export function AvatarEditor({ id }: { id: string }) {
  const { go, toast } = useApp();
  const directory = usePersonas();
  const [av, setAv] = useState<Avatar | null>(null);
  const [name, setName] = useState("");
  const [videoPrompt, setVideoPrompt] = useState("");
  const [note, setNote] = useState("");
  const [picking, setPicking] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const photos = useRef<string[]>([]);
  const show = (a: Avatar) => {
    photos.current = a.photos;
    setAv(a);
  };
  useEffect(() => {
    api
      .avatar(id)
      .then((a) => {
        show(a);
        setName(a.name);
        setNote(a.note);
        setVideoPrompt(a.videoPrompt);
      })
      .catch((e) => toast(e.message));
  }, [id, toast]);
  const patch = async (b: { name?: string; note?: string; videoPrompt?: string; photos?: string[] }) => {
    if (b.photos) photos.current = b.photos;
    try {
      show(await api.patchAvatar(id, b));
    } catch (e) {
      toast((e as Error).message);
      api
        .avatar(id)
        .then(show)
        .catch(() => {});
    }
  };
  const pending = useRef<Partial<Pick<Avatar, "name" | "note" | "videoPrompt">>>({});
  const flush = () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    const changes = pending.current;
    pending.current = {};
    void patch(changes);
  };
  const later = (changes: typeof pending.current) => {
    Object.assign(pending.current, changes);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 600);
  };
  useEffect(() => flush, [id]);
  if (!av)
    return (
      <div className="pad">
        <span className="spin" />
      </div>
    );
  const linked = selectedPersona(directory.people, null, id);
  const full = av.photos.length >= MAX_AVATAR_PHOTOS;
  const addPhotos = (ids: string[]) => {
    const cur = photos.current;
    const next = [...cur, ...ids.filter((x) => !cur.includes(x))];
    if (next.length > MAX_AVATAR_PHOTOS) toast(`Up to ${MAX_AVATAR_PHOTOS} photos: the extra ones were left out.`);
    patch({ photos: next.slice(0, MAX_AVATAR_PHOTOS) });
  };
  const setPhotos = (photos: string[]) => patch({ photos });
  const remove = async () => {
    try {
      await api.deleteAvatar(id);
      go({ view: "avatars" });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div className="pad avedit">
      <div className="pl-head">
        <button className="iconbtn" aria-label="Back to avatars" onClick={() => go({ view: "avatars" })}>
          <Icon n="back" />
        </button>
        <input
          className="edname"
          value={name}
          aria-label="Avatar name"
          placeholder="Name"
          onChange={(e) => {
            setName(e.target.value);
            if (e.target.value.trim()) later({ name: e.target.value });
          }}
        />
        <div className="grow" />
        {confirmDel ? (
          <span className="btnrow">
            <button className="btn sm danger" onClick={remove}>
              Delete avatar
            </button>
            <button className="btn sm" onClick={() => setConfirmDel(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button
            className="iconbtn"
            aria-label="Delete avatar"
            title="Delete avatar (photos stay in the library)"
            onClick={() => setConfirmDel(true)}
          >
            <Icon n="trash" />
          </button>
        )}
      </div>

      <p className="muted">
        These edits change the look only. Edit persona details in Personas. Linked looks use persona photos and video
        prompt for generation.
      </p>
      {directory.error && <div className="note bad">{directory.error}</div>}
      {linked && <PersonaCard person={linked} />}
      <div className="av-layout">
        <div className="psec">
          <h3>
            Photos
            <span className="grow" />
            <span className="pl-count">
              {av.photos.length} / {MAX_AVATAR_PHOTOS}
            </span>
          </h3>
          <span className="muted">The same person, different angles and light. The first photo is the main one.</span>
          <div className="avphotos">
            {av.photo.map((p, i) => (
              <figure key={p.id} className={i === 0 ? "main" : ""}>
                <img src={photoSrc(p)} alt={p.name} />
                {i === 0 && <span className="chip">Main</span>}
                {p.status !== "ready" && <span className="chip warn st">{p.status}</span>}
                <div className="avtools">
                  {i > 0 && (
                    <button
                      className="iconbtn"
                      title="Make main photo"
                      aria-label="Make main photo"
                      onClick={() => setPhotos([p.id, ...av.photos.filter((x) => x !== p.id)])}
                    >
                      <Icon n="star" />
                    </button>
                  )}
                  <button
                    className="iconbtn"
                    title="Remove from this avatar (stays in the library)"
                    aria-label="Remove photo"
                    onClick={() => setPhotos(av.photos.filter((x) => x !== p.id))}
                  >
                    <Icon n="x" />
                  </button>
                </div>
              </figure>
            ))}
          </div>
          {!full ? (
            <div className="avadd">
              <Uploader compact accept="image/jpeg,image/png,image/webp" onAdded={(a) => addPhotos([a.id])} />
              <button className="btn sm" onClick={() => setPicking(true)}>
                <Icon n="images" />
                From the library
              </button>
            </div>
          ) : (
            <span className="muted">That is the most photos an avatar can have. Remove one to add another.</span>
          )}
        </div>

        <div className="av-copy">
          {directory.people && !linked && (
            <div className="psec">
              <h3>
                <label htmlFor="video-prompt">Look video prompt</label>
              </h3>
              <span className="muted">Used only while this look has no persona.</span>
              <textarea
                id="video-prompt"
                className="avnotebox"
                value={videoPrompt}
                maxLength={4000}
                placeholder="Speak softly with a calm, friendly tone. Keep eye contact with the camera."
                onChange={(e) => {
                  setVideoPrompt(e.target.value);
                  later({ videoPrompt: e.target.value });
                }}
                onBlur={flush}
              />
            </div>
          )}

          <div className="psec">
            <h3>
              <label htmlFor="avatar-note">Note</label>
            </h3>
            <span className="muted">For your reference only. This stays out of video prompts.</span>
            <textarea
              id="avatar-note"
              className="avnotebox"
              value={note}
              placeholder="Anything to remember about this person: look, voice, where the photos came from, which plans use them."
              onChange={(e) => {
                setNote(e.target.value);
                later({ note: e.target.value });
              }}
            />
          </div>
        </div>
      </div>
      {picking && (
        <PhotoPicker
          have={av.photos}
          room={MAX_AVATAR_PHOTOS - av.photos.length}
          onClose={() => setPicking(false)}
          onPick={(ids) => {
            setPicking(false);
            addPhotos(ids);
          }}
        />
      )}
    </div>
  );
}
function PhotoPicker({
  have,
  room,
  onPick,
  onClose,
}: {
  have: string[];
  room: number;
  onPick: (ids: string[]) => void;
  onClose: () => void;
}) {
  const lib = useAssets();
  const [query, search] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const list = (lib.assets || []).filter(
    (a) =>
      matches(query, a.name, a.meta.brandDescription) &&
      !have.includes(a.id) &&
      (a.kind === "image" || (a.kind === "unknown" && a.type.startsWith("image/") && a.status !== "failed")),
  );
  const toggle = (id: string) =>
    setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= room ? s : [...s, id]));
  return (
    <>
      <div className="scrim on" onClick={onClose} />
      <div className="dialog" role="dialog" aria-label="Add photos from the library">
        <div className="dhead">
          <h2>
            Add photos ({sel.length} / {room})
          </h2>
          <button className="iconbtn" aria-label="Close" onClick={onClose}>
            <Icon n="x" />
          </button>
        </div>
        <div className="dbody">
          <input
            className="browse-search"
            type="search"
            aria-label="Search photos"
            placeholder="Search photos"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {lib.assets === null ? (
            <span className="spin" />
          ) : !list.length ? (
            <div className="muted">{query ? "No matching photos" : "No other images in the library."}</div>
          ) : (
            <div className="agrid small">
              {list.map((a) => (
                <AssetTile
                  key={a.id}
                  a={a}
                  on={sel.includes(a.id)}
                  num={sel.includes(a.id) ? sel.indexOf(a.id) + 1 : undefined}
                  onClick={() => toggle(a.id)}
                />
              ))}
            </div>
          )}
        </div>
        <div className="dfoot">
          <button className="btn sm" onClick={onClose}>
            Cancel
          </button>
          <button className="btn sm primary" disabled={!sel.length} onClick={() => onPick(sel)}>
            Add {sel.length || ""} photo{sel.length === 1 ? "" : "s"}
          </button>
        </div>
      </div>
    </>
  );
}
