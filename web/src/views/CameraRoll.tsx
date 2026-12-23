import { useEffect, useRef, useState } from "react";
import { api, call, uploadFile, type Asset, type Persona } from "../lib/api";
import { Icon } from "../icons";
import type { Album, Intro } from "../lib/cameraRoll";
import type { Brand } from "../lib/plan";
export function usePhotos(ids: string[]) {
  const key = ids.join(",");
  const [images, set] = useState(new Map<string, Asset>());
  const [error, fail] = useState("");
  useEffect(() => {
    if (!key) return;
    let active = true;
    let timer: number;
    const load = () =>
      api
        .assetsByIds(key.split(","))
        .then((rows) => {
          if (!active) return;
          set(new Map(rows.map((a) => [a.id, a])));
          fail("");
          if (rows.some((a) => a.status !== "ready" && a.status !== "failed")) timer = window.setTimeout(load, 5000);
        })
        .catch((e) => {
          if (active) fail(e.message);
        });
    load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key]);
  return { images, error };
}
function Photo({ image }: { image?: Asset }) {
  return image && image.status !== "failed" ? (
    <img src={image.thumb || image.url} alt={image.name} loading="lazy" />
  ) : (
    <small>{image ? "Failed" : "No preview"}</small>
  );
}
export function PhotoViewer({
  title,
  photos,
  index,
  move,
  describe,
  close,
}: {
  title: string;
  photos: {
    url?: string;
    description?: string;
  }[];
  index: number;
  move: (i: number) => void;
  describe?: (text: string) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const start = useRef<number>();
  const [zoom, setZoom] = useState(false);
  const p = photos[index];
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const el = stage.current;
    if (zoom && el) el.scrollTo((el.scrollWidth - el.clientWidth) / 2, (el.scrollHeight - el.clientHeight) / 2);
  }, [zoom]);
  function step(delta: number) {
    setZoom(false);
    move((index + photos.length + delta) % photos.length);
  }
  return (
    <dialog
      ref={dialog}
      className="roll-viewer"
      aria-label={title}
      onCancel={(e) => {
        e.stopPropagation();
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLTextAreaElement) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          step(e.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div className="roll-tools">
        <strong>{title}</strong>
        <span aria-live="polite">
          {index + 1} / {photos.length}
        </span>
        <button type="button" onClick={() => setZoom(!zoom)}>
          {zoom ? "Fit" : "Zoom in"}
        </button>
        <button type="button" aria-label="Close photo" onClick={close}>
          <Icon n="x" />
        </button>
      </div>
      <div
        className="roll-stage"
        onTouchStart={(e) => {
          start.current = e.touches[0].clientX;
        }}
        onTouchEnd={(e) => {
          if (zoom || start.current === undefined || e.touches.length) return;
          const dx = e.changedTouches[0].clientX - start.current;
          if (Math.abs(dx) > 60) step(dx > 0 ? -1 : 1);
        }}
      >
        <div ref={stage} key={index} className={zoom ? "magnified" : ""}>
          {p.url ? (
            <img src={p.url} alt={p.description || title + " " + (index + 1)} onClick={() => setZoom(!zoom)} />
          ) : (
            "Photo unavailable"
          )}
        </div>
        {photos.length > 1 && (
          <>
            <button type="button" aria-label="Previous photo" onClick={() => step(-1)}>
              <Icon n="chev" />
            </button>
            <button type="button" aria-label="Next photo" onClick={() => step(1)}>
              <Icon n="chev" />
            </button>
          </>
        )}
      </div>
      {describe && (
        <textarea
          aria-label="Photo description"
          rows={2}
          maxLength={250}
          placeholder="Describe this photo"
          value={p.description || ""}
          onChange={(e) => describe(e.target.value)}
        />
      )}
    </dialog>
  );
}
export function EnlargePhoto({ url, thumb, title }: { url: string; thumb?: string | null; title: string }) {
  const [open, show] = useState(false);
  return (
    <>
      <button className="photo-zoom" type="button" aria-label={"Enlarge " + title} onClick={() => show(true)}>
        <img src={thumb || url} alt={title} />
      </button>
      {open && <PhotoViewer title={title} photos={[{ url }]} index={0} move={() => {}} close={() => show(false)} />}
    </>
  );
}
export function CameraRoll({
  person,
  uploading,
  setUploading,
}: {
  person: Persona | null;
  uploading: boolean;
  setUploading: (v: boolean) => void;
}) {
  const [view, show] = useState<number | null>(null);
  const [albums, set] = useState<Album[]>(person?.albums ?? []);
  const [brands, list] = useState<Brand[]>([]);
  const [error, fail] = useState("");
  const [active, select] = useState(albums[0]?.id);
  const album = albums.find((a) => a.id === active);
  const { images, error: photoError } = usePhotos(album?.photos.map((p) => p.id) ?? []);
  useEffect(() => {
    call<{
      brands: Brand[];
    }>("GET", "/api/plans/brands")
      .then((r) => list(r.brands))
      .catch((e) => fail(e.message));
  }, []);
  const patch = (change: Partial<Album>) => set((prev) => prev.map((a) => (a.id === active ? { ...a, ...change } : a)));
  function describe(index: number, description: string) {
    if (album) patch({ photos: album.photos.map((p, i) => (i === index ? { ...p, description } : p)) });
  }
  async function add(files: File[]) {
    if (!album || !files.length) return;
    if (files.length + album.photos.length > 30) return fail("Use up to 30 photos per album.");
    fail("");
    setUploading(true);
    try {
      for (const file of files) {
        const image = await uploadFile(file);
        set((prev) =>
          prev.map((a) => (a.id === active ? { ...a, photos: [...a.photos, { id: image.id, description: "" }] } : a)),
        );
      }
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setUploading(false);
    }
  }
  return (
    <section className="roll">
      <input type="hidden" name="albums" value={JSON.stringify(albums)} />
      <div className="btnrow">
        <b className="grow">Camera roll</b>
        <button
          type="button"
          className="btn sm"
          disabled={uploading || albums.length >= 30}
          onClick={() => {
            const id = crypto.randomUUID();
            set([
              ...albums,
              { id, title: "", period: "", role: "", context: "", origin: "recreated", brandId: null, photos: [] },
            ]);
            select(id);
          }}
        >
          + Album
        </button>
      </div>
      <small>Story photos go into the media library. Only reference photos guide the speaker’s appearance.</small>
      {albums.length > 0 && (
        <div className="btnrow">
          {albums.map((a) => (
            <button
              key={a.id}
              type="button"
              disabled={uploading}
              className={"btn sm" + (active === a.id ? " primary" : "")}
              onClick={() => select(a.id)}
            >
              {a.title || "Untitled"} · {a.photos.length}
            </button>
          ))}
        </div>
      )}
      {album && (
        <>
          <details
            className="roll-info"
            key={album.id}
            open={!person?.albums?.some((a) => a.id === album.id && a.photos.length)}
          >
            <summary>Album details · {album.title || "New album"}</summary>
            <div>
              <div className="roll-grid">
                <label>
                  Album name
                  <input
                    value={album.title}
                    maxLength={100}
                    placeholder="Weekend trip"
                    onChange={(e) => patch({ title: e.target.value })}
                  />
                </label>
                <label>
                  Brand
                  <select value={album.brandId ?? ""} onChange={(e) => patch({ brandId: e.target.value || null })}>
                    <option value="">Any brand</option>
                    {brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Period
                  <input
                    value={album.period}
                    maxLength={80}
                    placeholder="2022–2024"
                    onChange={(e) => patch({ period: e.target.value })}
                  />
                </label>
                <label>
                  Role
                  <input
                    value={album.role}
                    maxLength={100}
                    placeholder="Travel guide"
                    onChange={(e) => patch({ role: e.target.value })}
                  />
                </label>
              </div>
              <label>
                Story behind these photos
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={album.context}
                  placeholder="What happened? Which details can the speaker mention?"
                  onChange={(e) => patch({ context: e.target.value })}
                />
              </label>
              <label>
                Photo origin
                <select value={album.origin} onChange={(e) => patch({ origin: e.target.value as Album["origin"] })}>
                  <option value="recreated">Recreated or AI-generated · show “Dramatization”</option>
                  <option value="original">Original photos</option>
                </select>
              </label>
            </div>
          </details>
          <div className="btnrow">
            <b className="grow">{album.photos.length} / 30 photos</b>
            <label className="btn sm roll-add">
              {uploading ? "Uploading…" : "+ Add photos"}
              <input
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                disabled={uploading || album.photos.length >= 30}
                onChange={(e) => {
                  void add(Array.from(e.target.files || []));
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          <div className="roll-tiles">
            {album.photos.map((p, i) => (
              <div key={p.id}>
                <button
                  type="button"
                  className="roll-open"
                  aria-label={"Enlarge photo " + (i + 1)}
                  onClick={() => show(i)}
                >
                  <Photo image={images.get(p.id)} />
                  <Icon n="search" />
                </button>
                <div>
                  <textarea
                    rows={2}
                    maxLength={250}
                    aria-label={"Description for photo " + (i + 1)}
                    placeholder="Describe photo"
                    value={p.description}
                    onChange={(e) => describe(i, e.target.value)}
                  />
                  <button
                    type="button"
                    className="iconbtn"
                    title="Remove from album"
                    aria-label={"Remove photo " + (i + 1)}
                    disabled={uploading}
                    onClick={() => patch({ photos: album.photos.filter((x) => x !== p) })}
                  >
                    <Icon n="trash" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          {view !== null && (
            <PhotoViewer
              title={album.title || "Camera roll"}
              index={view}
              photos={album.photos.map((p) => ({ description: p.description, url: images.get(p.id)?.url }))}
              move={show}
              close={() => show(null)}
              describe={(text) => describe(view, text)}
            />
          )}
          <button
            type="button"
            className="linkbtn"
            disabled={uploading}
            onClick={() => {
              const rest = albums.filter((a) => a !== album);
              set(rest);
              select(rest[0]?.id);
            }}
          >
            Remove album · keep files in library
          </button>
        </>
      )}
      {(error || photoError) && <div className="note bad">{error || photoError}</div>}
    </section>
  );
}
export function IntroPicker({
  person,
  brandId,
  intro,
  change,
  disabled,
}: {
  person?: Persona;
  brandId?: string | null;
  intro?: Intro | null;
  change: (i: Intro | null) => void;
  disabled: boolean;
}) {
  const albums = person?.albums?.filter((a) => a.photos.length && (!a.brandId || a.brandId === brandId)) ?? [];
  const album = albums.find((a) => a.id === intro?.albumId);
  const { images, error } = usePhotos(album?.photos.map((p) => p.id) ?? []);
  if (!intro && !person?.albums?.length && !person?.backstory) return null;
  return (
    <section className="psec roll">
      <h3>Camera roll intro</h3>
      {person?.backstory && (
        <details>
          <summary>{person.name}’s backstory</summary>
          {person.backstory}
        </details>
      )}
      {albums.length || intro ? (
        <select
          aria-label="Intro album"
          disabled={disabled}
          value={intro?.albumId ?? ""}
          onChange={(e) => change(e.target.value ? { albumId: e.target.value, photoId: null, seconds: 1.5 } : null)}
        >
          <option value="">Off</option>
          {intro && !album && <option value={intro.albumId}>Album unavailable</option>}
          {albums.map((a) => (
            <option value={a.id} key={a.id}>
              {a.title} · {a.photos.length}
            </option>
          ))}
        </select>
      ) : (
        <small>Choose the linked brand or add photos under Personas.</small>
      )}
      {intro && (!album || (intro.photoId && !album.photos.some((p) => p.id === intro.photoId))) && (
        <div className="note bad">This selection is unavailable. Choose another photo or turn the intro off.</div>
      )}
      {album && intro && (
        <>
          <small>{[album.role, album.period, album.context].filter(Boolean).join(" · ")}</small>
          <div className="roll-strip">
            <button
              className="btn sm"
              disabled={disabled}
              aria-pressed={!intro.photoId}
              onClick={() => change({ ...intro, photoId: null })}
            >
              Auto match
            </button>
            {album.photos.map((p) => (
              <button
                key={p.id}
                disabled={disabled}
                aria-pressed={p.id === intro.photoId}
                title={p.description}
                onClick={() => change({ ...intro, photoId: p.id })}
              >
                <Photo image={images.get(p.id)} />
                <span>{p.description}</span>
              </button>
            ))}
          </div>
          <label>
            Show speaker
            <select
              disabled={disabled}
              value={intro.seconds}
              onChange={(e) => change({ ...intro, seconds: Number(e.target.value) })}
            >
              {[0, 0.5, 1, 1.5, 2, 2.5, 3].map((n) => (
                <option value={n} key={n}>
                  {n ? "After " + n + "s of photo" : "Immediately"}
                </option>
              ))}
            </select>
          </label>
          <small>
            Applies to clip 1 or each new hook. Voice starts immediately. A custom background takes priority.{" "}
            {album.origin === "recreated" &&
              "The photo is labeled “Dramatization” (can be hidden in the scene editor)."}
          </small>
          {error && <div className="note bad">{error}</div>}
        </>
      )}
    </section>
  );
}
